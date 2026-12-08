import type { MappedTrade } from "@osmosis-labs/server";
import { shorten } from "@osmosis-labs/utils";
import classNames from "classnames";
import dayjs from "dayjs";
import Link from "next/link";
import { FunctionComponent, useState } from "react";
import { useCopyToClipboard, useTimeoutFn } from "react-use";

import { CopyIcon, Icon } from "~/components/assets";
import { Intersection } from "~/components/intersection";
import { Spinner } from "~/components/loaders";
import { Tooltip } from "~/components/tooltip";
import type { TradesScope } from "~/components/trades/types";
import { useTranslation } from "~/hooks";
import { useTradesStream } from "~/hooks/queries/trades/use-trades-stream";
import { formatFiatPrice, formatPretty } from "~/utils/formatter";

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
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useTradesStream({ tradesScope, wallet, refetchInterval });

  if (isUnavailable) return null;

  const showPoolColumn = tradesScope.scope === "asset";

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

      {isLoading ? (
        <div className="flex justify-center py-6">
          <Spinner className="!h-6 !w-6" />
        </div>
      ) : trades.length === 0 ? (
        <p className="body2 py-6 text-center text-osmoverse-300">
          {wallet ? t("tradesStream.walletEmpty") : t("tradesStream.empty")}
        </p>
      ) : (
        <div className="max-h-[36rem] overflow-auto rounded-2xl border border-osmoverse-700">
          {/* The global table style is fixed-layout with a header row that
              sticks below the page navbar. This table scrolls in its own box,
              so it sizes columns to content and sticks its header at the
              box's top. */}
          <table className="w-full min-w-[44rem] table-auto border-collapse">
            <thead className="sticky top-0 z-10 bg-osmoverse-900">
              <tr className="caption !top-0 !z-10 bg-osmoverse-900 text-left text-osmoverse-300">
                <th className="px-4 py-3 font-normal">
                  {t("tradesStream.columns.time")}
                </th>
                <th className="px-4 py-3 font-normal">
                  {t("tradesStream.columns.type")}
                </th>
                {showPoolColumn && (
                  <th className="px-4 py-3 font-normal">
                    {t("tradesStream.columns.pool")}
                  </th>
                )}
                <th className="px-4 py-3 font-normal">
                  {t("tradesStream.columns.sold")}
                </th>
                <th className="px-4 py-3 font-normal">
                  {t("tradesStream.columns.received")}
                </th>
                <th className="px-4 py-3 font-normal">
                  <Tooltip content={t("tradesStream.valueAtIngest")}>
                    <span className="flex items-center gap-1">
                      {t("tradesStream.columns.value")}
                      <Icon id="info" className="h-3 w-3" />
                    </span>
                  </Tooltip>
                </th>
                <th className="px-4 py-3 font-normal">
                  {t("tradesStream.columns.wallet")}
                </th>
                <th className="px-4 py-3 font-normal">
                  <span className="sr-only">
                    {t("tradesStream.columns.tx")}
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {trades.map((trade) => (
                <TradeRow
                  key={trade.key}
                  trade={trade}
                  showPoolColumn={showPoolColumn}
                  onSelectWallet={onSelectWallet}
                />
              ))}
            </tbody>
          </table>
          {hasNextPage && (
            <Intersection
              className="flex h-10 items-center justify-center"
              onVisible={() => {
                if (!isFetchingNextPage) fetchNextPage();
              }}
            >
              {isFetchingNextPage && <Spinner className="!h-4 !w-4" />}
            </Intersection>
          )}
        </div>
      )}
    </section>
  );
};

const TradeRow: FunctionComponent<{
  trade: MappedTrade;
  showPoolColumn: boolean;
  onSelectWallet: (address: string) => void;
}> = ({ trade, showPoolColumn, onSelectWallet }) => {
  const { t } = useTranslation();
  const time = dayjs.unix(trade.timestamp);

  return (
    <tr className="body2 border-t border-osmoverse-700 text-osmoverse-100">
      <td
        className="whitespace-nowrap px-4 py-3 text-osmoverse-300"
        title={time.format("YYYY-MM-DD HH:mm:ss")}
      >
        {time.fromNow()}
      </td>
      <td className="px-4 py-3">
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
      {showPoolColumn && (
        <td className="whitespace-nowrap px-4 py-3">
          <Link
            href={`/pool/${trade.poolId}`}
            className="text-wosmongton-300 hover:text-wosmongton-200"
          >
            #{trade.poolId}
          </Link>
          {trade.source === "orderbookFill" && (
            <span className="caption ml-2 text-osmoverse-300">
              {t("tradesStream.orderbook")}
            </span>
          )}
        </td>
      )}
      <td className="whitespace-nowrap px-4 py-3">
        <TradeAmount
          coin={trade.tokenIn}
          coinMinimalDenom={trade.coinMinimalDenomIn}
        />
      </td>
      <td className="whitespace-nowrap px-4 py-3">
        <TradeAmount
          coin={trade.tokenOut}
          coinMinimalDenom={trade.coinMinimalDenomOut}
        />
      </td>
      <td className="whitespace-nowrap px-4 py-3">
        {trade.usdValueAtIngest ? formatFiatPrice(trade.usdValueAtIngest) : "-"}
      </td>
      <td className="whitespace-nowrap px-4 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="text-wosmongton-300 hover:text-wosmongton-200"
            title={t("tradesStream.filterByWallet")}
            onClick={(e) => {
              e.stopPropagation();
              onSelectWallet(trade.wallet);
            }}
          >
            {shorten(trade.wallet, { prefixLength: 9, suffixLength: 5 })}
          </button>
          <CopyAddressButton address={trade.wallet} />
        </div>
      </td>
      <td className="px-4 py-3">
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
