import { useId } from "react";

import { Button } from "~/components/ui/button";
import { useTranslation } from "~/hooks";
import { useLendDemoStore } from "~/stores/lend-demo-store";

const PRICE_DROPS = [0, 0.1, 0.25, 0.5];
const SKIP_DAYS = 30;

/** Says plainly that nothing here is real, and holds the controls that move the simulation. */
export const PrototypeBar = ({ hasLivePrices }: { hasLivePrices: boolean }) => {
  const { t } = useTranslation();
  const pricesId = useId();
  const { skippedDays, priceDrop, skipDays, setPriceDrop, reset } =
    useLendDemoStore();

  return (
    <section
      aria-label={t("lend.prototype.title")}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl bg-osmoverse-850 px-5 py-4"
    >
      <p className="body2 max-w-[60ch] flex-1 basis-72 text-osmoverse-200">
        <strong className="font-semibold text-white-full">
          {t("lend.prototype.title")}
        </strong>{" "}
        {t("lend.prototype.description")}{" "}
        {!hasLivePrices && t("lend.prototype.examplePrices")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={pricesId} className="body2 text-osmoverse-300">
          {t("lend.prototype.prices")}
        </label>
        <select
          id={pricesId}
          value={priceDrop}
          onChange={(e) => setPriceDrop(Number(e.target.value))}
          className="body2 h-8 rounded-full border border-osmoverse-700 bg-osmoverse-850 px-3 text-wosmongton-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-wosmongton-300"
        >
          {PRICE_DROPS.map((drop) => (
            <option key={drop} value={drop}>
              {drop === 0
                ? t("lend.prototype.noDrop")
                : t("lend.prototype.drop", { percent: String(drop * 100) })}
            </option>
          ))}
        </select>
        <Button
          variant="secondary-outline"
          size="xsm"
          onClick={() => skipDays(SKIP_DAYS)}
        >
          {t("lend.prototype.skip", { days: String(SKIP_DAYS) })}
        </Button>
        <Button variant="secondary-outline" size="xsm" onClick={reset}>
          {t("lend.prototype.reset")}
        </Button>
        {skippedDays > 0 && (
          <span className="body2 tabular-nums text-osmoverse-300" role="status">
            {t("lend.prototype.ahead", { days: String(skippedDays) })}
          </span>
        )}
      </div>
    </section>
  );
};
