import classNames from "classnames";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { useTranslation } from "~/hooks";
import type { Lend } from "~/hooks/lend/use-lend";
import { useLendDemoStore } from "~/stores/lend-demo-store";
import {
  applyMarketAction,
  EMPTY_POSITION,
  getAsset,
  getBorrowRate,
  getMaxAmount,
  getOwedBy,
  getSuppliedBy,
  getSupplyRate,
  LendError,
  LendPool,
  MarketAction,
  summarizePosition,
} from "~/utils/lend/engine";

import { PositionRisk } from "./position-risk";
import {
  AmountField,
  formatPercent,
  formatToken,
  formatUsd,
  LendAssetIcon,
  LendTabs,
  PreviewRow,
} from "./shared";

export function useLendErrorText() {
  const { t } = useTranslation();
  return (error: LendError, symbol: string) => {
    switch (error) {
      case "enterAmount":
        return t("lend.errors.enterAmount");
      case "walletBalance":
        return t("lend.errors.walletBalance", { symbol });
      case "supplyCap":
        return t("lend.errors.supplyCap", { symbol });
      case "positionBalance":
        return t("lend.errors.positionBalance", { symbol });
      case "liquidity":
        return t("lend.errors.liquidity", { symbol });
      case "noCollateral":
        return t("lend.errors.noCollateral");
      case "health":
        return t("lend.errors.health");
    }
  };
}

/** Supply, borrow, repay and withdraw, with the effect shown before confirming. */
export const ActionCard = ({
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
  const errorText = useLendErrorText();
  const amountId = useId();
  const setLend = useLendDemoStore((s) => s.setLend);

  const [action, setAction] = useState<MarketAction>("supply");
  const [input, setInput] = useState("");
  /** Max follows the balance as interest accrues, so a full repay leaves no dust. */
  const [isMax, setIsMax] = useState(false);
  const [doneText, setDoneText] = useState<string>();

  const { state, prices } = lend;
  const asset = getAsset(pool, symbol);
  const poolState = state.pools[pool.id];
  const reserve = poolState.reserves[symbol];
  const position = state.positions[pool.id] ?? EMPTY_POSITION;

  const max = getMaxAmount(pool, state, action, symbol, prices);
  const amount = isMax ? max : Number(input || 0);
  const shownInput = isMax
    ? String(Math.floor(max * 1e8) / 1e8).replace(/^.*e-.*$/, "0")
    : input;

  const result = applyMarketAction(pool, state, action, symbol, amount, prices);
  const hasInput = amount > 0;
  const error = hasInput && !result.ok ? result.error : undefined;

  const before = summarizePosition(pool, poolState, position, prices);
  const after = result.ok
    ? summarizePosition(
        pool,
        result.state.pools[pool.id],
        result.state.positions[pool.id],
        prices
      )
    : before;
  const reserveAfter = result.ok
    ? result.state.pools[pool.id].reserves[symbol]
    : reserve;

  const labels: Record<MarketAction, string> = {
    supply: t("lend.actions.supply"),
    borrow: t("lend.actions.borrow"),
    repay: t("lend.actions.repay"),
    withdraw: t("lend.actions.withdraw"),
  };
  const doneLabels: Record<MarketAction, string> = {
    supply: t("lend.done.supply", { amount: formatToken(amount, symbol) }),
    borrow: t("lend.done.borrow", { amount: formatToken(amount, symbol) }),
    repay: t("lend.done.repay", { amount: formatToken(amount, symbol) }),
    withdraw: t("lend.done.withdraw", { amount: formatToken(amount, symbol) }),
  };

  const clear = () => {
    setInput("");
    setIsMax(false);
  };

  const isDebtAction = action === "borrow" || action === "repay";
  const rate = isDebtAction ? getBorrowRate : getSupplyRate;

  return (
    <section
      aria-label={t("lend.form.title")}
      className="flex flex-col gap-4 rounded-3xl bg-osmoverse-850 p-5"
    >
      <LendTabs
        label={t("lend.form.title")}
        tabs={(["supply", "borrow", "repay", "withdraw"] as const).map(
          (id) => ({ id, label: labels[id] })
        )}
        selected={action}
        onSelect={(next) => {
          setAction(next);
          setDoneText(undefined);
          clear();
        }}
      />

      <div
        role="group"
        aria-label={t("lend.form.asset")}
        className="flex flex-wrap gap-2"
      >
        {pool.assets.map((option) => (
          <button
            key={option.symbol}
            type="button"
            aria-pressed={option.symbol === symbol}
            onClick={() => {
              onSelectSymbol(option.symbol);
              setDoneText(undefined);
              clear();
            }}
            className={classNames(
              "body2 flex h-10 items-center gap-2 rounded-full border pl-2 pr-4 transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-wosmongton-300",
              option.symbol === symbol
                ? "border-wosmongton-300 bg-osmoverse-800"
                : "border-osmoverse-700 text-osmoverse-200 hover:bg-osmoverse-800"
            )}
          >
            <LendAssetIcon asset={option} size={24} />
            {option.symbol}
          </button>
        ))}
      </div>

      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!result.ok) return;
          setLend(result.state);
          setDoneText(doneLabels[action]);
          clear();
        }}
      >
        <AmountField
          id={amountId}
          label={t("lend.form.amount")}
          symbol={symbol}
          value={shownInput}
          onChange={(value) => {
            setInput(value);
            setIsMax(false);
            setDoneText(undefined);
          }}
          onMax={() => {
            setIsMax(true);
            setDoneText(undefined);
          }}
          limitText={t("lend.form.upTo", { amount: formatToken(max, symbol) })}
          valueText={formatUsd(amount * prices[symbol])}
          hasError={Boolean(error)}
        />

        {error && (
          <p className="body2 text-rust-300" role="alert">
            {errorText(error, symbol)}
          </p>
        )}

        <dl className="flex flex-col gap-2">
          <PreviewRow
            label={
              isDebtAction ? t("lend.form.borrowRate") : t("lend.form.earnRate")
            }
            before={formatPercent(rate(asset, reserve))}
            after={formatPercent(rate(asset, reserveAfter))}
          />
          <PreviewRow
            label={
              isDebtAction ? t("lend.form.youOwe") : t("lend.form.youHave")
            }
            before={formatToken(
              isDebtAction
                ? getOwedBy(position, poolState, symbol)
                : getSuppliedBy(position, poolState, symbol),
              symbol
            )}
            after={
              result.ok
                ? formatToken(
                    isDebtAction
                      ? getOwedBy(
                          result.state.positions[pool.id],
                          result.state.pools[pool.id],
                          symbol
                        )
                      : getSuppliedBy(
                          result.state.positions[pool.id],
                          result.state.pools[pool.id],
                          symbol
                        ),
                    symbol
                  )
                : undefined
            }
          />
          <PreviewRow
            label={t("lend.form.borrowLimit")}
            before={formatUsd(before.borrowLimit)}
            after={formatUsd(after.borrowLimit)}
          />
        </dl>

        <PositionRisk summary={after} />

        <Button type="submit" disabled={!result.ok}>
          {hasInput
            ? `${labels[action]} ${symbol}`
            : t("lend.errors.enterAmount")}
        </Button>
        <p className="body2 min-h-5 text-bullish-400" role="status">
          {doneText}
        </p>
      </form>
    </section>
  );
};
