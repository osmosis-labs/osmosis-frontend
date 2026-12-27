import classNames from "classnames";

import { useTranslation } from "~/hooks";
import type { PositionSummary } from "~/utils/lend/engine";

import { formatPercent } from "./shared";

type RiskLevel = "none" | "safe" | "close" | "liquidation";

export function getRiskLevel({ health }: PositionSummary): RiskLevel {
  if (health === undefined) return "none";
  if (health < 1) return "liquidation";
  return health < 1.15 ? "close" : "safe";
}

export function useRiskText() {
  const { t } = useTranslation();
  return (summary: PositionSummary) => {
    if (summary.health === undefined) return t("lend.risk.noDebt");
    if (summary.health < 1) return t("lend.risk.liquidation");
    if (summary.priceBuffer === undefined) return t("lend.risk.stable");
    return t("lend.risk.buffer", {
      percent: formatPercent(summary.priceBuffer, 0),
    });
  };
}

/** How much of the borrow limit is used, and what it would take to be liquidated. */
export const PositionRisk = ({ summary }: { summary: PositionSummary }) => {
  const { t } = useTranslation();
  const riskText = useRiskText();
  const level = getRiskLevel(summary);

  return (
    <div className="flex flex-col gap-2">
      <div className="body2 flex items-center justify-between">
        <span className="text-osmoverse-300">{t("lend.risk.limitUsed")}</span>
        <span className="tabular-nums">
          {formatPercent(summary.limitUsed, 0)}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-osmoverse-700">
        <div
          className={classNames(
            "h-full rounded-full transition-[width] duration-200 ease-out",
            level === "liquidation"
              ? "bg-rust-500"
              : level === "close"
                ? "bg-rust-300"
                : "bg-bullish-400"
          )}
          style={{ width: `${Math.min(summary.limitUsed, 1) * 100}%` }}
        />
      </div>
      <p
        className={classNames(
          "body2",
          level === "liquidation" || level === "close"
            ? "text-rust-300"
            : "text-osmoverse-200"
        )}
      >
        {riskText(summary)}
      </p>
    </div>
  );
};
