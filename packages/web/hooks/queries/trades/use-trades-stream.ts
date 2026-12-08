import { useMemo } from "react";

import type { TradesScope } from "~/components/trades/types";
import { api } from "~/utils/trpc";

/** Paginated trades for a pool or an asset, newest first, polling the loaded
 *  pages on `refetchInterval`. React Query pauses interval polling while the
 *  tab is hidden (`refetchIntervalInBackground` defaults to false).
 *
 *  `isUnavailable` is true when SQS has not ingested trades yet or has them
 *  disabled, or the query failed. Callers should hide the section then, not
 *  render it as "no trades". */
export function useTradesStream({
  tradesScope,
  wallet,
  refetchInterval,
  pageSize = 50,
}: {
  tradesScope: TradesScope;
  wallet?: string;
  refetchInterval: number;
  pageSize?: number;
}) {
  const {
    data,
    isLoading,
    isError,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = api.local.trades.getTrades.useInfiniteQuery(
    {
      poolId: tradesScope.scope === "pool" ? tradesScope.poolId : undefined,
      coinMinimalDenom:
        tradesScope.scope === "asset"
          ? tradesScope.coinMinimalDenom
          : undefined,
      wallet,
      limit: pageSize,
    },
    {
      getNextPageParam: (lastPage) =>
        lastPage.available ? (lastPage.nextCursor ?? undefined) : undefined,
      refetchInterval: (query) => {
        const firstPage = query.state.data?.pages[0];
        // No point polling an SQS instance with trades turned off. Keep
        // polling before first ingest so trades appear once it starts.
        if (
          firstPage &&
          !firstPage.available &&
          firstPage.reason === "disabled"
        )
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

  const firstPage = data?.pages[0];
  const isUnavailable = isError || (!!firstPage && !firstPage.available);

  const trades = useMemo(
    () =>
      data?.pages.flatMap((page) => (page.available ? page.trades : [])) ?? [],
    [data]
  );

  // The newest page carries SQS's current coverage start.
  const coverageSince =
    firstPage && firstPage.available ? firstPage.coverageSince : null;

  return {
    trades,
    coverageSince,
    isLoading,
    isUnavailable,
    hasNextPage: Boolean(hasNextPage),
    fetchNextPage,
    isFetchingNextPage,
  };
}
