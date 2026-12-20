import type { ProbeResult } from "@pi-web-harness/protocol";

type Failure = Extract<ProbeResult, { ok: false }>;

/** What one probe saw on the wire. */
export interface Observation {
  /** The last URL requested. Unset when the request was never sent. */
  url?: string;
  /** The last HTTP status. Unset when no response arrived. */
  status?: number;
}

/** Wrap `fetch` to record where a request went and what came back. */
export function observe(base: typeof fetch) {
  const seen: Observation = {};
  const observed: typeof fetch = async (input, init) => {
    seen.url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    seen.status = undefined;
    const response = await base(input, init);
    seen.status = response.status;
    return response;
  };
  return { fetch: observed, seen };
}

/** Collect the origins this context's Content Security Policy refused to connect to. */
export function watchPolicyViolations() {
  const blocked: string[] = [];
  const target = globalThis as Partial<
    Pick<typeof globalThis, "addEventListener" | "removeEventListener">
  >;
  const listener = (event: Event) => {
    const violation = event as SecurityPolicyViolationEvent;
    if (violation.effectiveDirective === "connect-src")
      blocked.push(violation.blockedURI);
  };
  target.addEventListener?.("securitypolicyviolation", listener);
  return {
    blocked,
    stop: () =>
      target.removeEventListener?.("securitypolicyviolation", listener),
  };
}

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

export interface ClassifyInput {
  seen: Observation;
  /** What the failed request reported. Already free of secrets. */
  detail: string;
  /** True when the request named a model, which is what a 404 then points at. */
  model: boolean;
  /** Origins the Content Security Policy blocked during the probe. */
  blocked: string[];
  fetch: typeof fetch;
  canReach?: (url: string) => boolean | Promise<boolean>;
  signal: AbortSignal;
}

/**
 * Say why a request to a model endpoint failed. A page learns almost nothing
 * from a failed `fetch`, so the cases are told apart by what else is known:
 * the policy that blocked it, the extension's permissions, and whether a
 * request that needs no CORS approval gets through.
 */
export async function classify(input: ClassifyInput): Promise<Failure> {
  const { seen, detail } = input;
  const fail = (
    reason: Failure["reason"],
    message: string,
    status?: number,
  ): Failure => ({
    ok: false,
    reason,
    ...(status === undefined ? {} : { status }),
    detail: message,
  });
  if (seen.status !== undefined) {
    const { status } = seen;
    const message = detail || `HTTP ${status}`;
    if (status === 401 || status === 403)
      return fail("unauthorized", message, status);
    if (status === 429) return fail("rate_limited", message, status);
    if (status === 404 && input.model)
      return fail("model_not_found", message, status);
    return fail("bad_response", message, status);
  }
  // The request never left: no key, a module that failed to load, an invalid URL.
  if (!seen.url) return fail("bad_response", detail);
  const { url } = seen;
  const origin = originOf(url);
  // A browser reports a policy violation in a task of its own, after the request has already failed.
  await new Promise((resolve) => setTimeout(resolve, 50));
  if (input.blocked.some((uri) => originOf(uri) === origin))
    return fail(
      "blocked_by_csp",
      `This page's Content Security Policy does not allow connections to ${origin}. Add it to connect-src`,
    );
  if (input.canReach && !(await input.canReach(url)))
    return fail(
      "permission_required",
      `The extension has no permission to reach ${origin}`,
    );
  try {
    // A request that needs no CORS approval. Any answer, even an error, proves the server is there.
    await input.fetch(url, {
      mode: "no-cors",
      credentials: "omit",
      cache: "no-store",
      signal: input.signal,
    });
    return fail(
      "blocked_by_cors",
      `${origin} answers, but does not allow requests from this origin`,
    );
  } catch {
    const mixed =
      globalThis.location?.protocol === "https:" &&
      url.startsWith("http://") &&
      !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);
    return fail(
      "unreachable",
      mixed
        ? `A page served over HTTPS cannot call ${origin} over plain HTTP`
        : `No answer from ${origin}. Check the address, the port and the network`,
    );
  }
}
