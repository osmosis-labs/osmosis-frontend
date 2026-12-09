import type { MappedTrade } from "@osmosis-labs/server";
import { parseAsFloat, parseAsStringLiteral, useQueryStates } from "nuqs";

const TRADE_SIDES = ["buy", "sell"] as const;
export type TradeSideFilter = (typeof TRADE_SIDES)[number];

export const TRADE_PERIODS = ["1h", "6h", "24h"] as const;
export type TradePeriod = (typeof TRADE_PERIODS)[number];

const TRADE_PERIOD_SECONDS: Record<TradePeriod, number> = {
  "1h": 60 * 60,
  "6h": 6 * 60 * 60,
  "24h": 24 * 60 * 60,
};

interface TradesStreamFilters {
  side: TradeSideFilter | null;
  period: TradePeriod | null;
  /** USD, compared against the value captured when the trade was indexed. */
  minUsd: number | null;
}

/** Trades list filters, kept in the URL like the wallet filter so a filtered
 *  view is deep-linkable. SQS can't filter on these, so they apply to the
 *  pages already loaded. */
export function useTradesStreamFilters() {
  const [filters, setFilters] = useQueryStates({
    side: parseAsStringLiteral(TRADE_SIDES),
    period: parseAsStringLiteral(TRADE_PERIODS),
    minUsd: parseAsFloat,
  });

  // A hand-edited URL can carry a negative or non-finite value.
  const minUsd =
    filters.minUsd !== null &&
    Number.isFinite(filters.minUsd) &&
    filters.minUsd > 0
      ? filters.minUsd
      : null;

  return {
    filters: { side: filters.side, period: filters.period, minUsd },
    setFilters,
  };
}

/** Unix seconds before which trades fall outside the period, or undefined
 *  for no period. */
export function periodCutoff(period: TradePeriod | null, nowUnix: number) {
  return period ? nowUnix - TRADE_PERIOD_SECONDS[period] : undefined;
}

export function isFiltering(filters: TradesStreamFilters) {
  return (
    filters.side !== null || filters.period !== null || filters.minUsd !== null
  );
}

/** Trades matching the filters. A side filter drops trades with no
 *  direction, and a minimum value drops trades that could not be priced,
 *  since neither can be shown to match. */
export function filterTrades(
  trades: MappedTrade[],
  filters: TradesStreamFilters,
  cutoff: number | undefined
) {
  return trades.filter((trade) => {
    if (filters.side && trade.direction !== filters.side) return false;
    if (cutoff !== undefined && trade.timestamp < cutoff) return false;
    if (filters.minUsd !== null) {
      if (!trade.usdValueAtIngest) return false;
      if (Number(trade.usdValueAtIngest.toDec().toString()) < filters.minUsd)
        return false;
    }
    return true;
  });
}
