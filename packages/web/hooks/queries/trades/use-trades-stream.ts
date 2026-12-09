import { useEffect, useMemo } from "react";

import type { TradesScope } from "~/components/trades/types";
import { api } from "~/utils/trpc";

/** Paginated trades for a pool or an asset, newest first.
 *
 *  Only the newest page is polled, on `refetchInterval`; older pages are
 *  fetched once as the reader scrolls, since an indexed trade never changes.
 *  React Query pauses interval polling while the tab is hidden
 *  (`refetchIntervalInBackground` defaults to false).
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
  const input = {
    poolId: tradesScope.scope === "pool" ? tradesScope.poolId : undefined,
    coinMinimalDenom:
      tradesScope.scope === "asset" ? tradesScope.coinMinimalDenom : undefined,
    wallet,
    limit: pageSize,
  };

  const latest = api.local.trades.getTrades.useQuery(input, {
    refetchInterval: (query) => {
      const page = query.state.data;
      // No point polling an SQS instance with trades turned off. Keep
      // polling before first ingest so trades appear once it starts.
      if (page && !page.available && page.reason === "disabled") return false;
      return refetchInterval;
    },
    trpc: { context: { skipBatch: true } },
  });

  const history = api.local.trades.getTrades.useInfiniteQuery(input, {
    getNextPageParam: (lastPage) =>
      lastPage.available ? (lastPage.nextCursor ?? undefined) : undefined,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    trpc: { context: { skipBatch: true } },
  });

  const latestPage = latest.data;
  const isUnavailable =
    latest.isError || (!!latestPage && !latestPage.available);

  const { trades, hasGap } = useMemo(() => {
    const newest = latestPage?.available ? latestPage.trades : [];
    const older =
      history.data?.pages.flatMap((page) =>
        page.available ? page.trades : []
      ) ?? [];
    const keys = new Set(newest.map((trade) => trade.key));
    // When more than a page of trades arrived since the history was fetched
    // (e.g. the tab was hidden), the newest page no longer meets it.
    const hasGap =
      newest.length > 0 &&
      older.length > 0 &&
      !older.some((trade) => keys.has(trade.key)) &&
      older[0].timestamp < newest[newest.length - 1].timestamp;
    return {
      trades: [...newest, ...older.filter((trade) => !keys.has(trade.key))],
      hasGap,
    };
  }, [latestPage, history.data]);

  // Refetch the history from the newest trade rather than show a list with
  // a hole in it.
  const { refetch: refetchHistory } = history;
  useEffect(() => {
    if (hasGap) refetchHistory();
  }, [hasGap, refetchHistory]);

  // The newest page carries SQS's current coverage start.
  const coverageSince =
    latestPage && latestPage.available ? latestPage.coverageSince : null;

  return {
    trades,
    coverageSince,
    isLoading: latest.isLoading,
    isUnavailable,
    /** Older pages loaded so far, so callers can bound automatic loading. */
    pageCount: history.data?.pages.length ?? 0,
    hasNextPage: Boolean(history.hasNextPage),
    fetchNextPage: history.fetchNextPage,
    isFetchingNextPage: history.isFetchingNextPage,
  };
}
