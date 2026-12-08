import type {
  MappedTradeWindowAggregates,
  SQSTradeWindow,
} from "@osmosis-labs/server";
import { Dec, IntPretty, PricePretty } from "@osmosis-labs/unit";
import { shorten } from "@osmosis-labs/utils";
import classNames from "classnames";
import dayjs from "dayjs";
import { FunctionComponent, useState } from "react";

import { Icon } from "~/components/assets";
import { Tooltip } from "~/components/tooltip";
import { AggregateStatCard } from "~/components/trades/aggregate-stat-card";
import type { TradesScope } from "~/components/trades/types";
import { ChartButton, IconButton } from "~/components/ui/button";
import { useTranslation } from "~/hooks";
import { useTradesAggregates } from "~/hooks/queries/trades/use-trades-aggregates";
import { formatFiatPrice } from "~/utils/formatter";

type TradesAggregatesProps = TradesScope & {
  /** Active wallet filter, read from the URL by the parent. */
  wallet?: string;
  /** Clears the wallet filter. The parent removes it from the URL. */
  onClearWallet: () => void;
  refetchInterval: number;
  className?: string;
};

const WINDOWS: SQSTradeWindow[] = ["24h", "7d"];

const WINDOW_SECONDS: Record<SQSTradeWindow, number> = {
  "24h": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
};

const formatCount = (count: number) =>
  new IntPretty(new Dec(count)).maxDecimals(0).toString();

/** USD volume, or "-" when no trade on that side was priced. Never "$0". */
const formatVolume = (volume: PricePretty | undefined) =>
  volume ? formatFiatPrice(volume) : "-";

/** Rolling 24h / 7d buy and sell activity for a pool or an asset, optionally
 *  scoped to one wallet. Hidden entirely while SQS trades are unavailable, so
 *  that state never renders as zero counts. */
export const TradesAggregates: FunctionComponent<TradesAggregatesProps> = (
  props
) => {
  const { wallet, onClearWallet, refetchInterval, className } = props;
  const tradesScope: TradesScope =
    props.scope === "pool"
      ? { scope: "pool", poolId: props.poolId }
      : { scope: "asset", coinMinimalDenom: props.coinMinimalDenom };
  const { t } = useTranslation();
  const [mobileWindow, setMobileWindow] = useState<SQSTradeWindow>("24h");

  const { windows, coverageSince, isLoading, isUnavailable } =
    useTradesAggregates({
      tradesScope,
      wallet,
      refetchInterval,
    });

  if (isUnavailable) return null;

  /** SQS only holds trades since its last restart, so a window that starts
   *  earlier is labelled with where its data really starts. */
  const coverageLabel = (window: SQSTradeWindow) => {
    if (coverageSince === null) return undefined;
    const windowStart = dayjs().subtract(WINDOW_SECONDS[window], "second");
    if (!dayjs.unix(coverageSince).isAfter(windowStart)) return undefined;
    return t("tradesAggregates.since", {
      time: dayjs.unix(coverageSince).format("MMM D, HH:mm"),
    });
  };

  const windowTitle = (window: SQSTradeWindow) =>
    window === "24h"
      ? t("tradesAggregates.window24h")
      : t("tradesAggregates.window7d");

  const getStats = (aggregates: MappedTradeWindowAggregates | undefined) => {
    const stats = [
      {
        key: "buys",
        title: t("tradesAggregates.stat.buys"),
        value: aggregates ? formatCount(aggregates.buys) : "",
      },
      {
        key: "sells",
        title: t("tradesAggregates.stat.sells"),
        value: aggregates ? formatCount(aggregates.sells) : "",
      },
      {
        key: "buyVolume",
        title: t("tradesAggregates.stat.buyVolume"),
        value: aggregates ? formatVolume(aggregates.buyVolumeUsd) : "",
      },
      {
        key: "sellVolume",
        title: t("tradesAggregates.stat.sellVolume"),
        value: aggregates ? formatVolume(aggregates.sellVolumeUsd) : "",
      },
    ];
    // With a wallet filter the distinct counts are always 0 or 1, so they are
    // left out rather than shown as degenerate numbers.
    if (!wallet) {
      stats.push(
        {
          key: "distinctBuyers",
          title: t("tradesAggregates.stat.distinctBuyers"),
          value: aggregates ? formatCount(aggregates.distinctBuyers) : "",
        },
        {
          key: "distinctSellers",
          title: t("tradesAggregates.stat.distinctSellers"),
          value: aggregates ? formatCount(aggregates.distinctSellers) : "",
        }
      );
    }
    return stats;
  };

  const visibleWindows = isLoading
    ? WINDOWS
    : WINDOWS.filter((window) => windows?.[window]);

  return (
    <section className={classNames("flex flex-col gap-6", className)}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h5>{t("tradesAggregates.title")}</h5>
          <Tooltip content={t("tradesAggregates.coverage")}>
            <Icon id="info" className="h-4 w-4 text-osmoverse-300" />
          </Tooltip>
        </div>
        {visibleWindows.length > 1 && (
          <div className="hidden gap-1 sm:flex">
            {visibleWindows.map((window) => (
              <ChartButton
                key={window}
                label={windowTitle(window)}
                selected={mobileWindow === window}
                onClick={() => setMobileWindow(window)}
              />
            ))}
          </div>
        )}
      </header>

      {wallet && (
        <div className="body2 flex w-fit items-center gap-2 rounded-full border border-osmoverse-700 bg-osmoverse-825 py-1 pl-4 pr-1 text-osmoverse-100">
          <span title={wallet}>
            {t("tradesAggregates.filter.activeWallet", {
              wallet: shorten(wallet, { prefixLength: 9, suffixLength: 5 }),
            })}
          </span>
          <IconButton
            variant="ghost"
            size="sm-icon"
            aria-label={t("tradesAggregates.filter.clear")}
            className="text-osmoverse-300 hover:text-osmoverse-100"
            icon={<Icon id="close-thin" width={16} height={16} />}
            onClick={onClearWallet}
          />
        </div>
      )}

      {!isLoading && visibleWindows.length === 0 ? (
        <p className="body2 text-osmoverse-300">
          {t("tradesAggregates.empty")}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-1">
          {visibleWindows.map((window) => (
            <AggregateStatCard
              key={window}
              className={classNames({
                "sm:hidden":
                  visibleWindows.length > 1 && window !== mobileWindow,
              })}
              title={windowTitle(window)}
              subtitle={coverageLabel(window)}
              stats={getStats(windows?.[window])}
              isLoading={isLoading}
            />
          ))}
        </div>
      )}
    </section>
  );
};
