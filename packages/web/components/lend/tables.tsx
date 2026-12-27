import classNames from "classnames";
import Link from "next/link";
import { useRouter } from "next/router";

import { useTranslation } from "~/hooks";
import type { Lend } from "~/hooks/lend/use-lend";
import {
  EMPTY_POSITION,
  getBorrowed,
  getBorrowRate,
  getSupplied,
  getSupplyRate,
  LendPool,
  summarizePosition,
} from "~/utils/lend/engine";
import { LEND_POOLS } from "~/utils/lend/markets";

import { getRiskLevel, useRiskText } from "./position-risk";
import {
  formatPercent,
  formatTokenShort,
  formatUsd,
  LendAssetIcon,
  useLendPoolText,
} from "./shared";

const PoolIcons = ({ pool }: { pool: LendPool }) => (
  <span className="flex shrink-0 -space-x-2.5">
    {pool.assets.map((asset) => (
      <LendAssetIcon key={asset.symbol} asset={asset} size={36} />
    ))}
  </span>
);

const rowClasses =
  "cursor-pointer transition-colors duration-150 hover:bg-osmoverse-850";
const linkClasses =
  "rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-wosmongton-300";

export const LendPoolsTable = ({ lend }: { lend: Lend }) => {
  const { t } = useTranslation();
  const router = useRouter();
  const poolText = useLendPoolText();
  const { state, prices } = lend;

  return (
    <table>
      <thead>
        <tr>
          <th className="w-[38%] md:w-[52%]">{t("lend.table.pool")}</th>
          <th className="!text-right md:!px-1">{t("lend.table.supplied")}</th>
          <th className="!text-right md:hidden">{t("lend.table.borrowed")}</th>
          <th className="!text-right md:!px-1">{t("lend.table.earnUpTo")}</th>
          <th className="!text-right md:hidden">
            {t("lend.table.borrowFrom")}
          </th>
        </tr>
      </thead>
      <tbody>
        {LEND_POOLS.map((pool) => {
          const { reserves } = state.pools[pool.id];
          const total = (read: typeof getSupplied) =>
            pool.assets.reduce(
              (sum, { symbol }) =>
                sum + read(reserves[symbol]) * prices[symbol],
              0
            );
          const { name, description } = poolText(pool.id);
          const href = `/lend/${pool.id}`;

          return (
            <tr
              key={pool.id}
              className={rowClasses}
              onClick={() => router.push(href)}
            >
              <td>
                <Link
                  href={href}
                  onClick={(e) => e.stopPropagation()}
                  className={classNames("flex items-center gap-4", linkClasses)}
                >
                  <PoolIcons pool={pool} />
                  <span className="flex min-w-0 flex-col">
                    <span className="subtitle1">{name}</span>
                    <span className="body2 text-osmoverse-300 md:hidden">
                      {description}
                    </span>
                  </span>
                </Link>
              </td>
              <td className="tabular-nums">{formatUsd(total(getSupplied))}</td>
              <td className="tabular-nums md:hidden">
                {formatUsd(total(getBorrowed))}
              </td>
              <td className="tabular-nums text-bullish-400">
                {formatPercent(
                  Math.max(
                    ...pool.assets.map((a) =>
                      getSupplyRate(a, reserves[a.symbol])
                    )
                  )
                )}
              </td>
              <td className="tabular-nums md:hidden">
                {formatPercent(
                  Math.min(
                    ...pool.assets.map((a) =>
                      getBorrowRate(a, reserves[a.symbol])
                    )
                  )
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

/** The user's pools, or nothing when they have none. */
export const LendPositionsTable = ({ lend }: { lend: Lend }) => {
  const { t } = useTranslation();
  const router = useRouter();
  const poolText = useLendPoolText();
  const riskText = useRiskText();
  const { state, prices } = lend;

  const rows = LEND_POOLS.map((pool) => ({
    pool,
    summary: summarizePosition(
      pool,
      state.pools[pool.id],
      state.positions[pool.id] ?? EMPTY_POSITION,
      prices
    ),
  })).filter(
    ({ summary }) => summary.supplied > 0.005 || summary.borrowed > 0.005
  );

  if (rows.length === 0) return null;

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-h5 font-h5">{t("lend.positions.title")}</h2>
      <table>
        <thead>
          <tr>
            <th className="w-[24%] md:w-[46%]">{t("lend.table.pool")}</th>
            <th className="!text-right md:!px-1">
              {t("lend.positions.supplied")}
            </th>
            <th className="!text-right md:!px-1">
              {t("lend.positions.borrowed")}
            </th>
            <th className="!text-right md:hidden">
              {t("lend.positions.netRate")}
            </th>
            <th className="w-[32%] !text-right md:hidden">
              {t("lend.positions.risk")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ pool, summary }) => {
            const href = `/lend/${pool.id}`;
            const level = getRiskLevel(summary);
            const isAtRisk = level === "close" || level === "liquidation";
            return (
              <tr
                key={pool.id}
                className={rowClasses}
                onClick={() => router.push(href)}
              >
                <td>
                  <Link
                    href={href}
                    onClick={(e) => e.stopPropagation()}
                    className={classNames("subtitle1", linkClasses)}
                  >
                    {poolText(pool.id).name}
                  </Link>
                  <span
                    className={classNames(
                      "body2 hidden md:block",
                      isAtRisk ? "text-rust-300" : "text-osmoverse-300"
                    )}
                  >
                    {riskText(summary)}
                  </span>
                </td>
                <td className="tabular-nums">{formatUsd(summary.supplied)}</td>
                <td className="tabular-nums">{formatUsd(summary.borrowed)}</td>
                <td className="tabular-nums md:hidden">
                  {formatPercent(summary.netRate)}
                </td>
                <td
                  className={classNames(
                    "body2 md:hidden",
                    isAtRisk ? "text-rust-300" : "text-osmoverse-200"
                  )}
                >
                  {riskText(summary)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
};

/** Every asset in a pool. Choosing one points the form and the rate curve at it. */
export const LendMarketsTable = ({
  pool,
  lend,
  symbol,
  onSelectSymbol,
}: {
  pool: LendPool;
  lend: Lend;
  symbol: string;
  onSelectSymbol: (symbol: string) => void;
}) => {
  const { t } = useTranslation();
  const { state, prices } = lend;
  const { reserves } = state.pools[pool.id];

  return (
    <table>
      <thead>
        <tr>
          <th className="w-[26%] md:w-[34%]">{t("lend.table.asset")}</th>
          <th className="!text-right md:!px-1">{t("lend.table.supplied")}</th>
          <th className="!text-right md:hidden">{t("lend.table.borrowed")}</th>
          <th className="!text-right md:!px-1">{t("lend.table.earn")}</th>
          <th className="!text-right md:!px-1">{t("lend.table.borrow")}</th>
        </tr>
      </thead>
      <tbody>
        {pool.assets.map((asset) => {
          const r = reserves[asset.symbol];
          const price = prices[asset.symbol];
          const isSelected = asset.symbol === symbol;
          return (
            <tr
              key={asset.symbol}
              className={classNames(
                rowClasses,
                isSelected && "bg-osmoverse-850"
              )}
              onClick={() => onSelectSymbol(asset.symbol)}
            >
              <td>
                <button
                  type="button"
                  aria-pressed={isSelected}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectSymbol(asset.symbol);
                  }}
                  className={classNames(
                    "flex items-center gap-3 text-left",
                    linkClasses
                  )}
                >
                  <LendAssetIcon asset={asset} size={36} />
                  <span className="flex flex-col">
                    <span className="subtitle1">{asset.symbol}</span>
                    <span className="body2 tabular-nums text-osmoverse-300">
                      {price < 1
                        ? `$${price.toPrecision(3)}`
                        : formatUsd(price)}
                    </span>
                  </span>
                </button>
              </td>
              <td className="tabular-nums">
                {formatUsd(getSupplied(r) * price)}
                <span className="body2 block whitespace-nowrap text-osmoverse-300 md:hidden">
                  {formatTokenShort(getSupplied(r), asset.symbol)}
                </span>
              </td>
              <td className="tabular-nums md:hidden">
                {formatUsd(getBorrowed(r) * price)}
                <span className="body2 block whitespace-nowrap text-osmoverse-300">
                  {formatTokenShort(getBorrowed(r), asset.symbol)}
                </span>
              </td>
              <td className="tabular-nums text-bullish-400">
                {formatPercent(getSupplyRate(asset, r))}
              </td>
              <td className="tabular-nums">
                {formatPercent(getBorrowRate(asset, r))}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};
