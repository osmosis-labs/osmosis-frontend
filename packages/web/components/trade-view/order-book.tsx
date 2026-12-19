import type { YourBookOrder } from "@osmosis-labs/server";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { FunctionComponent, useMemo, useState } from "react";

import { Icon } from "~/components/assets";
import { OrderbookDepthPanel } from "~/components/chart/aggregated-depth";
import { useOrderbookDepthPreferences } from "~/components/trade-view/depth-preferences";
import { useFeatureFlags, useTranslation } from "~/hooks";
import { useOrderbookOrders } from "~/hooks/limit-orders/use-orderbook";
import { useWallet } from "~/hooks/use-wallet";
import { useTRPC } from "~/utils/trpc";

/**
 * Live depth for one orderbook pool. Prices are quote per base in the
 * orderbook's own orientation, so the symbols passed must be that book's
 * base and quote.
 *
 * Depth that cannot be read (a failed first load, or a result the server
 * marks unavailable) renders as unavailable, never as an empty book.
 *
 * The header (title, and an "Open orderbook" link unless hidden) is the same
 * wherever the book is shown.
 */
export const OrderBook: FunctionComponent<{
  poolId?: string;
  /** The book's contract address; with it, the connected wallet's orders are marked. */
  contractAddress?: string;
  baseSymbol?: string;
  quoteSymbol?: string;
  onPriceSelect?: (price: number) => void;
  /** Hide the link to the orderbook pool page (when already on it). */
  hideOpenOrderbookLink?: boolean;
  /** Rows per side; omit for the panel's default. */
  visibleLevels?: number;
}> = ({
  poolId,
  contractAddress,
  baseSymbol,
  quoteSymbol,
  onPriceSelect,
  hideOpenOrderbookLink = false,
  visibleLevels,
}) => {
  const api = useTRPC();
  const { t } = useTranslation();

  // Whether CL pool liquidity is included: remembered per browser and shared
  // by every order book on the page. localStorage is read synchronously when
  // the store is created (this component is client only), so a user who
  // turned it off never triggers a CL fetch.
  const includeCl = useOrderbookDepthPreferences((s) => s.includeCl);
  const setIncludeCl = useOrderbookDepthPreferences((s) => s.setIncludeCl);
  const showEdges = useOrderbookDepthPreferences((s) => s.showEdges);
  const setShowEdges = useOrderbookDepthPreferences((s) => s.setShowEdges);

  // Bucket size for depth aggregation; undefined means raw ticks. A size picked
  // for one pool can round another pool's prices to zero, so reset it when the
  // pool changes.
  const [bucketSize, setBucketSize] = useState<number | undefined>(undefined);
  const [bucketPoolId, setBucketPoolId] = useState(poolId);
  if (bucketPoolId !== poolId) {
    setBucketPoolId(poolId);
    setBucketSize(undefined);
  }

  const {
    data: depthData,
    isLoading,
    isError,
    isRefetching,
  } = useQuery(
    api.edge.pools.getPairDepth.queryOptions(
      { poolId: poolId ?? "", bucketSize, includeCl },
      {
        enabled: Boolean(poolId),
        refetchInterval: 30000,
        // Keep showing the last depth while bucketing changes, but never carry
        // one pool's depth over to another: its prices and quantities would be
        // shown under the new pair's symbols.
        placeholderData: (previousData, previousQuery) =>
          (previousQuery?.queryKey[1] as { input?: { poolId?: string } })?.input
            ?.poolId === poolId
            ? previousData
            : undefined,
        staleTime: 0,
      }
    )
  );

  // The wallet's active orders only, so filled and closed orders can't take
  // the page's slots. The chart's order lines read the same query. With no
  // wallet connected it is disabled, so nothing is requested.
  const { address } = useWallet();
  const featureFlags = useFeatureFlags();
  const { orders } = useOrderbookOrders({
    userAddress: address ?? "",
    pageSize: 100,
    refetchInterval: featureFlags.sqsActiveOrders ? 10000 : 30000,
    filter: "active",
    sort: { keyPath: "placedAt", direction: "desc" },
  });
  const yourOrders = useMemo(() => {
    const bids: YourBookOrder[] = [];
    const asks: YourBookOrder[] = [];
    if (!contractAddress) return { bids, asks };
    for (const o of orders) {
      if (o.orderbookAddress !== contractAddress) continue;
      if (o.status !== "open" && o.status !== "partiallyFilled") continue;
      const price = Number(o.price.toString());
      // Unfilled amount in the order's input asset, minimal units.
      const unfilled = Math.max(o.placed_quantity - o.totalFilled, 0);
      if (!(price > 0) || !(unfilled > 0) || !o.baseAsset || !o.quoteAsset)
        continue;
      if (o.order_direction === "ask") {
        asks.push({
          tickId: o.tick_id,
          price,
          quantity: unfilled / Math.pow(10, o.baseAsset.decimals),
        });
      } else {
        // A bid's input is quote; convert to base the way the levels do.
        bids.push({
          tickId: o.tick_id,
          price,
          quantity: unfilled / Math.pow(10, o.quoteAsset.decimals) / price,
        });
      }
    }
    return { bids, asks };
  }, [orders, contractAddress]);

  const pair = baseSymbol && quoteSymbol ? `${baseSymbol}/${quoteSymbol}` : "";
  const header = (
    <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3 pb-2">
      <div className="flex min-w-0 items-baseline gap-2">
        <h6 className="shrink-0 text-osmoverse-200">
          {t("tradeView.orderBook")}
        </h6>
        {pair && (
          <span className="body2 truncate text-osmoverse-400" title={pair}>
            {pair}
          </span>
        )}
      </div>
      {!hideOpenOrderbookLink && poolId && pair && (
        <Link
          href={`/pool/${poolId}`}
          aria-label={t("limitOrders.openOrderbook", { pair })}
          title={t("limitOrders.openOrderbook", { pair })}
          className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-wosmongton-300 transition-colors hover:bg-osmoverse-800 hover:text-wosmongton-200"
        >
          <Icon id="arrow-up-right" width={18} height={18} aria-hidden />
        </Link>
      )}
    </div>
  );

  if (isError && !depthData) {
    return (
      <div className="flex h-full flex-col">
        {header}
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center">
          <p className="body2 text-osmoverse-300">
            {t("pool.orderbookPool.depthUnavailable")}
          </p>
          <p className="caption text-osmoverse-500">
            {t("pool.orderbookPool.depthUnavailableDesc")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {header}
      <div className="min-h-0 flex-1">
        <OrderbookDepthPanel
          bids={depthData?.bids ?? []}
          asks={depthData?.asks ?? []}
          midPrice={depthData?.midPrice ?? 0}
          bidPrice={depthData?.bidPrice}
          askPrice={depthData?.askPrice}
          groupingOptions={depthData?.groupingOptions ?? []}
          baseSymbol={baseSymbol}
          quoteSymbol={quoteSymbol}
          onPriceSelect={onPriceSelect}
          // A failed poll keeps the last book on screen, but not as live.
          isLive={!isRefetching && !isError}
          isRefetching={isRefetching}
          isLoading={(isLoading || !poolId) && !depthData}
          isError={isError || Boolean(depthData?.unavailable)}
          bucketSize={bucketSize}
          onBucketSizeChange={setBucketSize}
          clIncluded={(depthData?.clPoolIds?.length ?? 0) > 0}
          clUnavailable={depthData?.clUnavailable}
          clEnabled={includeCl}
          onClEnabledChange={setIncludeCl}
          visibleLevels={visibleLevels}
          showEdges={showEdges}
          onShowEdgesChange={setShowEdges}
          yourOrders={yourOrders}
        />
      </div>
    </div>
  );
};
