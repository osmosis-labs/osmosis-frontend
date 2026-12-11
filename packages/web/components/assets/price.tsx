import { CommonPriceChartTimeFrame } from "@osmosis-labs/server";
import { PricePretty, RatePretty } from "@osmosis-labs/unit";
import { Dec } from "@osmosis-labs/unit";
import { keepPreviousData } from "@tanstack/react-query";
import classNames from "classnames";
import { FunctionComponent, useMemo } from "react";

import { Icon } from "~/components/assets/icon";
import { useTranslation } from "~/hooks";
import { theme } from "~/tailwind.config";
import { api } from "~/utils/trpc";

import { Sparkline } from "../chart/sparkline";
import { CustomClasses } from "../types";

// 0.1%
const THRESHOLD = 0.001;

/** Colored price change text with up/down arrow. */
export const PriceChange: FunctionComponent<
  {
    priceChange: RatePretty;
    overrideTextClasses?: string;
    value?: PricePretty;
  } & CustomClasses
> = ({ priceChange, overrideTextClasses = "body1", className, value }) => {
  const isBullish = priceChange.toDec().gte(new Dec(THRESHOLD));
  const isBearish = priceChange.toDec().lte(new Dec(-THRESHOLD));
  const isFlat = !isBullish && !isBearish;

  // remove negative symbol since we're using arrows
  if (isBearish) {
    priceChange = priceChange.mul(new RatePretty(-1));
    value = value?.mul(new RatePretty(-1));
  }

  const priceChangeDisplay = priceChange
    .maxDecimals(1)
    .inequalitySymbol(false)
    .toString();

  const formattedPriceChangeDisplay =
    value !== undefined ? `(${priceChangeDisplay})` : priceChangeDisplay;

  return (
    <div className={classNames("flex items-center gap-1", className)}>
      {isBullish && (
        <Icon
          id="triangle-down"
          className="mb-1 shrink-0 rotate-180 transform text-bullish-400"
          height={10}
          width={10}
        />
      )}
      {isBearish && (
        <Icon
          id="triangle-down"
          className="mt-1 shrink-0 text-rust-400"
          height={10}
          width={10}
        />
      )}
      <div
        className={classNames(
          {
            "text-bullish-400": isBullish,
            "text-rust-400": isBearish,
            "text-wosmongton-200": isFlat,
          },
          overrideTextClasses
        )}
      >
        {value !== undefined ? value.toString() + " " : null}

        {isFlat ? "0.0%" : formattedPriceChangeDisplay}
      </div>
    </div>
  );
};

/** Historical price sparkline. */
export const HistoricalPriceSparkline: FunctionComponent<{
  coinMinimalDenom: string;
  timeFrame: CommonPriceChartTimeFrame;
  height?: number;
  width?: number;
  /**
   * Pre-fetched close prices from a page-level batch query (e.g. AssetsInfoTable).
   * When provided, skips the per-row `getAssetHistoricalPrice` request.
   */
  prefetchedPrices?: {
    closes?: number[];
    isLoading?: boolean;
  };
}> = ({ coinMinimalDenom, timeFrame, height, width, prefetchedPrices }) => {
  const { t } = useTranslation();

  const usePrefetched = prefetchedPrices !== undefined;
  const { data: recentPrices, isLoading: isQueryLoading } =
    api.edge.assets.getAssetHistoricalPrice.useQuery(
      {
        coinMinimalDenom,
        timeFrame,
      },
      {
        enabled: !usePrefetched,
        staleTime: 1000 * 30, // 30 secs
        placeholderData: keepPreviousData,
      }
    );

  const isLoading = usePrefetched
    ? Boolean(prefetchedPrices.isLoading)
    : isQueryLoading;

  const prefetchedCloses = prefetchedPrices?.closes;
  const recentPriceCloses = useMemo(
    () =>
      usePrefetched
        ? (prefetchedCloses ?? [])
        : recentPrices
          ? recentPrices.map((p) => p.close)
          : [],
    [usePrefetched, prefetchedCloses, recentPrices]
  );

  const firstPrice = recentPriceCloses.length > 0 ? recentPriceCloses[0] : null;
  const lastPrice =
    recentPriceCloses.length > 0
      ? recentPriceCloses[recentPriceCloses.length - 1]
      : null;
  const isBullish =
    firstPrice !== null && lastPrice !== null && lastPrice > firstPrice;
  const isBearish =
    firstPrice !== null && lastPrice !== null && lastPrice < firstPrice;

  let color: string;
  if (isBullish) {
    color = theme.colors.bullish[400];
  } else if (isBearish) {
    color = theme.colors.rust[400];
  } else {
    color = theme.colors.wosmongton[200];
  }

  // If empty, is likely error state
  return recentPriceCloses.length > 0 ? (
    <Sparkline
      height={height ?? 50}
      width={width ?? 80}
      lineWidth={2}
      data={recentPriceCloses}
      color={color}
    />
  ) : isLoading ? (
    // Placeholder div to take up space for missing data
    <div
      style={{
        width,
        height,
      }}
      className={classNames({ "w-20": !width, "h-[3.125rem]": !height })}
    />
  ) : (
    <div
      style={{
        width,
        height,
      }}
      className={classNames("body1 text-center text-osmoverse-500", {
        "w-20": !width,
        "h-[3.125rem]": !height,
      })}
    >
      {t("errors.noData")}
    </div>
  );
};
