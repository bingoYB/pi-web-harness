import { HarnessError } from "@pi-web-harness/protocol";
import { withLock } from "./locks.js";
import type { Store } from "./types.js";

/** One credential as stored: its type in the clear, everything else encrypted. */
interface Sealed {
  v: 1;
  type: string;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

interface PassphraseRecord {
  salt: Uint8Array<ArrayBuffer>;
  iterations: number;
  /** A sealed constant. Opening it tells a right passphrase from a wrong one. */
  check: Sealed;
}

export interface VaultOptions {
  /**
   * Derive the wrapping key from a passphrase and keep it in memory only. The
   * default keeps a non-extractable key in the database instead. A function is
   * called when the vault is first used, and again after a wrong answer.
   */
  passphrase?: string | (() => string | Promise<string>);
}

interface OperationOptions {
  signal?: AbortSignal;
}

/**
 * Credentials by provider id, encrypted at rest. The shape is pi-ai's
 * `CredentialStore`, so pi-ai reads keys through its own auth path.
 */
export interface CredentialVault<T extends { type: string }> {
  read(providerId: string, options?: OperationOptions): Promise<T | undefined>;
  /** Which providers have a credential, and of what type. Decrypts nothing. */
  list(
    options?: OperationOptions,
  ): Promise<{ providerId: string; type: T["type"] }[]>;
  /** The only write path: a read-modify-write that is serialized per provider. */
  modify(
    providerId: string,
    change: (current: T | undefined) => Promise<T | undefined>,
    options?: OperationOptions,
  ): Promise<T | undefined>;
  delete(providerId: string, options?: OperationOptions): Promise<void>;
}

const DEVICE_KEY = "vault.key";
const PASSPHRASE = "vault.passphrase";
const CHECK = "pi-web-vault-check";
// OWASP's 2023 minimum for PBKDF2-HMAC-SHA256.
const ITERATIONS = 600_000;
const AES = { name: "AES-GCM", length: 256 } as const;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const isSealed = (value: unknown): value is Sealed =>
  typeof value === "object" &&
  value !== null &&
  (value as Sealed).v === 1 &&
  typeof (value as Sealed).type === "string";

// The record's id is authenticated with it, so a record cannot be moved to another provider.
async function seal(key: CryptoKey, value: { type: string }, id: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(id) },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return { v: 1, type: value.type, iv, data } satisfies Sealed;
}

async function open(key: CryptoKey, sealed: Sealed, id: string) {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: sealed.iv, additionalData: encoder.encode(id) },
    key,
    sealed.data,
  );
  return JSON.parse(decoder.decode(plain)) as unknown;
}

/**
 * Open the credential vault of a store.
 *
 * Encryption at rest keeps keys out of storage inspectors and exports. It does
 * not protect them from script running in the same origin, which can ask this
 * code to decrypt. Without a passphrase it does not protect them from someone
 * who can read the browser profile either, because the wrapping key is there.
 */
export function createCredentialVault<
  T extends { type: string } = { type: string },
>(
  store: Pick<Store, "name" | "credentials" | "settings">,
  options: VaultOptions = {},
): CredentialVault<T> {
  let cached: Promise<CryptoKey> | undefined;

  async function deviceKey() {
    const existing = await store.settings.get(DEVICE_KEY);
    if (existing instanceof CryptoKey) return existing;
    const created = await crypto.subtle.generateKey(AES, false, [
      "encrypt",
      "decrypt",
    ]);
    await store.settings.set(DEVICE_KEY, created);
    return created;
  }

  async function passphraseKey(
    source: NonNullable<VaultOptions["passphrase"]>,
  ) {
    const phrase = typeof source === "function" ? await source() : source;
    if (!phrase)
      throw new HarnessError(
        "VAULT_LOCKED",
        "The credential vault needs its passphrase",
      );
    const record = (await store.settings.get(PASSPHRASE)) as
      | PassphraseRecord
      | undefined;
    const salt = record?.salt ?? crypto.getRandomValues(new Uint8Array(16));
    const iterations = record?.iterations ?? ITERATIONS;
    const material = await crypto.subtle.importKey(
      "raw",
      encoder.encode(phrase),
      "PBKDF2",
      false,
      ["deriveKey"],
    );
    const key = await crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      material,
      AES,
      false,
      ["encrypt", "decrypt"],
    );
    if (record) {
      try {
        await open(key, record.check, CHECK);
      } catch {
        throw new HarnessError("VAULT_LOCKED", "Wrong vault passphrase");
      }
    } else {
      await store.settings.set(PASSPHRASE, {
        salt,
        iterations,
        check: await seal(key, { type: CHECK }, CHECK),
      } satisfies PassphraseRecord);
    }
    return key;
  }

  function wrappingKey() {
    // Two tabs must not both create the first key: one would orphan the other's records.
    cached ??= withLock(`pi-web-vault:${store.name}`, () =>
      options.passphrase === undefined
        ? deviceKey()
        : passphraseKey(options.passphrase),
    ).catch((error) => {
      cached = undefined;
      throw error;
    });
    return cached;
  }

  async function read(providerId: string) {
    const sealed = await store.credentials.get(providerId);
    if (!isSealed(sealed)) return undefined;
    const key = await wrappingKey();
    try {
      return (await open(key, sealed, providerId)) as T;
    } catch {
      throw new HarnessError(
        "VAULT_UNREADABLE",
        `The stored credential for "${providerId}" cannot be decrypted`,
      );
    }
  }

  return {
    async read(providerId, operation) {
      operation?.signal?.throwIfAborted();
      return read(providerId);
    },
    async list(operation) {
      operation?.signal?.throwIfAborted();
      return (await store.credentials.entries()).flatMap(
        ([providerId, value]) =>
          isSealed(value) ? [{ providerId, type: value.type }] : [],
      );
    },
    modify(providerId, change, operation) {
      return withLock(
        `pi-web-vault:${store.name}:${providerId}`,
        async () => {
          // A credential that can no longer be read may still be replaced.
          const current = await read(providerId).catch((error) => {
            if (
              error instanceof HarnessError &&
              error.code === "VAULT_UNREADABLE"
            )
              return undefined;
            throw error;
          });
          const next = await change(current);
          if (next === undefined) return current;
          await store.credentials.set(
            providerId,
            await seal(await wrappingKey(), next, providerId),
          );
          return next;
        },
        operation?.signal,
      );
    },
    delete(providerId, operation) {
      return withLock(
        `pi-web-vault:${store.name}:${providerId}`,
        () => store.credentials.delete(providerId),
        operation?.signal,
      );
    },
  };
}
