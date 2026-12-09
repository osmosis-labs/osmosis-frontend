import type { MappedTrade } from "@osmosis-labs/server";
import { shorten } from "@osmosis-labs/utils";
import classNames from "classnames";
import dayjs from "dayjs";
import { FunctionComponent, useState } from "react";
import { useCopyToClipboard, useTimeoutFn } from "react-use";

import { CopyIcon, Icon } from "~/components/assets";
import { Intersection } from "~/components/intersection";
import { Spinner } from "~/components/loaders";
import { Tooltip } from "~/components/tooltip";
import {
  filterTrades,
  isFiltering,
  periodCutoff,
  TRADE_PERIODS,
  type TradePeriod,
  type TradeSideFilter,
  useTradesStreamFilters,
} from "~/components/trades/trades-filters";
import type { TradesScope } from "~/components/trades/types";
import { ChartButton } from "~/components/ui/button";
import { useTranslation } from "~/hooks";
import { useTradesStream } from "~/hooks/queries/trades/use-trades-stream";
import { formatFiatPrice, formatPretty } from "~/utils/formatter";

/** Most pages loaded automatically to fill a filtered list. Every loaded page
 *  is refetched on each poll, so past this the reader loads more by hand. */
const MAX_AUTO_PAGES = 5;

/** Type header cycles all, buy only, sell only. */
const NEXT_SIDE: Record<"all" | TradeSideFilter, TradeSideFilter | null> = {
  all: "buy",
  buy: "sell",
  sell: null,
};

/** Literal keys so the localization spec can find each one in source. */
const PERIOD_LABEL_KEYS: Record<TradePeriod, string> = {
  "1h": "tradesStream.filters.period.1h",
  "6h": "tradesStream.filters.period.6h",
  "24h": "tradesStream.filters.period.24h",
};

type TradesStreamProps = TradesScope & {
  /** Active wallet filter, read from the URL by the parent. */
  wallet?: string;
  /** Called with a row's wallet. The parent writes it to the URL. */
  onSelectWallet: (address: string) => void;
  refetchInterval: number;
  className?: string;
};

/** Recent trades for a pool or an asset. Hidden entirely while SQS trades are
 *  unavailable (not ingested yet, disabled, or erroring), so that state is
 *  never shown as an empty list. */
export const TradesStream: FunctionComponent<TradesStreamProps> = (props) => {
  const { wallet, onSelectWallet, refetchInterval, className } = props;
  const tradesScope: TradesScope =
    props.scope === "pool"
      ? { scope: "pool", poolId: props.poolId }
      : { scope: "asset", coinMinimalDenom: props.coinMinimalDenom };
  const { t } = useTranslation();

  const {
    trades,
    coverageSince,
    isLoading,
    isUnavailable,
    pageCount,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useTradesStream({ tradesScope, wallet, refetchInterval });
  // The scrollbar stays hidden until the reader scrolls the list.
  const [hasScrolled, setHasScrolled] = useState(false);
  const { filters, setFilters } = useTradesStreamFilters();

  if (isUnavailable) return null;

  const cutoff = periodCutoff(filters.period, dayjs().unix());
  const visibleTrades = filterTrades(trades, filters, cutoff);
  const filtering = isFiltering(filters);
  // Trades come newest first, so once the oldest loaded trade is before the
  // period, older pages can't add matches.
  const oldestLoaded = trades[trades.length - 1];
  const reachedCutoff =
    cutoff !== undefined && !!oldestLoaded && oldestLoaded.timestamp < cutoff;
  const canLoadMore = hasNextPage && !reachedCutoff;
  const autoLoad = !filtering || pageCount < MAX_AUTO_PAGES;

  return (
    <section className={classNames("flex flex-col gap-6", className)}>
      <header className="flex items-center justify-between gap-2">
        <h5>{t("tradesStream.title")}</h5>
        {/* SQS only holds trades since its last restart, so say where the
            list starts rather than let it read as the full history. */}
        {coverageSince !== null && (
          <span
            className="caption text-osmoverse-300"
            title={dayjs.unix(coverageSince).format("YYYY-MM-DD HH:mm:ss")}
          >
            {t("tradesStream.since", {
              time: dayjs.unix(coverageSince).format("MMM D, HH:mm"),
            })}
          </span>
        )}
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <ChartButton
          label={t("tradesStream.filters.allTime")}
          selected={filters.period === null}
          onClick={() => setFilters({ period: null })}
        />
        {TRADE_PERIODS.map((period: TradePeriod) => (
          <ChartButton
            key={period}
            label={t(PERIOD_LABEL_KEYS[period])}
            selected={filters.period === period}
            onClick={() => setFilters({ period })}
          />
        ))}
        <label className="caption ml-auto flex items-center gap-2 text-osmoverse-300">
          {t("tradesStream.filters.minValue")}
          <span className="flex items-center rounded-lg border border-osmoverse-700 bg-osmoverse-900 px-2 focus-within:border-wosmongton-300">
            <span>$</span>
            <input
              type="number"
              inputMode="decimal"
              min={0}
              placeholder="0"
              className="w-20 bg-transparent py-1 pl-1 text-osmoverse-100 outline-none"
              value={filters.minUsd ?? ""}
              onChange={(e) => {
                const value = Number(e.target.value);
                setFilters({
                  minUsd:
                    e.target.value !== "" && Number.isFinite(value) && value > 0
                      ? value
                      : null,
                });
              }}
            />
          </span>
        </label>
      </div>

      {isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner className="!h-6 !w-6" />
        </div>
      ) : trades.length === 0 ? (
        <p className="body2 py-6 text-center text-osmoverse-300">
          {wallet ? t("tradesStream.walletEmpty") : t("tradesStream.empty")}
        </p>
      ) : visibleTrades.length === 0 && !canLoadMore ? (
        <p className="body2 py-6 text-center text-osmoverse-300">
          {t("tradesStream.filters.noMatches")}
        </p>
      ) : (
        <div
          className={classNames(
            "max-h-[36rem] overflow-auto rounded-2xl border border-osmoverse-700",
            !hasScrolled && "no-scrollbar"
          )}
          onScroll={() => {
            if (!hasScrolled) setHasScrolled(true);
          }}
        >
          {/* The global table style is fixed-layout with a header row that
              sticks below the page navbar. This table scrolls in its own box,
              so it sizes columns to content and sticks its header at the
              box's top. The global style also right-aligns body cells and
              zeroes the first header cell's padding, so alignment is set per
              column here to keep headers over their values. */}
          <table className="w-full min-w-[44rem] table-auto border-collapse">
            <thead className="sticky top-0 z-10 bg-osmoverse-900">
              <tr className="caption !top-0 !z-10 bg-osmoverse-900 text-left text-osmoverse-300">
                <th className="py-3 !pl-4 pr-1.5 font-normal">
                  {t("tradesStream.columns.time")}
                </th>
                <th className="px-1.5 py-3 font-normal">
                  <button
                    type="button"
                    className={classNames(
                      "flex items-center gap-1 hover:text-osmoverse-100",
                      filters.side === "buy" && "text-bullish-400",
                      filters.side === "sell" && "text-rust-400"
                    )}
                    title={t("tradesStream.filters.cycleType")}
                    onClick={() =>
                      setFilters({ side: NEXT_SIDE[filters.side ?? "all"] })
                    }
                  >
                    {filters.side === "buy"
                      ? t("tradesStream.direction.buy")
                      : filters.side === "sell"
                        ? t("tradesStream.direction.sell")
                        : t("tradesStream.columns.type")}
                    <Icon id="caret-down" className="h-3 w-3" />
                  </button>
                </th>
                {/* On phones, Value moves up beside Type so the key numbers
                    show before the table scrolls sideways. */}
                <ValueHeader className="hidden md:table-cell" />
                <th className="px-1.5 py-3 text-right font-normal">
                  {t("tradesStream.columns.sold")}
                </th>
                <th className="px-1.5 py-3 text-right font-normal">
                  {t("tradesStream.columns.received")}
                </th>
                <ValueHeader className="md:hidden" />
                <th className="px-1.5 py-3 font-normal">
                  {t("tradesStream.columns.wallet")}
                </th>
                <th className="px-1.5 py-3 font-normal">
                  <span className="sr-only">
                    {t("tradesStream.columns.tx")}
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleTrades.map((trade) => (
                <TradeRow
                  key={trade.key}
                  trade={trade}
                  onSelectWallet={onSelectWallet}
                />
              ))}
            </tbody>
          </table>
          {canLoadMore &&
            (autoLoad ? (
              // Remounted per page, so a short filtered list keeps loading
              // while the end of the list is still in view.
              <Intersection
                key={pageCount}
                className="flex h-10 items-center justify-center"
                onVisible={() => {
                  if (!isFetchingNextPage) fetchNextPage();
                }}
              >
                {isFetchingNextPage && <Spinner className="!h-4 !w-4" />}
              </Intersection>
            ) : (
              <div className="caption flex flex-col items-center justify-center gap-1 py-3 text-osmoverse-300">
                {visibleTrades.length === 0 &&
                  t("tradesStream.filters.noMatches")}
                {isFetchingNextPage ? (
                  <Spinner className="!h-4 !w-4" />
                ) : (
                  <button
                    type="button"
                    className="text-wosmongton-300 hover:text-wosmongton-200"
                    onClick={() => fetchNextPage()}
                  >
                    {t("tradesStream.filters.loadMore")}
                  </button>
                )}
              </div>
            ))}
        </div>
      )}
    </section>
  );
};

const TradeRow: FunctionComponent<{
  trade: MappedTrade;
  onSelectWallet: (address: string) => void;
}> = ({ trade, onSelectWallet }) => {
  const { t } = useTranslation();
  const time = dayjs.unix(trade.timestamp);
  // dayjs reads anything under 45s as "a few seconds ago"; the shorter
  // label keeps the time column narrow.
  const relativeTime =
    dayjs().diff(time, "second") < 45
      ? t("tradesStream.secondsAgo")
      : time.fromNow();

  return (
    <tr className="body2 border-t border-osmoverse-700 text-osmoverse-100">
      <td
        className="whitespace-nowrap py-3 pl-4 pr-1.5 text-osmoverse-300"
        title={time.format("YYYY-MM-DD HH:mm:ss")}
      >
        {relativeTime}
      </td>
      <td className="px-1.5 py-3 text-left">
        {trade.direction === "buy" && (
          <span className="caption rounded-md bg-bullish-500/10 px-2 py-1 text-bullish-400">
            {t("tradesStream.direction.buy")}
          </span>
        )}
        {trade.direction === "sell" && (
          <span className="caption rounded-md bg-rust-500/10 px-2 py-1 text-rust-400">
            {t("tradesStream.direction.sell")}
          </span>
        )}
      </td>
      <ValueCell trade={trade} className="hidden md:table-cell" />
      <td className="whitespace-nowrap px-1.5 py-3">
        <TradeAmount
          coin={trade.tokenIn}
          coinMinimalDenom={trade.coinMinimalDenomIn}
        />
      </td>
      <td className="whitespace-nowrap px-1.5 py-3">
        <TradeAmount
          coin={trade.tokenOut}
          coinMinimalDenom={trade.coinMinimalDenomOut}
        />
      </td>
      <ValueCell trade={trade} className="md:hidden" />
      <td className="whitespace-nowrap px-1.5 py-3 text-left">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="text-wosmongton-300 hover:text-wosmongton-200"
            title={t("tradesStream.filterByWallet", { wallet: trade.wallet })}
            onClick={(e) => {
              e.stopPropagation();
              onSelectWallet(trade.wallet);
            }}
          >
            {shorten(trade.wallet, { prefixLength: 0, suffixLength: 5 })}
          </button>
          <CopyAddressButton address={trade.wallet} />
        </div>
      </td>
      <td className="px-1.5 py-3 text-left">
        <a
          href={`https://www.mintscan.io/osmosis/txs/${trade.txHash}`}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("tradesStream.viewTx")}
          className="text-osmoverse-300 hover:text-osmoverse-100"
        >
          <Icon id="external-link" className="h-4 w-4" />
        </a>
      </td>
    </tr>
  );
};

const ValueHeader: FunctionComponent<{ className: string }> = ({
  className,
}) => {
  const { t } = useTranslation();
  return (
    <th className={classNames("px-1.5 py-3 text-right font-normal", className)}>
      <Tooltip
        className="justify-end"
        content={t("tradesStream.valueAtIngest")}
      >
        <span className="flex items-center gap-1">
          {t("tradesStream.columns.value")}
          <Icon id="info" className="h-3 w-3" />
        </span>
      </Tooltip>
    </th>
  );
};

const ValueCell: FunctionComponent<{
  trade: MappedTrade;
  className: string;
}> = ({ trade, className }) => (
  <td className={classNames("whitespace-nowrap px-1.5 py-3", className)}>
    {trade.usdValueAtIngest ? formatFiatPrice(trade.usdValueAtIngest) : "-"}
  </td>
);

/** Amount in the asset's own decimals. An unlisted denom has unknown
 *  decimals, so no amount is shown rather than a misleading one. */
const TradeAmount: FunctionComponent<{
  coin: MappedTrade["tokenIn"];
  coinMinimalDenom: string;
}> = ({ coin, coinMinimalDenom }) => {
  const { t } = useTranslation();
  if (!coin) {
    return (
      <span className="text-osmoverse-300" title={coinMinimalDenom}>
        {t("tradesStream.unlistedAsset")}
      </span>
    );
  }
  return <span>{formatPretty(coin, { maxDecimals: 4 })}</span>;
};

const CopyAddressButton: FunctionComponent<{ address: string }> = ({
  address,
}) => {
  const { t } = useTranslation();
  const [hasCopied, setHasCopied] = useState(false);
  const [, copyToClipboard] = useCopyToClipboard();
  const [, , reset] = useTimeoutFn(() => setHasCopied(false), 2000);

  return (
    <button
      type="button"
      aria-label={t("tradesStream.copyAddress")}
      className="flex h-4 w-4 items-center text-osmoverse-300"
      onClick={(e) => {
        e.stopPropagation();
        copyToClipboard(address);
        setHasCopied(true);
        reset();
      }}
    >
      {hasCopied ? (
        <Icon id="check-mark" className="h-4 w-4 text-bullish-400" />
      ) : (
        <CopyIcon isAnimated classes={{ container: "h-4 w-4" }} />
      )}
    </button>
  );
};
