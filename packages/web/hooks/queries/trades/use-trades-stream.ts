import type { MappedTrade } from "@osmosis-labs/server";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import type { TradesScope } from "~/components/trades/types";
import { api } from "~/utils/trpc";

/** Where older pages start: the newest page's cursor when the reader first
 *  asked for more, and every trade polled since, so trades that drop off the
 *  polled newest page stay listed. */
type OlderAnchor = {
  inputKey: string;
  cursor: string;
  trades: MappedTrade[];
};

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

  // Each poll that still overlaps the snapshot adds its new trades to it, so
  // the list stays continuous however long the tab stays open. A poll that
  // no longer overlaps (more than a page of trades while the tab was hidden,
  // or an SQS restart, which can also leave the page empty) drops the older
  // pages and starts over from the newest page. Set while rendering, as React
  // suggests for state derived from new props, so stale rows never render.
  const snapshotSync = useMemo(() => {
    if (!anchor || !latestPage?.available) return undefined;
    const snapshotKeys = new Set(anchor.trades.map((trade) => trade.key));
    if (!newest.some((trade) => snapshotKeys.has(trade.key))) return null;
    const added = newest.filter((trade) => !snapshotKeys.has(trade.key));
    return added.length > 0
      ? { ...anchor, trades: [...added, ...anchor.trades] }
      : undefined;
  }, [anchor, latestPage, newest]);
  if (snapshotSync !== undefined) setAnchor(snapshotSync);

  const trades = useMemo(() => {
    if (!anchor) return newest;
    const olderTrades =
      older.data?.pages.flatMap((page) =>
        page.available ? page.trades : []
      ) ?? [];
    const keys = new Set<string>();
    return [...newest, ...anchor.trades, ...olderTrades].filter((trade) => {
      if (keys.has(trade.key)) return false;
      keys.add(trade.key);
      return true;
    });
  }, [anchor, newest, older.data]);

  const { fetchNextPage: fetchOlderPage } = older;
  const fetchNextPage = useCallback(() => {
    if (anchor) {
      fetchOlderPage();
    } else if (latestCursor && newest.length > 0) {
      setAnchor({ inputKey, cursor: latestCursor, trades: newest });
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
