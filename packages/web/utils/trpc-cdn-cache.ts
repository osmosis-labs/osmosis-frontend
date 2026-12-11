import type { QueryClient } from "@tanstack/react-query";

type CdnCacheRule = {
  /** Freshness window at the edge (`s-maxage`) and in browser React Query (`staleTime`). */
  maxAge: number;
  /** Additional seconds the edge may serve stale while refreshing in the background. */
  swr: number;
};

/**
 * Public, display-only assets procedures that the API Worker may cache, with
 * their fresh (`maxAge`) and stale-while-revalidate (`swr`) windows in seconds.
 * The server also keeps these in memory (market data 1-5 min, historical prices
 * 3 min, CoinGecko coins 30 min), and the CDN's age adds to that, so market
 * data (prices shown next to trading) keeps a short `maxAge`.
 *
 * Leave out anything that feeds a transaction or depends on the user:
 * getAssetPrice sets the default limit order price, getAssetWithPrice feeds fee
 * estimation, and the getUser* procedures return wallet balances.
 */
const ASSETS_CDN_RULES: Record<string, CdnCacheRule> = {
  "assets.getMarketAsset": { maxAge: 10, swr: 60 },
  "assets.getMarketAssets": { maxAge: 10, swr: 60 },
  "assets.getAssetHistoricalPrice": { maxAge: 60, swr: 180 },
  "assets.getAssetsHistoricalPrices": { maxAge: 60, swr: 180 },
  "assets.getAssetPairHistoricalPrice": { maxAge: 60, swr: 180 },
  "assets.getCoingeckoAssetHistoricalPrice": { maxAge: 60, swr: 180 },
  "assets.getTopGainerAssets": { maxAge: 60, swr: 180 },
  "assets.getTopNewAssets": { maxAge: 60, swr: 180 },
  "assets.getTopUpcomingAssets": { maxAge: 60, swr: 180 },
  "assets.getCategorySamples": { maxAge: 300, swr: 900 },
  "assets.getBridgeAssetWithVariants": { maxAge: 300, swr: 600 },
  "assets.getCoingeckoCoin": { maxAge: 300, swr: 600 },
};

/**
 * Public pools procedures served from `/api/edge-trpc-pools`.
 * Leaves out user-scoped procedures (`getUser*`, `getSharePoolBondDurations`)
 * and live orderbook depth (`getPairDepth`).
 */
const POOLS_CDN_RULES: Record<string, CdnCacheRule> = {
  "pools.getPools": { maxAge: 10, swr: 60 },
  "pools.getPool": { maxAge: 10, swr: 60 },
  "pools.getSharePool": { maxAge: 10, swr: 60 },
  "pools.getPoolIncentives": { maxAge: 60, swr: 300 },
  "pools.getSuperfluidPoolIds": { maxAge: 60, swr: 300 },
  "pools.getSuperfluidPoolApr": { maxAge: 60, swr: 300 },
  "pools.getLockableDurations": { maxAge: 300, swr: 900 },
  "pools.getPoolGaugeIncentives": { maxAge: 60, swr: 300 },
  "pools.getTransmuterTotalPoolLiquidity": { maxAge: 15, swr: 60 },
  "pools.getPriceRangeApr": { maxAge: 30, swr: 120 },
};

/**
 * Public staking and chain-info procedures served from `/api/edge-trpc-main`.
 */
const MAIN_CDN_RULES: Record<string, CdnCacheRule> = {
  "staking.getApr": { maxAge: 300, swr: 900 },
  "staking.getValidators": { maxAge: 60, swr: 300 },
  "staking.getStakingParams": { maxAge: 300, swr: 900 },
  "staking.getStakingPool": { maxAge: 60, swr: 300 },
  "chains.getCosmosChain": { maxAge: 300, swr: 900 },
  "chains.getEvmChain": { maxAge: 300, swr: 900 },
};

/**
 * Public CMS and chain-param procedures served from `/api/edge-trpc-local`.
 * Deliberately leaves `local.pools.*` uncached so duplicate-pool checks and
 * post-tx liquidity refetches always read fresh data.
 */
const LOCAL_CDN_RULES: Record<string, CdnCacheRule> = {
  "cms.getSwapAdBanners": { maxAge: 300, swr: 600 },
  "cms.getTokenInfos": { maxAge: 300, swr: 600 },
  "params.getEpochs": { maxAge: 60, swr: 300 },
};

/** Input keys that identify a user (the shared address schemas). */
const USER_ADDRESS_KEYS = new Set([
  "userOsmoAddress",
  "osmoAddress",
  "userCosmosAddress",
  "userEvmAddress",
]);

/**
 * Whether an input must never be served from a shared cache: it carries a
 * wallet address, or asks for realtime prices (kept for 3s on the server).
 */
function isPrivateOrRealtimeInput(input: unknown): boolean {
  if (Array.isArray(input)) return input.some(isPrivateOrRealtimeInput);
  if (input === null || typeof input !== "object") return false;

  return Object.entries(input).some(
    ([key, value]) =>
      (USER_ADDRESS_KEYS.has(key) && Boolean(value)) ||
      (key === "realtime" && value === true) ||
      isPrivateOrRealtimeInput(value)
  );
}

function isCdnCacheableQuery(
  rules: Record<string, CdnCacheRule>,
  op: {
    type: string;
    path: string;
    input: unknown;
  }
): boolean {
  return (
    op.type === "query" &&
    op.path in rules &&
    !isPrivateOrRealtimeInput(op.input)
  );
}

/**
 * Client side: send cacheable queries unbatched, so each gets a stable URL.
 * A batch that includes any uncacheable procedure can't be cached at all.
 */
export function isCdnCacheableAssetsQuery(op: {
  type: string;
  path: string;
  input: unknown;
}): boolean {
  return isCdnCacheableQuery(ASSETS_CDN_RULES, op);
}

export function isCdnCacheablePoolsQuery(op: {
  type: string;
  path: string;
  input: unknown;
}): boolean {
  return isCdnCacheableQuery(POOLS_CDN_RULES, op);
}

export function isCdnCacheableMainQuery(op: {
  type: string;
  path: string;
  input: unknown;
}): boolean {
  return isCdnCacheableQuery(MAIN_CDN_RULES, op);
}

export function isCdnCacheableLocalQuery(op: {
  type: string;
  path: string;
  input: unknown;
}): boolean {
  return isCdnCacheableQuery(LOCAL_CDN_RULES, op);
}

/**
 * Whether a procedure result looks like an upstream-failure fallback. Some
 * allowlisted procedures catch upstream errors and return an empty result
 * (`[]`, `{ prices: [] }`, `{ items: [] }`, or a denom->`[]` map) instead of
 * throwing, so `errors` stays empty. Caching those would keep serving empty
 * data after the upstream recovers. A genuinely empty result is also skipped,
 * which only costs an uncached request.
 */
function isEmptyResult(result: unknown): boolean {
  const data =
    result !== null && typeof result === "object" && "result" in result
      ? (result as { result?: { data?: unknown } }).result?.data
      : undefined;
  if (Array.isArray(data)) return data.length === 0;
  if (data !== null && typeof data === "object") {
    if ("prices" in data) {
      const { prices } = data as { prices?: unknown };
      return Array.isArray(prices) && prices.length === 0;
    }
    if ("items" in data) {
      const { items } = data as { items?: unknown };
      return Array.isArray(items) && items.length === 0;
    }
    const values = Object.values(data);
    if (
      values.length > 0 &&
      values.every((value) => Array.isArray(value) && value.length === 0)
    ) {
      return true;
    }
  }
  return false;
}

type CdnCacheControlParams = {
  url: string;
  paths: readonly string[] | undefined;
  type: string;
  errorCount: number;
  /** The per-procedure responses tRPC passes to `responseMeta` as `data`. */
  results?: readonly unknown[];
  /**
   * tRPC sets this for streamed batches (`trpc-batch-mode: stream`), where
   * headers go out before any procedure finishes, so success is unknown. Our
   * client never streams, but anyone can send the header, and caching that
   * response would put a stream-format or error body on a public URL.
   */
  eagerGeneration?: boolean;
};

function getCdnCacheControl(
  rules: Record<string, CdnCacheRule>,
  {
    url,
    paths,
    type,
    errorCount,
    results,
    eagerGeneration,
  }: CdnCacheControlParams
): string | undefined {
  if (eagerGeneration) return undefined;
  if (type !== "query" || errorCount > 0 || !paths?.length) return undefined;
  if (results?.some(isEmptyResult)) return undefined;

  const matchedRules = paths.map((path) => rules[path]);
  if (matchedRules.some((rule) => rule === undefined)) return undefined;

  // tRPC GET queries carry their (superjson-encoded) inputs in `input`.
  const rawInput = new URL(url).searchParams.get("input");
  if (rawInput !== null) {
    try {
      if (isPrivateOrRealtimeInput(JSON.parse(rawInput))) return undefined;
    } catch {
      return undefined;
    }
  }

  const minMaxAge = Math.min(
    ...matchedRules.map((rule) => (rule as CdnCacheRule).maxAge)
  );
  const minSwr = Math.min(
    ...matchedRules.map((rule) => (rule as CdnCacheRule).swr)
  );

  return minSwr > 0
    ? `public, s-maxage=${minMaxAge}, stale-while-revalidate=${minSwr}`
    : `public, s-maxage=${minMaxAge}`;
}

/**
 * Server side: the Cache-Control header for an edge-trpc-assets response, or
 * undefined to leave it uncached.
 */
export function getAssetsCdnCacheControl(
  params: CdnCacheControlParams
): string | undefined {
  return getCdnCacheControl(ASSETS_CDN_RULES, params);
}

/** Server side: Cache-Control header for an edge-trpc-pools response. */
export function getPoolsCdnCacheControl(
  params: CdnCacheControlParams
): string | undefined {
  return getCdnCacheControl(POOLS_CDN_RULES, params);
}

/** Server side: Cache-Control header for an edge-trpc-main response. */
export function getMainCdnCacheControl(
  params: CdnCacheControlParams
): string | undefined {
  return getCdnCacheControl(MAIN_CDN_RULES, params);
}

/** Server side: Cache-Control header for an edge-trpc-local response. */
export function getLocalCdnCacheControl(
  params: CdnCacheControlParams
): string | undefined {
  return getCdnCacheControl(LOCAL_CDN_RULES, params);
}

/** Assets procedures that return the user's wallet balances. */
const USER_BALANCE_ASSETS_PROCEDURES = [
  "getUserAsset",
  "getUserAssets",
  "getUserMarketAsset",
  "getUserBridgeAsset",
  "getUserBridgeAssets",
  "getUserAssetsTotal",
];

/** How long the browser treats wallet balances as fresh. */
const USER_BALANCE_STALE_TIME_MS = 10_000;

function applyRuleDefaults(
  queryClient: QueryClient,
  prefix: "edge" | "local",
  rules: Record<string, CdnCacheRule>
) {
  for (const [path, { maxAge }] of Object.entries(rules)) {
    queryClient.setQueryDefaults([[prefix, ...path.split(".")]], {
      staleTime: maxAge * 1000,
      refetchOnWindowFocus: false,
    });
  }
}

/**
 * Browser side: React Query's default staleTime of 0 refetches every query
 * whenever a component using it mounts or the tab regains focus. Call-site
 * options still override these defaults.
 *
 * - CDN-cacheable procedures stay fresh as long as the CDN's `s-maxage`, and
 *   don't refetch on focus.
 * - Balances stay fresh briefly, only to skip remount refetches.
 *   refetchUserQueries (stores/index.tsx) still refreshes them after every tx.
 *
 * getAssetPrice is untouched: it sets the default limit order price.
 */
export function setAssetsQueryDefaults(queryClient: QueryClient) {
  applyRuleDefaults(queryClient, "edge", ASSETS_CDN_RULES);
  for (const procedure of USER_BALANCE_ASSETS_PROCEDURES) {
    queryClient.setQueryDefaults([["edge", "assets", procedure]], {
      staleTime: USER_BALANCE_STALE_TIME_MS,
    });
  }
}

/** Configures browser-side React Query defaults for all CDN-cached tRPC endpoints. */
export function setTrpcQueryDefaults(queryClient: QueryClient) {
  setAssetsQueryDefaults(queryClient);
  applyRuleDefaults(queryClient, "edge", POOLS_CDN_RULES);
  applyRuleDefaults(queryClient, "edge", MAIN_CDN_RULES);
  applyRuleDefaults(queryClient, "local", LOCAL_CDN_RULES);
}
