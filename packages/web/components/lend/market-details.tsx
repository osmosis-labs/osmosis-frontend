import classNames from "classnames";

import { useTranslation } from "~/hooks";
import type { Lend } from "~/hooks/lend/use-lend";
import {
  getAsset,
  getBackstopValue,
  getBorrowRate,
  getBorrowRateAt,
  getSupplied,
  getUtilization,
  INTEREST_SPLIT,
  LendPool,
} from "~/utils/lend/engine";

import { formatPercent, formatToken, formatUsd, PreviewRow } from "./shared";

/** The curve stops where the rate turns almost vertical, to keep the rest readable. */
const CURVE_END = 0.95;
const WIDTH = 480;
const HEIGHT = 160;

/** How the selected asset's rates change with the share of it lent out. */
export const RateCurve = ({
  pool,
  lend,
  symbol,
}: {
  pool: LendPool;
  lend: Lend;
  symbol: string;
}) => {
  const { t } = useTranslation();
  const asset = getAsset(pool, symbol);
  const reserve = lend.state.pools[pool.id].reserves[symbol];
  const { rateMultiplier } = reserve;
  const used = getUtilization(reserve);

  const borrowAt = (u: number) => getBorrowRateAt(asset, u, rateMultiplier);
  const supplyAt = (u: number) => borrowAt(u) * u * INTEREST_SPLIT.lenders;

  const top = borrowAt(CURVE_END) * 1.08;
  const x = (u: number) => (Math.min(u, CURVE_END) / CURVE_END) * WIDTH;
  const y = (rate: number) => HEIGHT - (rate / top) * HEIGHT;
  const line = (rateAt: (u: number) => number) =>
    Array.from({ length: 96 }, (_, i) => {
      const u = i / 100;
      return `${i ? "L" : "M"}${x(u).toFixed(1)} ${y(rateAt(u)).toFixed(1)}`;
    }).join("");

  return (
    <section className="flex flex-col gap-4 rounded-3xl bg-osmoverse-850 p-6 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h2 className="text-h6 font-h6">{t("lend.curve.title", { symbol })}</h2>
        <ul className="body2 flex gap-4 text-osmoverse-200">
          <li className="flex items-center gap-2">
            <span className="h-0.5 w-4 bg-wosmongton-300" aria-hidden />
            {t("lend.curve.borrow")}
          </li>
          <li className="flex items-center gap-2">
            <span className="h-0.5 w-4 bg-bullish-400" aria-hidden />
            {t("lend.curve.supply")}
          </li>
        </ul>
      </div>

      <figure className="m-0">
        <svg
          viewBox={`0 -6 ${WIDTH} ${HEIGHT + 12}`}
          className="h-auto w-full overflow-visible"
          role="img"
          aria-label={t("lend.curve.summary", {
            symbol,
            used: formatPercent(used, 0),
            rate: formatPercent(getBorrowRate(asset, reserve)),
          })}
        >
          <line
            x1={0}
            x2={WIDTH}
            y1={HEIGHT}
            y2={HEIGHT}
            className="stroke-osmoverse-700"
          />
          <line
            x1={x(asset.targetUtilization)}
            x2={x(asset.targetUtilization)}
            y1={0}
            y2={HEIGHT}
            className="stroke-osmoverse-600"
            strokeDasharray="3 5"
          />
          <path
            d={line(borrowAt)}
            className="fill-transparent stroke-wosmongton-300"
            strokeWidth={2}
          />
          <path
            d={line(supplyAt)}
            className="fill-transparent stroke-bullish-400"
            strokeWidth={2}
          />
          <line
            x1={x(used)}
            x2={x(used)}
            y1={0}
            y2={HEIGHT}
            className="stroke-white-mid"
          />
          <circle
            cx={x(used)}
            cy={y(borrowAt(used))}
            r={4}
            className="fill-wosmongton-300"
          />
          <circle
            cx={x(used)}
            cy={y(supplyAt(used))}
            r={4}
            className="fill-bullish-400"
          />
        </svg>
        <figcaption className="caption flex justify-between pt-2 tabular-nums text-osmoverse-300">
          <span>0%</span>
          <span>{t("lend.curve.axis", { symbol })}</span>
          <span>{formatPercent(CURVE_END, 0)}</span>
        </figcaption>
      </figure>

      <dl className="grid grid-cols-2 gap-x-8 gap-y-2 md:grid-cols-1">
        <PreviewRow
          label={t("lend.curve.lentOut")}
          before={formatPercent(used, 0)}
        />
        <PreviewRow
          label={t("lend.curve.target")}
          before={formatPercent(asset.targetUtilization, 0)}
        />
        <PreviewRow
          label={t("lend.curve.collateral")}
          before={formatPercent(asset.collateralFactor, 0)}
        />
        <PreviewRow
          label={t("lend.curve.cap")}
          before={formatToken(asset.supplyCap, symbol)}
        />
        <PreviewRow
          label={t("lend.curve.supplied")}
          before={formatToken(getSupplied(reserve), symbol)}
        />
        <PreviewRow
          label={t("lend.curve.available")}
          before={formatToken(reserve.cash, symbol)}
        />
      </dl>
    </section>
  );
};

/** Who gets the interest borrowers pay, and how much each share has collected. */
export const InterestSplit = ({
  pool,
  lend,
}: {
  pool: LendPool;
  lend: Lend;
}) => {
  const { t } = useTranslation();
  const { state, prices } = lend;
  const poolState = state.pools[pool.id];
  const isBackstopLow = getBackstopValue(poolState, prices) < pool.minBackstop;

  const collected = (share: "backstop" | "creator" | "osmosis") =>
    Object.entries(poolState.reserves).reduce(
      (sum, [symbol, r]) => sum + r.credits[share] * prices[symbol],
      0
    );

  const shares = [
    {
      label: t("lend.split.lenders"),
      share: INTEREST_SPLIT.lenders,
      className: "bg-bullish-400",
      detail: t("lend.split.lendersDetail"),
    },
    {
      label: t("lend.split.backstop"),
      share: INTEREST_SPLIT.backstop,
      className: "bg-wosmongton-300",
      detail: formatUsd(collected("backstop")),
    },
    {
      label: t("lend.split.creator"),
      share: INTEREST_SPLIT.creator,
      className: "bg-ammelia-400",
      detail: formatUsd(collected("creator")),
    },
    {
      label: t("lend.split.osmosis"),
      share: INTEREST_SPLIT.osmosis,
      className: "bg-ion-400",
      detail: formatUsd(collected("osmosis")),
    },
  ];

  return (
    <section className="flex flex-col gap-4 rounded-3xl bg-osmoverse-850 p-6 md:p-5">
      <h2 className="text-h6 font-h6">{t("lend.split.title")}</h2>
      <div
        className="flex h-3 gap-0.5 overflow-hidden rounded-full"
        aria-hidden
      >
        {shares.map(({ label, share, className }) => (
          <div
            key={label}
            className={className}
            style={{ width: `${share * 100}%` }}
          />
        ))}
      </div>
      <ul className="flex flex-col gap-2">
        {shares.map(({ label, share, className, detail }) => (
          <li key={label} className="body2 flex items-center gap-3">
            <span
              className={classNames("h-2.5 w-2.5 rounded-full", className)}
              aria-hidden
            />
            <span className="w-12 tabular-nums">{formatPercent(share, 0)}</span>
            <span className="flex-1 text-osmoverse-200">{label}</span>
            <span className="tabular-nums text-osmoverse-300">{detail}</span>
          </li>
        ))}
      </ul>
      {isBackstopLow && (
        <p className="body2 max-w-[65ch] text-rust-300">
          {t("lend.split.redirected", {
            minimum: formatUsd(pool.minBackstop),
          })}
        </p>
      )}
    </section>
  );
};
