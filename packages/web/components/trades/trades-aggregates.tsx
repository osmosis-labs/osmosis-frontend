import type { SQSTradeWindow } from "@osmosis-labs/server";
import { shorten } from "@osmosis-labs/utils";
import classNames from "classnames";
import dayjs from "dayjs";
import { FunctionComponent, useState } from "react";

import { AggregateStatCard } from "~/components/trades/aggregate-stat-card";
import type { TradesScope } from "~/components/trades/types";
import { ChartButton } from "~/components/ui/button";
import { useTranslation } from "~/hooks";
import { useTradesAggregates } from "~/hooks/queries/trades/use-trades-aggregates";

type TradesAggregatesProps = TradesScope & {
  /** Active wallet filter, read from the URL by the parent. */
  wallet?: string;
  refetchInterval: number;
  /** One window at a time with a 24h/7d toggle at every width, for narrow
   *  columns such as the asset page sidebar. */
  compact?: boolean;
  className?: string;
};

const WINDOWS: SQSTradeWindow[] = ["24h", "7d"];

const WINDOW_SECONDS: Record<SQSTradeWindow, number> = {
  "24h": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
};

/** Rolling 24h / 7d buy and sell activity for a pool or an asset, optionally
 *  scoped to one wallet. Hidden entirely while SQS trades are unavailable, so
 *  that state never renders as zero counts. */
export const TradesAggregates: FunctionComponent<TradesAggregatesProps> = (
  props
) => {
  const { wallet, refetchInterval, compact, className } = props;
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

  // SQS gives no buy or sell side to trades in pools it can't orient
  // (stableswap, transmuter, or no quote asset), so a pool's counts are all
  // zero even while it trades. Hide the panel rather than show zeros above a
  // list of trades.
  const hasNoSides =
    props.scope === "pool" &&
    !isLoading &&
    WINDOWS.every((window) => {
      const aggregates = windows?.[window];
      return !aggregates || aggregates.buys + aggregates.sells === 0;
    });
  if (hasNoSides) return null;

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

  const visibleWindows = isLoading
    ? WINDOWS
    : WINDOWS.filter((window) => windows?.[window]);

  return (
    <section className={classNames("flex flex-col gap-3", className)}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h5>{t("tradesAggregates.title")}</h5>
        {visibleWindows.length > 1 && (
          <div
            className={classNames("gap-1", compact ? "flex" : "hidden sm:flex")}
          >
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

      {/* In a sidebar the trades list is out of view, so say which wallet
          these counts are for. The list beside it holds the clear button. */}
      {compact && wallet && (
        <p className="body2 text-osmoverse-300" title={wallet}>
          {t("tradesAggregates.filter.activeWallet", {
            wallet: shorten(wallet, { prefixLength: 9, suffixLength: 5 }),
          })}
        </p>
      )}

      {!isLoading && visibleWindows.length === 0 ? (
        <p className="body2 text-osmoverse-300">
          {t("tradesAggregates.empty")}
        </p>
      ) : (
        <div
          className={classNames(
            "grid gap-4",
            compact ? "grid-cols-1" : "grid-cols-2 sm:grid-cols-1"
          )}
        >
          {visibleWindows.map((window) => (
            <AggregateStatCard
              key={window}
              className={classNames(
                visibleWindows.length > 1 &&
                  window !== mobileWindow &&
                  (compact ? "hidden" : "sm:hidden")
              )}
              title={windowTitle(window)}
              subtitle={coverageLabel(window)}
              aggregates={windows?.[window]}
              showWallets={!wallet}
              isLoading={isLoading}
            />
          ))}
        </div>
      )}
    </section>
  );
};
