/** Base64, Base64URL and percent-encoding of text, as UTF-8. */

export type Encoding = "base64" | "base64url" | "url";
export type Direction = "encode" | "decode";

export type EncodeProblem = "base64" | "utf8" | "percent";

export type EncodeResult =
  | { ok: true; text: string; bytes: number }
  | { ok: false; problem: EncodeProblem };

const bytesToBinary = (bytes: Uint8Array) => {
  let binary = "";
  // In pieces, because spreading a long array into one call overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return binary;
};

function toBase64(text: string, url: boolean) {
  const bytes = new TextEncoder().encode(text);
  const plain = btoa(bytesToBinary(bytes));
  return {
    text: url
      ? plain.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
      : plain,
    bytes: bytes.length,
  };
}

function fromBase64(input: string, url: boolean): EncodeResult {
  let compact = input.replace(/\s+/g, "");
  if (url) compact = compact.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1)
    return { ok: false, problem: "base64" };
  compact = compact.padEnd(Math.ceil(compact.length / 4) * 4, "=");
  let binary: string;
  try {
    binary = atob(compact);
  } catch {
    return { ok: false, problem: "base64" };
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  try {
    return {
      ok: true,
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      bytes: bytes.length,
    };
  } catch {
    return { ok: false, problem: "utf8" };
  }
}

export function encode(
  input: string,
  encoding: Encoding,
  direction: Direction,
): EncodeResult {
  if (encoding === "url") {
    if (direction === "encode")
      return {
        ok: true,
        text: encodeURIComponent(input),
        bytes: new TextEncoder().encode(input).length,
      };
    try {
      const text = decodeURIComponent(input.replace(/\+/g, " "));
      return { ok: true, text, bytes: new TextEncoder().encode(text).length };
    } catch {
      return { ok: false, problem: "percent" };
    }
  }
  const url = encoding === "base64url";
  return direction === "encode"
    ? { ok: true, ...toBase64(input, url) }
    : fromBase64(input, url);
}
