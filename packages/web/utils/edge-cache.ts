import { isBlockedApiUserAgent } from "~/utils/api-bot-block";

type FetchHandler = (request: Request) => Promise<Response>;
type WaitUntil = (promise: Promise<unknown>) => void;

/** Debug header naming whether the edge cache served the response. */
export const EDGE_CACHE_STATUS_HEADER = "x-edge-cache";

/** Internal header stored in the Workers Cache API marking when a cached entry becomes stale. */
const EDGE_CACHE_STALE_AT_HEADER = "x-edge-cache-stale-at";

/** Deduplicates background stale-while-revalidate refreshes within a single Worker isolate. */
const inFlightRevalidations = new Set<string>();

/**
 * How long optimized images stay at the edge, and in browsers. Token logos can
 * change in place upstream, so avoid caching them for a full year.
 */
export const IMAGE_EDGE_TTL_SECONDS = 7 * 24 * 60 * 60;
export const IMAGE_BROWSER_TTL_SECONDS = 24 * 60 * 60;

/** The image formats Next can negotiate from `Accept` (`images.formats`). */
const NEGOTIATED_IMAGE_FORMATS = ["image/avif", "image/webp"];

type EdgeCacheTtl = {
  /** Freshness window in seconds (`s-maxage`). */
  maxAge: number;
  /** Additional seconds to serve stale while refreshing in the background. */
  swr: number;
};

type CachePolicy = {
  /** The cache key, which must identify the response exactly. */
  key: string;
  /** Freshness + optional stale-while-revalidate window, or undefined to leave uncached. */
  edgeTtl(response: Response): EdgeCacheTtl | undefined;
  /** Adjusts a copy of the response headers for browsers. */
  toClientHeaders(headers: Headers): void;
};

type PolicyFor = (request: Request) => CachePolicy | undefined;

/**
 * GET/HEAD requests without `Authorization` can be cached. Both policies share this gate so a
 * credentialed or non-idempotent request is never stored.
 */
function cacheableUrl(request: Request): URL | undefined {
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  if (request.headers.has("authorization")) return undefined;
  return new URL(request.url);
}

/** Canonical cache key for `/api/*` GETs so arbitrary query params can't bust the edge cache. */
function apiCacheKey(url: URL): string {
  const key = new URL(url.origin + url.pathname);
  if (url.pathname === "/api/active-gauges") {
    return key.toString();
  }
  if (url.pathname === "/api/pools") {
    const minLiquidity = url.searchParams.get("min_liquidity");
    if (minLiquidity !== null)
      key.searchParams.set("min_liquidity", minLiquidity);
    return key.toString();
  }
  // Sort by parameter name only (stable sort) so duplicate parameter values
  // preserve their original order (tRPC reads the first `input`).
  const params = [...url.searchParams.entries()].sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
  );
  for (const [name, value] of params) key.searchParams.append(name, value);
  return key.toString();
}

/** Cache policy for GET `/api/*` responses that opt in with `s-maxage`. */
function apiCachePolicy(request: Request): CachePolicy | undefined {
  const url = cacheableUrl(request);
  if (!url?.pathname.startsWith("/api/")) return undefined;
  // A blocked client must not be served (or stored as) another client's cached response.
  // The API Worker rejects these before the cache; this keeps a direct call to the policy honest.
  if (isBlockedApiUserAgent(request.headers.get("user-agent")))
    return undefined;
  // tRPC streaming batches use JSONL (`trpc-accept` / `Accept: application/jsonl`,
  // or legacy `trpc-batch-mode: stream`) and must never receive a cached JSON body.
  const trpcAccept = request.headers.get("trpc-accept")?.toLowerCase() ?? "";
  const accept = request.headers.get("accept")?.toLowerCase() ?? "";
  if (
    trpcAccept.includes("application/jsonl") ||
    accept.includes("application/jsonl")
  ) {
    return undefined;
  }
  const batchMode = request.headers.get("trpc-batch-mode");
  if (batchMode && batchMode.toLowerCase() !== "json") return undefined;
  return {
    key: apiCacheKey(url),
    edgeTtl: sharedCacheControl,
    toClientHeaders: (headers) => {
      const cacheControl = withoutSharedDirectives(
        headers.get("cache-control")
      );
      if (cacheControl) headers.set("cache-control", cacheControl);
      else headers.delete("cache-control");
    },
  };
}

/** Cache policy for `/_next/image`. OpenNext re-transforms the source on every miss. */
function imageCachePolicy(request: Request): CachePolicy | undefined {
  const url = cacheableUrl(request);
  if (url?.pathname !== "/_next/image") return undefined;
  return {
    key: imageCacheKey(url, request.headers.get("accept")),
    edgeTtl: (response) =>
      isImage(response)
        ? { maxAge: IMAGE_EDGE_TTL_SECONDS, swr: 0 }
        : undefined,
    toClientHeaders: (headers) => {
      headers.set(
        "cache-control",
        `public, max-age=${IMAGE_BROWSER_TTL_SECONDS}`
      );
      headers.set("vary", "Accept");
    },
  };
}

function applyEdgeCache(
  handler: FetchHandler,
  cache: Cache,
  waitUntil: WaitUntil,
  policyFor: PolicyFor
): FetchHandler {
  return async (request) => {
    const policy = policyFor(request);
    if (!policy) return handler(request);

    const key = new Request(policy.key, { method: "GET" });
    const hit = await cache.match(key).catch((error: unknown) => {
      console.error("Edge cache read failed", policy.key, error);
      return undefined;
    });
    if (hit) {
      const staleAtHeader = hit.headers.get(EDGE_CACHE_STALE_AT_HEADER);
      const staleAt = staleAtHeader ? Number(staleAtHeader) : undefined;
      if (
        staleAt !== undefined &&
        Number.isFinite(staleAt) &&
        Date.now() >= staleAt
      ) {
        if (!inFlightRevalidations.has(policy.key)) {
          inFlightRevalidations.add(policy.key);
          const revalidateReq =
            request.method === "GET"
              ? request
              : new Request(request.url, {
                  method: "GET",
                  headers: request.headers,
                });
          waitUntil(
            handler(revalidateReq)
              .then(async (fresh) => {
                const freshTtl = policy.edgeTtl(fresh);
                if (freshTtl === undefined) return;
                await cache.put(key, toStoredResponse(fresh.clone(), freshTtl));
              })
              .catch((error: unknown) => {
                console.error(
                  "Edge cache revalidation failed",
                  policy.key,
                  error
                );
              })
              .finally(() => {
                inFlightRevalidations.delete(policy.key);
              })
          );
        }
        return toClientResponse(hit, request, policy, "STALE");
      }
      return toClientResponse(hit, request, policy, "HIT");
    }

    const response = await handler(request);
    // Never write a HEAD miss into the GET cache key: handlers may return an
    // empty body for HEAD, which would poison subsequent GET responses.
    if (request.method === "HEAD") return response;

    const ttl = policy.edgeTtl(response);
    if (ttl === undefined) return response;

    waitUntil(
      cache
        .put(key, toStoredResponse(response.clone(), ttl))
        .catch((error: unknown) => {
          console.error("Edge cache write failed", policy.key, error);
        })
    );
    return toClientResponse(response, request, policy, "MISS");
  };
}

/**
 * Caches GET `/api/*` responses that send `Cache-Control: s-maxage`. Routes decide what is
 * shareable through that header (see `utils/trpc-cdn-cache.ts`). The key is the URL
 * alone, and browsers get the header without `s-maxage`.
 */
export function withApiEdgeCache(
  handler: FetchHandler,
  cache: Cache,
  waitUntil: WaitUntil
): FetchHandler {
  return applyEdgeCache(handler, cache, waitUntil, apiCachePolicy);
}

/**
 * Caches successful `/_next/image` responses for `IMAGE_EDGE_TTL_SECONDS`, keyed by URL and the
 * formats the browser accepts.
 */
export function withImageEdgeCache(
  handler: FetchHandler,
  cache: Cache,
  waitUntil: WaitUntil
): FetchHandler {
  return applyEdgeCache(handler, cache, waitUntil, imageCachePolicy);
}

/** The response's `s-maxage` and optional numeric `stale-while-revalidate` in seconds, or undefined if it must not be shared. */
function sharedCacheControl(response: Response): EdgeCacheTtl | undefined {
  if (response.status !== 200) return undefined;
  if (response.headers.has("set-cookie")) return undefined;
  if (response.headers.get("vary")?.includes("*")) return undefined;

  const directives = parseCacheControl(response.headers.get("cache-control"));
  if (["private", "no-store", "no-cache"].some((d) => directives.has(d))) {
    return undefined;
  }
  const sMaxAge = Number(directives.get("s-maxage"));
  if (!Number.isInteger(sMaxAge) || sMaxAge <= 0) return undefined;

  const rawSwr = directives.get("stale-while-revalidate");
  const swr =
    rawSwr &&
    rawSwr !== "" &&
    Number.isInteger(Number(rawSwr)) &&
    Number(rawSwr) > 0
      ? Number(rawSwr)
      : 0;
  return { maxAge: sMaxAge, swr };
}

/** The response's `s-maxage` in seconds, or undefined if it must not be shared. */
export function sharedMaxAge(response: Response): number | undefined {
  return sharedCacheControl(response)?.maxAge;
}

function isImage(response: Response): boolean {
  return (
    response.status === 200 &&
    !response.headers.has("set-cookie") &&
    (response.headers.get("content-type") ?? "").startsWith("image/")
  );
}

/**
 * Next picks AVIF/WebP from `Accept`, which the Workers cache does not key on, so the accepted
 * formats become part of the key.
 */
export function imageCacheKey(url: URL, accept: string | null): string {
  const formats = NEGOTIATED_IMAGE_FORMATS.filter((format) =>
    (accept ?? "").includes(format)
  );
  const key = new URL(url);
  key.searchParams.set("__accept", formats.join(",") || "none");
  return key.toString();
}

/** `Cache-Control` directives, lower-cased name → raw value (`""` when the directive has none). */
export function parseCacheControl(header: string | null): Map<string, string> {
  const directives = new Map<string, string>();
  for (const part of (header ?? "").split(",")) {
    const [name, value = ""] = part.trim().split("=");
    if (name) directives.set(name.toLowerCase(), value.trim());
  }
  return directives;
}

/** Cache-Control for browsers, without the CDN-only directives. */
function withoutSharedDirectives(header: string | null): string {
  return (header ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => {
      const name = part.split("=")[0].toLowerCase();
      return part && name !== "s-maxage" && name !== "stale-while-revalidate";
    })
    .join(", ");
}

/** The copy kept at the edge: lives for `maxAge + swr` and, being keyed already, does not vary. */
function toStoredResponse(response: Response, ttl: EdgeCacheTtl): Response {
  const headers = new Headers(response.headers);
  headers.set("cache-control", `public, s-maxage=${ttl.maxAge + ttl.swr}`);
  if (ttl.swr > 0) {
    headers.set(
      EDGE_CACHE_STALE_AT_HEADER,
      String(Date.now() + ttl.maxAge * 1000)
    );
  } else {
    headers.delete(EDGE_CACHE_STALE_AT_HEADER);
  }
  headers.delete("vary");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function toClientResponse(
  response: Response,
  request: Request,
  policy: CachePolicy,
  status: "HIT" | "MISS" | "STALE"
): Response {
  const headers = new Headers(response.headers);
  headers.delete(EDGE_CACHE_STALE_AT_HEADER);
  policy.toClientHeaders(headers);
  headers.set(EDGE_CACHE_STATUS_HEADER, status);

  return new Response(request.method === "HEAD" ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
