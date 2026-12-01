import type { MappedLimitOrder } from "@osmosis-labs/server";
import { CoinPretty, Dec } from "@osmosis-labs/unit";
import { useMemo } from "react";

import type { ChartPriceLine } from "~/components/chart/light-weight-charts/advanced-chart";
import { useCanonicalOrderbookForPair } from "~/components/trade-view/hooks";
import { useFeatureFlags, useTranslation } from "~/hooks";
import { useOrderbookOrders } from "~/hooks/limit-orders/use-orderbook";
import { usePrice } from "~/hooks/queries/assets/use-price";
import { useWallet } from "~/hooks/use-wallet";
import { formatPretty } from "~/utils/formatter";

/**
 * A chart line for an open order, in the chart's USD units, or undefined when
 * the order can't be placed exactly (no asset metadata for its decimals).
 * `order.price` is quote per base in display units, so the USD price of the
 * base is that times the quote's USD price.
 */
export function orderToChartPriceLine(
  order: MappedLimitOrder,
  quoteUsdPrice: Dec,
  labels: { buy: string; sell: string }
): ChartPriceLine | undefined {
  const { baseAsset, order_direction, placed_quantity, output, price } = order;
  if (!baseAsset) return undefined;
  const usd = Number(price.mul(quoteUsdPrice).toString());
  if (!Number.isFinite(usd) || usd <= 0) return undefined;

  // An ask is placed in the base asset; a bid's base amount is what it buys.
  const baseAmount = order_direction === "ask" ? placed_quantity : output;
  const size = formatPretty(
    new CoinPretty(
      {
        coinDecimals: baseAsset.decimals,
        coinDenom: baseAsset.symbol,
        coinMinimalDenom: baseAsset.coinMinimalDenom,
      },
      baseAmount
    )
  );
  return {
    price: usd,
    text: `${order_direction === "bid" ? labels.buy : labels.sell} ${size}`,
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
  const { t } = useTranslation();
  const { address } = useWallet();
  const featureFlags = useFeatureFlags();
  const { orderbook } = useCanonicalOrderbookForPair({
    coinMinimalDenomA: base,
    coinMinimalDenomB: quote,
    poolId,
  });
  const isCharted = Boolean(base) && orderbook?.baseDenom === base;

  // The same parameters as the pool page's "Your orders" list, so both read
  // one cached query rather than making a second request. Open and partly
  // filled orders are picked out below.
  const { orders } = useOrderbookOrders({
    userAddress: isCharted ? (address ?? "") : "",
    pageSize: 100,
    refetchInterval: featureFlags.sqsActiveOrders ? 10000 : 30000,
    sort: { keyPath: "placedAt", direction: "desc" },
  });

  const { price: quotePrice } = usePrice(
    isCharted && orderbook
      ? { coinMinimalDenom: orderbook.quoteDenom }
      : undefined
  );
  const quoteUsdPrice = quotePrice?.toDec();

  const buy = t("limitOrders.buy");
  const sell = t("limitOrders.sell");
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
      .map((o) => orderToChartPriceLine(o, quoteUsdPrice, { buy, sell }))
      .filter((line): line is ChartPriceLine => line !== undefined);
    return lines.length ? lines : undefined;
  }, [isCharted, orderbook, orders, quoteUsdPrice, buy, sell]);
}
