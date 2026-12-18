import { useQueryClient } from "@tanstack/react-query";
import Script from "next/script";
import { FunctionComponent, useMemo } from "react";

import { AdvancedChart } from "~/components/chart/light-weight-charts/advanced-chart";
import { ChartUnavailable } from "~/components/chart/price-historical";
import { TRADING_VIEW_LOADER_SRC } from "~/components/trade-view/prefetch-chart";
import { useChartOrderLines } from "~/components/trade-view/use-chart-order-lines";
import { historicalDatafeed } from "~/utils/trading-view";
import { useTRPC } from "~/utils/trpc";

/**
 * USD price chart of a single asset, as on the asset page. With `quote` (or
 * `poolId`) naming an orderbook that trades `coinDenom` as its base, the
 * connected wallet's open orders on it are drawn as price lines.
 */
export const AssetUsdChart: FunctionComponent<{
  coinDenom?: string;
  quote?: string;
  poolId?: string;
}> = ({ coinDenom, quote, poolId }) => {
  const priceLines = useChartOrderLines({ base: coinDenom, quote, poolId });
  const api = useTRPC();
  const queryClient = useQueryClient();
  const datafeed = useMemo(
    () => historicalDatafeed({ api, queryClient }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  return (
    <>
      {/* next/script loads a given src only once. */}
      <Script src={TRADING_VIEW_LOADER_SRC} strategy="afterInteractive" />
      {coinDenom ? (
        // A denom change switches the symbol on the live chart.
        <AdvancedChart
          coinDenom={coinDenom}
          datafeed={datafeed}
          priceLines={priceLines}
        />
      ) : (
        <ChartUnavailable />
      )}
    </>
  );
};
