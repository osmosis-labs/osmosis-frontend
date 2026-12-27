import type { MappedTradeWindowAggregates } from "@osmosis-labs/server";
import { Dec, IntPretty, PricePretty } from "@osmosis-labs/unit";
import classNames from "classnames";
import { Fragment, FunctionComponent, ReactNode } from "react";

import { SkeletonLoader } from "~/components/loaders";
import { useTranslation } from "~/hooks";
import { formatFiatPrice, formatPretty } from "~/utils/formatter";

const formatCount = (count: number) =>
  new IntPretty(new Dec(count)).maxDecimals(0).toString();

/** USD volume, compact from $1K up ($19.4K) and to the cent below, or "-"
 *  when no trade on that side was priced. Never "$0". */
const formatVolume = (volume: PricePretty | undefined) => {
  if (!volume) return "-";
  return volume.toDec().gte(new Dec(1000))
    ? formatPretty(volume)
    : formatFiatPrice(volume);
};

/** One aggregation window: total volume, the buy/sell split as a bar, and
 *  buy and sell columns for volume, trade count and wallets. */
export const AggregateStatCard: FunctionComponent<{
  title: string;
  /** Shown beside the title, e.g. when the window is only partly covered. */
  subtitle?: ReactNode;
  aggregates: MappedTradeWindowAggregates | undefined;
  /** Distinct-wallet counts are left out under a wallet filter, where they
   *  can only be 0 or 1. */
  showWallets: boolean;
  isLoading?: boolean;
  className?: string;
}> = ({ title, subtitle, aggregates, showWallets, isLoading, className }) => {
  const { t } = useTranslation();
  const buyVolume = aggregates?.buyVolumeUsd;
  const sellVolume = aggregates?.sellVolumeUsd;

  // Total of the priced sides. "-" when neither side was priced.
  const totalVolume =
    buyVolume && sellVolume
      ? buyVolume.add(sellVolume)
      : (buyVolume ?? sellVolume);

  // Trades without a USD value are missing from the volumes, so the total is
  // labelled as priced volume and the split is not drawn unless every trade
  // was priced.
  const isFullyPriced =
    !!aggregates &&
    aggregates.pricedBuys === aggregates.buys &&
    aggregates.pricedSells === aggregates.sells;
  const buyShare =
    isFullyPriced && totalVolume && totalVolume.toDec().isPositive()
      ? Number(
          (buyVolume?.toDec() ?? new Dec(0)).quo(totalVolume.toDec()).toString()
        )
      : undefined;

  const rows = [
    {
      key: "volume",
      title: t("tradesAggregates.stat.volume"),
      buy: aggregates ? formatVolume(buyVolume) : "",
      sell: aggregates ? formatVolume(sellVolume) : "",
    },
    {
      key: "trades",
      title: t("tradesAggregates.stat.trades"),
      buy: aggregates ? formatCount(aggregates.buys) : "",
      sell: aggregates ? formatCount(aggregates.sells) : "",
    },
    ...(showWallets
      ? [
          {
            key: "wallets",
            title: t("tradesAggregates.stat.wallets"),
            buy: aggregates ? formatCount(aggregates.distinctBuyers) : "",
            sell: aggregates ? formatCount(aggregates.distinctSellers) : "",
          },
        ]
      : []),
  ];

  return (
    <div
      className={classNames(
        "flex flex-col gap-3 rounded-2xl border border-osmoverse-700 px-4 py-2",
        className
      )}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="subtitle1 text-osmoverse-200">{title}</span>
        {subtitle && (
          <span className="caption text-osmoverse-300">{subtitle}</span>
        )}
      </div>

      <SkeletonLoader className="flex flex-col gap-2" isLoaded={!isLoading}>
        <div className="flex items-baseline gap-2">
          <span className="text-h5 font-h5 text-osmoverse-100">
            {aggregates ? formatVolume(totalVolume) : ""}
          </span>
          <span className="body2 text-osmoverse-300">
            {isFullyPriced || !aggregates
              ? t("tradesAggregates.stat.totalVolume")
              : t("tradesAggregates.stat.pricedVolume")}
          </span>
        </div>
        <div className="flex h-1.5 overflow-hidden rounded-full bg-osmoverse-700">
          {buyShare !== undefined && (
            <>
              <div
                className="bg-bullish-400"
                style={{ width: `${buyShare * 100}%` }}
              />
              <div className="flex-1 bg-rust-400" />
            </>
          )}
        </div>
      </SkeletonLoader>

      <div className="body2 grid grid-cols-[1fr_auto_auto] gap-x-6 gap-y-1">
        <span />
        <span className="text-right text-bullish-400">
          {t("tradesAggregates.side.buy")}
        </span>
        <span className="text-right text-rust-400">
          {t("tradesAggregates.side.sell")}
        </span>
        {rows.map(({ key, title: rowTitle, buy, sell }) => (
          <Fragment key={key}>
            <span className="text-osmoverse-300">{rowTitle}</span>
            <SkeletonLoader
              className="min-w-10 text-right text-osmoverse-100"
              isLoaded={!isLoading}
            >
              {buy}
            </SkeletonLoader>
            <SkeletonLoader
              className="min-w-10 text-right text-osmoverse-100"
              isLoaded={!isLoading}
            >
              {sell}
            </SkeletonLoader>
          </Fragment>
        ))}
      </div>
    </div>
  );
};
