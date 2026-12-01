import type { AvailableFlags } from "@osmosis-labs/types";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";

import {
  CLIENT_FLAG_KEYS,
  type ClientFlags,
  FALLBACK_CLIENT_FLAGS,
} from "~/config/feature-flags";
import { useWindowSize } from "~/hooks";
import type { ClientFlagsResponse } from "~/utils/server-flags";

/** Last flags read from `/api/flags`: served until the next read settles, and when it fails. */
const CACHE_KEY = "osmosis-feature-flags";
/** Picks up a flag flipped in Flagship without a reload. */
const REFETCH_INTERVAL_MS = 60_000;

const FLAG_NAMES = Object.keys(CLIENT_FLAG_KEYS) as AvailableFlags[];

function isClientFlags(value: unknown): value is ClientFlags {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return FLAG_NAMES.every((flag) => typeof record[flag] === "boolean");
}

/** The last raw cache entry parsed, so repeated reads return the same object. */
let parsedCache: { raw: string | null; flags: ClientFlags | undefined } = {
  raw: null,
  flags: undefined,
};

function readCachedFlags(): ClientFlags | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(CACHE_KEY);
  } catch {
    return undefined;
  }
  if (raw === parsedCache.raw) return parsedCache.flags;
  let flags: ClientFlags | undefined;
  try {
    const cached: unknown = raw === null ? undefined : JSON.parse(raw);
    flags = isClientFlags(cached) ? cached : undefined;
  } catch {
    flags = undefined;
  }
  parsedCache = { raw, flags };
  return flags;
}

const noSubscription = () => () => {};
const noCacheOnServer = () => undefined;

/**
 * The cached flags, read on the client only. `useSyncExternalStore` renders the server
 * snapshot (nothing) while hydrating, so server and client markup agree, and the cache
 * from the first render on for anything mounted later.
 */
function useCachedFlags(): ClientFlags | undefined {
  return useSyncExternalStore(noSubscription, readCachedFlags, noCacheOnServer);
}

/** A response from `/api/flags` that a retry will not change. */
class FlagsResponseError extends Error {
  constructor(readonly status: number) {
    super(`/api/flags ${status}`);
    this.name = "FlagsResponseError";
  }
}

/** Retries network errors and 5xx, twice; a 4xx falls back at once. */
function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof FlagsResponseError && error.status < 500) return false;
  return failureCount < 2;
}

function writeCachedFlags(flags: ClientFlags) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(flags));
  } catch {
    // Storage full or blocked: the cache is only a fallback.
  }
}

/**
 * In local development the API Worker evaluates against an empty local Flagship store
 * (until `wrangler flagship flags pull`), so flags it does not have take the fallback
 * values. Deployed builds keep a missing flag off.
 */
function fillMissingInDevelopment({
  flags,
  missing,
}: ClientFlagsResponse): ClientFlags {
  if (process.env.NODE_ENV !== "development" || missing.length === 0) {
    return flags;
  }
  const filled = { ...flags };
  for (const flag of missing) filled[flag] = FALLBACK_CLIENT_FLAGS[flag];
  return filled;
}

async function fetchFlags(): Promise<ClientFlags> {
  const response = await fetch("/api/flags", { cache: "no-store" });
  if (!response.ok) throw new FlagsResponseError(response.status);
  const body = (await response.json()) as ClientFlagsResponse;
  if (!isClientFlags(body?.flags) || !Array.isArray(body.missing)) {
    throw new Error("/api/flags returned an unexpected shape");
  }
  const flags = fillMissingInDevelopment(body);
  writeCachedFlags(flags);
  return flags;
}

type FeatureFlags = Record<AvailableFlags | "_isInitialized", boolean>;

/**
 * Feature flags from Cloudflare Flagship (`/api/flags` on the API Worker).
 *
 * Until the first read settles, the flags cached by the last one are served with
 * `_isInitialized` false, as LaunchDarkly's localStorage bootstrap did; with no cache
 * (and during hydration) every flag is `undefined`. Callers that gate queries on a flag
 * rely on that. If the route cannot be read, `_isInitialized` turns true with the cached
 * flags, or the fallback.
 */
export function useFeatureFlags(): FeatureFlags {
  const { isMobile } = useWindowSize();
  const cached = useCachedFlags();
  const query = useQuery({
    queryKey: ["feature-flags"],
    queryFn: fetchFlags,
    staleTime: REFETCH_INTERVAL_MS,
    refetchInterval: REFETCH_INTERVAL_MS,
    retry: shouldRetry,
  });

  // `errorUpdateCount`, not `isError`: a refetch with no data resets the query to
  // pending, which would drop the fallback for `undefined` flags on every retry.
  const failed = !query.data && query.errorUpdateCount > 0;
  const initialized = Boolean(query.data) || failed;
  const flags =
    query.data ?? (failed ? (cached ?? FALLBACK_CLIENT_FLAGS) : cached);

  return useMemo(() => {
    if (!flags) {
      return { _isInitialized: false } as FeatureFlags;
    }
    return {
      ...flags,
      // 1-Click Trading depends on the swap tool's fee simulation, and is desktop only.
      oneClickTrading:
        !isMobile && flags.swapToolSimulateFee && flags.oneClickTrading,
      _isInitialized: initialized,
    };
  }, [flags, isMobile, initialized]);
}
