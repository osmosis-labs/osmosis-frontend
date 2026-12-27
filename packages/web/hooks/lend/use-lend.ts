import { useMemo } from "react";

import { useNow } from "~/hooks/use-now";
import { useLendDemoStore } from "~/stores/lend-demo-store";
import { accruePool, LendState, Prices } from "~/utils/lend/engine";
import { FALLBACK_PRICES, LEND_POOLS } from "~/utils/lend/markets";
import { api } from "~/utils/trpc";

const DAY_SECONDS = 86_400;

const LEND_ASSETS = [
  ...new Map(
    LEND_POOLS.flatMap(({ assets }) => assets).map((a) => [a.symbol, a])
  ).values(),
];
const LEND_DENOMS = LEND_ASSETS.map((a) => a.coinMinimalDenom);

export interface Lend {
  /** Simulated state with interest up to `now`. */
  state: LendState;
  prices: Prices;
  /** Unix seconds on the prototype's clock. */
  now: number;
  hasLivePrices: boolean;
}

/** Lending state for the UI. Undefined until hydrated and the prices have settled. */
export function useLend(): Lend | undefined {
  const clock = useNow();
  const lend = useLendDemoStore((s) => s.lend);
  const skippedDays = useLendDemoStore((s) => s.skippedDays);
  const priceDrop = useLendDemoStore((s) => s.priceDrop);

  const { data: livePrices, isPending } =
    api.edge.assets.getAssetPrices.useQuery(
      { coinMinimalDenoms: LEND_DENOMS },
      { staleTime: 30_000 }
    );

  const { prices, hasLivePrices } = useMemo(() => {
    const prices: Prices = {};
    let hasLivePrices = true;
    for (const { symbol, coinMinimalDenom, isStable } of LEND_ASSETS) {
      const live = Number(livePrices?.[coinMinimalDenom]?.toDec().toString());
      const isLive = live > 0;
      hasLivePrices &&= isLive;
      const price = isLive
        ? live
        : FALLBACK_PRICES[symbol as keyof typeof FALLBACK_PRICES];
      prices[symbol] = isStable ? price : price * (1 - priceDrop);
    }
    return { prices, hasLivePrices };
  }, [livePrices, priceDrop]);

  const now =
    clock === null
      ? undefined
      : Math.floor(clock / 1000) + skippedDays * DAY_SECONDS;

  return useMemo(() => {
    // Example prices would show a wrong liquidation risk while the real ones load.
    if (now === undefined || isPending) return undefined;
    const pools = { ...lend.pools };
    for (const pool of LEND_POOLS) {
      pools[pool.id] = accruePool(pool, pools[pool.id], now, prices);
    }
    return { state: { ...lend, pools }, prices, now, hasLivePrices };
  }, [lend, now, prices, hasLivePrices, isPending]);
}
