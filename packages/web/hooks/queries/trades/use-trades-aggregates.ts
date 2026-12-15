import type { TradesScope } from "~/components/trades/types";
import { api } from "~/utils/trpc";

/** The windows are 24h and 7d, so a few seconds of new trades barely move
 *  them; polling them as often as the trades list would double its load on
 *  SQS for no visible change. */
const AGGREGATES_REFETCH_INTERVAL_MS = 60_000;

/** Rolling 24h / 7d trade aggregates for a pool or an asset. React Query
 *  pauses interval polling while the tab is hidden.
 *
 *  `isUnavailable` is true when SQS has not ingested trades yet or has them
 *  disabled, or the query failed. Callers should hide the panel then, not
 *  render zero counts. */
export function useTradesAggregates({
  tradesScope,
  wallet,
}: {
  tradesScope: TradesScope;
  wallet?: string;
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
          return AGGREGATES_REFETCH_INTERVAL_MS;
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
