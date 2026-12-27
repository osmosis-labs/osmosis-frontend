import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import { useTranslation } from "~/hooks";
import type { Lend } from "~/hooks/lend/use-lend";
import { useLendDemoStore } from "~/stores/lend-demo-store";
import {
  applyBackstopAction,
  BACKSTOP_LOCK_SECONDS,
  BackstopAction,
  EMPTY_POSITION,
  getBackstopRate,
  getBackstopShareValue,
  getBackstopValue,
  LendPool,
  settleQueuedWithdrawal,
} from "~/utils/lend/engine";

import { useLendErrorText } from "./action-card";
import {
  AmountField,
  formatPercent,
  formatToken,
  formatUsd,
  LendTabs,
  PreviewRow,
} from "./shared";

const DAY_SECONDS = 86_400;
const LOCK_DAYS = String(BACKSTOP_LOCK_SECONDS / DAY_SECONDS);

/** The pool's first-loss fund: what it holds, what it earns, and moving money in or out. */
export const BackstopCard = ({
  pool,
  lend,
}: {
  pool: LendPool;
  lend: Lend;
}) => {
  const { t } = useTranslation();
  const errorText = useLendErrorText();
  const amountId = useId();
  const setLend = useLendDemoStore((s) => s.setLend);

  const [action, setAction] = useState<BackstopAction>("deposit");
  const [input, setInput] = useState("");
  const [isMax, setIsMax] = useState(false);

  const { state, prices, now } = lend;
  const poolState = state.pools[pool.id];
  const position = state.positions[pool.id] ?? EMPTY_POSITION;
  const size = getBackstopValue(poolState, prices);
  const own = getBackstopShareValue(poolState, position.backstopShares, prices);

  const max = action === "deposit" ? (state.wallet.USDC ?? 0) : own;
  const amount = isMax ? max : Number(input || 0);
  const result = applyBackstopAction(pool, state, action, amount, prices);
  const error = amount > 0 && !result.ok ? result.error : undefined;

  const clear = () => {
    setInput("");
    setIsMax(false);
  };

  return (
    <section className="flex flex-col gap-5 rounded-3xl bg-osmoverse-850 p-6 md:p-5">
      <div className="flex flex-col gap-2">
        <h2 className="text-h6 font-h6">{t("lend.backstop.title")}</h2>
        <p className="body2 max-w-[65ch] text-osmoverse-200">
          {t("lend.backstop.description", { days: LOCK_DAYS })}
        </p>
      </div>

      <div className="grid grid-cols-2 items-start gap-8 1.5md:grid-cols-1 1.5md:gap-5">
        <div className="flex flex-col gap-4">
          <dl className="flex flex-col gap-2">
            <PreviewRow
              label={t("lend.backstop.size")}
              before={formatUsd(size)}
            />
            <PreviewRow
              label={t("lend.backstop.minimum")}
              before={formatUsd(pool.minBackstop)}
            />
            <PreviewRow
              label={t("lend.backstop.rate")}
              before={formatPercent(getBackstopRate(pool, poolState, prices))}
            />
            <PreviewRow
              label={t("lend.backstop.yours")}
              before={formatUsd(own)}
            />
          </dl>

          {position.backstopQueue.length > 0 && (
            <div className="flex flex-col gap-2">
              <h3 className="subtitle1">{t("lend.backstop.waiting")}</h3>
              <ul className="flex flex-col gap-2">
                {position.backstopQueue.map((entry, index) => {
                  const daysLeft = Math.ceil(
                    (entry.unlocksAt - now) / DAY_SECONDS
                  );
                  const isReady = daysLeft <= 0;
                  return (
                    <li
                      key={`${entry.unlocksAt}-${index}`}
                      className="body2 flex items-center justify-between gap-3"
                    >
                      <span className="tabular-nums">
                        {formatUsd(
                          getBackstopShareValue(poolState, entry.shares, prices)
                        )}{" "}
                        <span className="text-osmoverse-300">
                          {isReady
                            ? t("lend.backstop.ready")
                            : t("lend.backstop.daysLeft", {
                                days: String(daysLeft),
                              })}
                        </span>
                      </span>
                      <Button
                        variant="secondary-outline"
                        size="xsm"
                        onClick={() =>
                          setLend(
                            settleQueuedWithdrawal(pool, state, index, prices)
                          )
                        }
                      >
                        {isReady
                          ? t("lend.backstop.collect")
                          : t("lend.backstop.cancel")}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!result.ok) return;
            setLend(result.state);
            clear();
          }}
        >
          <LendTabs
            label={t("lend.backstop.title")}
            tabs={[
              { id: "deposit", label: t("lend.backstop.deposit") },
              { id: "queue", label: t("lend.backstop.withdraw") },
            ]}
            selected={action}
            onSelect={(next) => {
              setAction(next);
              clear();
            }}
          />
          <AmountField
            id={amountId}
            label={t("lend.form.amount")}
            symbol="USDC"
            value={isMax ? String(Math.floor(max * 1e6) / 1e6) : input}
            onChange={(value) => {
              setInput(value);
              setIsMax(false);
            }}
            onMax={() => setIsMax(true)}
            limitText={t("lend.form.upTo", {
              amount: formatToken(max, "USDC"),
            })}
            valueText={formatUsd(amount)}
            hasError={Boolean(error)}
          />
          {error && (
            <p className="body2 text-rust-300" role="alert">
              {errorText(error, "USDC")}
            </p>
          )}
          <Button type="submit" variant="outline" disabled={!result.ok}>
            {action === "deposit"
              ? t("lend.backstop.depositButton")
              : t("lend.backstop.withdrawButton", { days: LOCK_DAYS })}
          </Button>
        </form>
      </div>
    </section>
  );
};
