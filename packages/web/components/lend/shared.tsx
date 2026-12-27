import { getAssetFromAssetList } from "@osmosis-labs/utils";
import classNames from "classnames";
import { ReactNode } from "react";

import { EntityImage } from "~/components/ui/entity-image";
import { ClientAssetLists } from "~/config/generated/client-asset-lists";
import { useTranslation } from "~/hooks";
import type { LendAsset } from "~/utils/lend/engine";
import { getLogoURIs } from "~/utils/logo-uri";

const compactUsd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});
const fullUsd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const tokenAmount = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 6,
});

const shortToken = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 4,
});
const compactToken = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export const formatUsd = (value: number) =>
  Math.abs(value) >= 10_000 ? compactUsd.format(value) : fullUsd.format(value);

export const formatToken = (value: number, symbol: string) =>
  `${tokenAmount.format(value < 1e-7 ? 0 : value)} ${symbol}`;

/** Shortens large amounts, for columns where the exact figure does not matter. */
export const formatTokenShort = (value: number, symbol: string) =>
  value >= 10_000
    ? `${compactToken.format(value)} ${symbol}`
    : `${shortToken.format(value)} ${symbol}`;

export const formatPercent = (value: number, digits = 2) =>
  `${(value * 100).toFixed(digits)}%`;

export const LendAssetIcon = ({
  asset,
  size = 32,
}: {
  asset: LendAsset;
  size?: number;
}) => {
  const listed = getAssetFromAssetList({
    assetLists: ClientAssetLists,
    coinMinimalDenom: asset.coinMinimalDenom,
  });
  return (
    <EntityImage
      logoURIs={getLogoURIs(listed?.currency.coinImageUrl)}
      name={asset.symbol}
      symbol={asset.symbol}
      width={size}
      height={size}
      className="shrink-0"
    />
  );
};

/** Localized name of a pool. Keys are spelled out so the localization test finds them. */
export function useLendPoolText() {
  const { t } = useTranslation();
  return (poolId: string) => {
    switch (poolId) {
      case "bitcoin":
        return {
          name: t("lend.pools.bitcoin.name"),
          description: t("lend.pools.bitcoin.description"),
        };
      case "cosmos":
        return {
          name: t("lend.pools.cosmos.name"),
          description: t("lend.pools.cosmos.description"),
        };
      default:
        return {
          name: t("lend.pools.stablecoins.name"),
          description: t("lend.pools.stablecoins.description"),
        };
    }
  };
}

export function LendTabs<T extends string>({
  label,
  tabs,
  selected,
  onSelect,
}: {
  label: string;
  tabs: { id: T; label: string }[];
  selected: T;
  onSelect: (id: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex rounded-xl bg-osmoverse-900 p-1"
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          aria-pressed={tab.id === selected}
          onClick={() => onSelect(tab.id)}
          className={classNames(
            "body2 h-9 flex-1 rounded-lg px-2 transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-wosmongton-300",
            tab.id === selected
              ? "bg-osmoverse-700 text-white-full"
              : "text-osmoverse-300 hover:text-white-full"
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

export const AmountField = ({
  id,
  label,
  symbol,
  value,
  onChange,
  onMax,
  limitText,
  valueText,
  hasError,
}: {
  id: string;
  label: string;
  symbol: string;
  value: string;
  onChange: (value: string) => void;
  onMax: () => void;
  limitText: string;
  valueText: string;
  hasError: boolean;
}) => {
  const { t } = useTranslation();
  return (
    <div
      className={classNames(
        "rounded-xl border bg-osmoverse-900 px-4 py-3 transition-colors duration-150",
        hasError
          ? "border-rust-500"
          : "border-transparent focus-within:border-wosmongton-300"
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="caption text-osmoverse-300">
          {label}
        </label>
        <div className="caption flex items-center gap-2 text-osmoverse-300">
          <span className="tabular-nums">{limitText}</span>
          <button
            type="button"
            onClick={onMax}
            className="rounded-md bg-osmoverse-700 px-2 py-1 text-wosmongton-200 transition-colors duration-150 hover:bg-osmoverse-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-wosmongton-300"
          >
            {t("lend.form.max")}
          </button>
        </div>
      </div>
      <div className="flex items-baseline justify-between gap-3 pt-2">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={value}
          aria-invalid={hasError}
          onChange={(e) => {
            const next = e.target.value.replace(",", ".");
            if (/^\d{0,12}(\.\d{0,8})?$/.test(next)) onChange(next);
          }}
          className="w-full min-w-0 bg-transparent text-h5 font-h5 tabular-nums text-white-full caret-wosmongton-300 outline-none placeholder:text-osmoverse-400"
        />
        <span className="subtitle1 shrink-0">{symbol}</span>
      </div>
      <p className="caption pt-1 tabular-nums text-osmoverse-300">
        {valueText}
      </p>
    </div>
  );
};

/** One line of a preview: a label, the current value and the value afterwards. */
export const PreviewRow = ({
  label,
  before,
  after,
}: {
  label: string;
  before: ReactNode;
  after?: ReactNode;
}) => {
  const { t } = useTranslation();
  return (
    <div className="body2 flex items-center justify-between gap-3">
      <dt className="text-osmoverse-300">{label}</dt>
      <dd className="whitespace-nowrap text-right tabular-nums">
        {after !== undefined && after !== before ? (
          <>
            <span className="text-osmoverse-300">{before}</span>
            <span className="px-1.5 text-osmoverse-300" aria-hidden>
              →
            </span>
            <span className="sr-only">{t("lend.form.becomes")}</span>
            <span>{after}</span>
          </>
        ) : (
          before
        )}
      </dd>
    </div>
  );
};
