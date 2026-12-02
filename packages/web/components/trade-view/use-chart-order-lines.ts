import type { MappedLimitOrder } from "@osmosis-labs/server";
import { Dec } from "@osmosis-labs/unit";
import { useMemo } from "react";

import type { ChartPriceLine } from "~/components/chart/light-weight-charts/advanced-chart";
import { useCanonicalOrderbookForPair } from "~/components/trade-view/hooks";
import { useFeatureFlags } from "~/hooks";
import { useOrderbookOrders } from "~/hooks/limit-orders/use-orderbook";
import { usePrice } from "~/hooks/queries/assets/use-price";
import { useWallet } from "~/hooks/use-wallet";

/**
 * A chart line for an open order, in the chart's USD units, or undefined when
 * the order can't be placed exactly (no base asset metadata for its price).
 * `order.price` is quote per base in display units, so the USD price of the
 * base is that times the quote's USD price.
 */
export function orderToChartPriceLine(
  order: MappedLimitOrder,
  quoteUsdPrice: Dec
): ChartPriceLine | undefined {
  const { baseAsset, order_direction, price } = order;
  if (!baseAsset) return undefined;
  const usd = Number(price.mul(quoteUsdPrice).toString());
  if (!Number.isFinite(usd) || usd <= 0) return undefined;
  return {
    id: `${order.orderbookAddress}-${order.tick_id}-${order.order_id}`,
    price: usd,
    side: order_direction,
  };
}

/**
 * Lines for the connected wallet's open and partly filled orders on the
 * orderbook of `base`/`quote` (or the pool `poolId`), for a USD chart of
 * `base`. Empty unless the book's base is the charted asset: a reversed book
 * would need inverted prices, so it draws nothing rather than plot wrong units.
 * Makes no order or price requests while disconnected or without a matching book.
 */
export function useChartOrderLines({
  base,
  quote,
  poolId,
}: {
  base?: string;
  quote?: string;
  poolId?: string;
}): ChartPriceLine[] | undefined {
  const { address } = useWallet();
  const featureFlags = useFeatureFlags();
  const { orderbook } = useCanonicalOrderbookForPair({
    coinMinimalDenomA: base,
    coinMinimalDenomB: quote,
    poolId,
  });
  const isCharted = Boolean(base) && orderbook?.baseDenom === base;

  // The wallet's active orders only, so filled and closed orders can't take
  // the page's slots. The order book's level markers read the same query.
  const { orders } = useOrderbookOrders({
    userAddress: isCharted ? (address ?? "") : "",
    pageSize: 100,
    refetchInterval: featureFlags.sqsActiveOrders ? 10000 : 30000,
    filter: "active",
    sort: { keyPath: "placedAt", direction: "desc" },
  });

  const { price: quotePrice } = usePrice(
    isCharted && orderbook
      ? { coinMinimalDenom: orderbook.quoteDenom }
      : undefined
  );
  const quoteUsdPrice = quotePrice?.toDec();

  return useMemo(() => {
    if (!isCharted || !orderbook || !quoteUsdPrice?.isPositive()) {
      return undefined;
    }
    const lines = orders
      .filter(
        (o) =>
          o.orderbookAddress === orderbook.contractAddress &&
          (o.status === "open" || o.status === "partiallyFilled")
      )
      .map((o) => orderToChartPriceLine(o, quoteUsdPrice))
      .filter((line): line is ChartPriceLine => line !== undefined);
    return lines.length ? lines : undefined;
  }, [isCharted, orderbook, orders, quoteUsdPrice]);
}
