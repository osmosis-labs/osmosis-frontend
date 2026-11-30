import type { AvailableFlags } from "@osmosis-labs/types";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import {
  CLIENT_FLAG_KEYS,
  type ClientFlags,
  FALLBACK_CLIENT_FLAGS,
} from "~/config/feature-flags";
import { useWindowSize } from "~/hooks";
import type { ClientFlagsResponse } from "~/utils/server-flags";

/** Last flags read from `/api/flags`, used only when the route cannot be reached. */
const CACHE_KEY = "osmosis-feature-flags";
/** Picks up a flag flipped in Flagship without a reload. */
const REFETCH_INTERVAL_MS = 60_000;

const FLAG_NAMES = Object.keys(CLIENT_FLAG_KEYS) as AvailableFlags[];

function isClientFlags(value: unknown): value is ClientFlags {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return FLAG_NAMES.every((flag) => typeof record[flag] === "boolean");
}

function readCachedFlags(): ClientFlags | undefined {
  try {
    const cached: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "");
    return isClientFlags(cached) ? cached : undefined;
  } catch {
    return undefined;
  }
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
  if (!response.ok) throw new Error(`/api/flags ${response.status}`);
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
 * Every flag is `undefined` until the first read settles, as it was with LaunchDarkly,
 * and `_isInitialized` turns true then. Callers that gate queries on a flag rely on that.
 * If the route cannot be read, the last cached flags (or the fallback) are served.
 */
export function useFeatureFlags(): FeatureFlags {
  const { isMobile } = useWindowSize();
  const query = useQuery({
    queryKey: ["feature-flags"],
    queryFn: fetchFlags,
    staleTime: REFETCH_INTERVAL_MS,
    refetchInterval: REFETCH_INTERVAL_MS,
    retry: 2,
  });

  const failed = query.isError && !query.data;
  const fallback = useMemo(
    () => (failed ? (readCachedFlags() ?? FALLBACK_CLIENT_FLAGS) : undefined),
    [failed]
  );
  const flags = query.data ?? fallback;

  return useMemo(() => {
    if (!flags) {
      return { _isInitialized: false } as FeatureFlags;
    }
    return {
      ...flags,
      // 1-Click Trading depends on the swap tool's fee simulation, and is desktop only.
      oneClickTrading:
        !isMobile && flags.swapToolSimulateFee && flags.oneClickTrading,
      _isInitialized: true,
    };
  }, [flags, isMobile]);
}
