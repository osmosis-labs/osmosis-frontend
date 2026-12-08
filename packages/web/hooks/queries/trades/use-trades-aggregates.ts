import type { TradesScope } from "~/components/trades/types";
import { api } from "~/utils/trpc";

/** Rolling 24h / 7d trade aggregates for a pool or an asset, polled on the
 *  same cadence as the trades stream so the two stay consistent. React Query
 *  pauses interval polling while the tab is hidden.
 *
 *  `isUnavailable` is true when SQS has not ingested trades yet or has them
 *  disabled, or the query failed. Callers should hide the panel then, not
 *  render zero counts. */
export function useTradesAggregates({
  tradesScope,
  wallet,
  refetchInterval,
}: {
  tradesScope: TradesScope;
  wallet?: string;
  refetchInterval: number;
}) {
  const { data, isLoading, isError } =
    api.local.trades.getTradesAggregates.useQuery(
      {
        poolId: tradesScope.scope === "pool" ? tradesScope.poolId : undefined,
        coinMinimalDenom:
          tradesScope.scope === "asset"
            ? tradesScope.coinMinimalDenom
            : undefined,
        wallet,
      },
      {
        refetchInterval: (query) => {
          const result = query.state.data;
          // No point polling an SQS instance with trades turned off.
          if (result && !result.available && result.reason === "disabled")
            return false;
          return refetchInterval;
        },
        trpc: {
          context: {
            skipBatch: true,
          },
        },
      }
    );

  return {
    windows: data?.available ? data.windows : undefined,
    coverageSince: data?.available ? data.coverageSince : null,
    isLoading,
    isUnavailable: isError || (!!data && !data.available),
  };
}
