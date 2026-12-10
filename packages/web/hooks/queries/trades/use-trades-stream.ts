import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import type { TradesScope } from "~/components/trades/types";
import { api } from "~/utils/trpc";

/** Where older pages start: the newest page's cursor when the reader first
 *  asked for more, and the key of the trade just above it. */
type OlderAnchor = { inputKey: string; cursor: string; afterKey: string };

/** Paginated trades for a pool or an asset, newest first.
 *
 *  Only the newest page is polled, on `refetchInterval`. Older pages are
 *  fetched once, as the reader scrolls, from the newest page's cursor at that
 *  moment, since an indexed trade never changes. React Query pauses interval
 *  polling while the tab is hidden (`refetchIntervalInBackground` defaults to
 *  false).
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
  const inputKey = JSON.stringify(input);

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
  const latestPage = latest.data;
  const newest = useMemo(
    () => (latestPage?.available ? latestPage.trades : []),
    [latestPage]
  );
  const latestCursor = latestPage?.available ? latestPage.nextCursor : null;

  const [anchorState, setAnchor] = useState<OlderAnchor | null>(null);
  // A scope or wallet change starts over from the newest page.
  const anchor = anchorState?.inputKey === inputKey ? anchorState : null;

  const apiUtils = api.useUtils();
  const older = useInfiniteQuery({
    queryKey: [["trades", "olderPages"], { input, cursor: anchor?.cursor }],
    queryFn: ({ pageParam }) =>
      apiUtils.client.local.trades.getTrades.query(
        { ...input, cursor: pageParam },
        { context: { skipBatch: true } }
      ),
    initialPageParam: anchor?.cursor ?? "",
    getNextPageParam: (lastPage) =>
      lastPage.available ? (lastPage.nextCursor ?? undefined) : undefined,
    enabled: Boolean(anchor),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  // Once more trades have arrived than a page holds (e.g. the tab was
  // hidden, or SQS restarted), the newest page no longer reaches the older
  // ones. Start them again below the current newest page rather than show a
  // list with a hole in it. Set while rendering, as React suggests for state
  // derived from new props, so the stale older pages never render.
  if (
    anchor &&
    newest.length > 0 &&
    !newest.some((trade) => trade.key === anchor.afterKey)
  ) {
    setAnchor(
      latestCursor
        ? {
            inputKey,
            cursor: latestCursor,
            afterKey: newest[newest.length - 1].key,
          }
        : null
    );
  }

  const trades = useMemo(() => {
    if (!anchor) return newest;
    const keys = new Set(newest.map((trade) => trade.key));
    const olderTrades =
      older.data?.pages.flatMap((page) =>
        page.available ? page.trades : []
      ) ?? [];
    return [...newest, ...olderTrades.filter((trade) => !keys.has(trade.key))];
  }, [anchor, newest, older.data]);

  const { fetchNextPage: fetchOlderPage } = older;
  const fetchNextPage = useCallback(() => {
    if (anchor) {
      fetchOlderPage();
    } else if (latestCursor && newest.length > 0) {
      setAnchor({
        inputKey,
        cursor: latestCursor,
        afterKey: newest[newest.length - 1].key,
      });
    }
  }, [anchor, fetchOlderPage, latestCursor, newest, inputKey]);

  const isUnavailable =
    latest.isError || (!!latestPage && !latestPage.available);

  // The newest page carries SQS's current coverage start.
  const coverageSince =
    latestPage && latestPage.available ? latestPage.coverageSince : null;

  return {
    trades,
    coverageSince,
    isLoading: latest.isLoading,
    isUnavailable,
    hasNextPage: anchor
      ? older.isPending || older.hasNextPage
      : Boolean(latestCursor),
    fetchNextPage,
    isFetchingNextPage: anchor ? older.isFetching : false,
  };
}
