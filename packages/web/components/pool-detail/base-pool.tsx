import type { Pool } from "@osmosis-labs/server";
import type { ConcentratedPoolRawResponse } from "@osmosis-labs/types";
import { IntPretty } from "@osmosis-labs/unit";
import classNames from "classnames";
import Link from "next/link";
import { Fragment, FunctionComponent, useState } from "react";
import { useMeasure } from "react-use";

import { Icon, PoolAssetsIcon } from "~/components/assets";
import { AssetBreakdownChart } from "~/components/chart";
import { TradesSection } from "~/components/trades/trades-section";
import { Button, Button as UIButton } from "~/components/ui/button";
import { useFeatureFlags, useTranslation } from "~/hooks";
import { IncentivizePoolModal } from "~/modals";

export const BasePoolDetails: FunctionComponent<{
  pool: Pool;
}> = ({ pool }) => {
  const { t } = useTranslation();
  const { incentivizePool } = useFeatureFlags();

  const [showPoolDetails, setShowPoolDetails] = useState(true);
  const [showIncentivizeModal, setShowIncentivizeModal] = useState(false);
  // This fallback view renders mobile concentrated pools (the desktop CL and
  // share views carry their own Incentivize entry). Only concentrated pools
  // are wired into the gauge flow here; the modal composes a no-lock Msg.
  //
  // Mirror the desktop CL view's gating: hide the entry for uninitialized
  // (no first position created; sqrt price and tick liquidity both zero) and
  // inactive (has TVL but no in-range liquidity) pools, so mobile and desktop
  // offer Incentivize under the same conditions.
  const poolRaw =
    pool.type === "concentrated"
      ? (pool.raw as ConcentratedPoolRawResponse)
      : null;
  const isSqrtPriceZero = poolRaw?.current_sqrt_price
    ? parseFloat(poolRaw.current_sqrt_price) === 0
    : false;
  const isTickLiquidityZero = poolRaw?.current_tick_liquidity
    ? parseFloat(poolRaw.current_tick_liquidity) === 0
    : false;
  const hasTVL = pool.tvlUnknown || !pool.totalFiatValueLocked.toDec().isZero();
  const isUninitializedPool = isSqrtPriceZero && isTickLiquidityZero;
  const isInactivePool = !isUninitializedPool && isTickLiquidityZero && hasTVL;
  const canIncentivize =
    incentivizePool &&
    pool.type === "concentrated" &&
    !isUninitializedPool &&
    !isInactivePool;

  const poolNameAssetLinks = pool.reserveCoins.map(
    ({ denom, currency }, index) => (
      <Fragment key={denom}>
        <Link href={`/assets/${currency.coinMinimalDenom}`}>{denom}</Link>
        {index < pool.reserveCoins.length - 1 && " / "}
      </Fragment>
    )
  );

  const poolValue = pool.totalFiatValueLocked;

  const [poolDetailsContainerRef, { y: poolDetailsContainerOffset }] =
    useMeasure<HTMLDivElement>();
  const [poolHeaderRef, { height: poolHeaderHeight }] =
    useMeasure<HTMLDivElement>();
  const [poolBreakdownRef, { height: poolBreakdownHeight }] =
    useMeasure<HTMLDivElement>();

  return (
    <main className="m-auto flex min-h-screen max-w-container flex-col gap-8 px-8 py-4 md:gap-4 md:p-4">
      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-4 rounded-4xl pb-4">
          <div
            ref={poolDetailsContainerRef}
            className={classNames(
              "flex flex-col gap-3 overflow-hidden px-8 pt-8 transition-height duration-300 ease-inOutBack md:px-5 md:pt-7"
            )}
            style={{
              height: showPoolDetails
                ? poolHeaderHeight +
                  poolDetailsContainerOffset +
                  poolBreakdownHeight +
                  12 // gap between header and breakdown
                : poolHeaderHeight + poolDetailsContainerOffset,
            }}
          >
            <div
              ref={poolHeaderRef}
              className="flex place-content-between items-start gap-2 xl:flex-col"
            >
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-3">
                  <PoolAssetsIcon
                    assets={pool.reserveCoins.map(({ currency }) => ({
                      coinDenom: currency.coinDenom,
                      coinImageUrl: currency.coinImageUrl,
                      coinMinimalDenom: currency.coinMinimalDenom,
                    }))}
                    size="sm"
                  />
                  <h5>{poolNameAssetLinks}</h5>
                </div>
              </div>
              <div className="flex items-center gap-10 xl:w-full xl:place-content-between lg:w-fit lg:flex-col lg:items-start lg:gap-3">
                <div className="space-y-2">
                  <span className="body2 gap-2 text-osmoverse-400">
                    {t("pool.liquidity")}
                  </span>
                  <h4 className="text-osmoverse-100">
                    {pool.tvlUnknown ? "–" : (poolValue?.toString() ?? "")}
                  </h4>
                </div>
                <div className="space-y-2">
                  <span className="body2 gap-2 text-osmoverse-400">
                    {t("pool.swapFee")}
                  </span>
                  <h4 className="text-osmoverse-100">
                    {pool.spreadFactor.maxDecimals(2).toString()}
                  </h4>
                </div>
              </div>
            </div>
            <div ref={poolBreakdownRef}>
              <AssetBreakdownChart
                assets={pool.reserveCoins.map((coin) => ({
                  weight: new IntPretty(1),
                  amount: coin,
                }))}
                totalWeight={new IntPretty(pool.reserveCoins.length)}
                hideWeights={pool.type === "concentrated"}
              />
            </div>
          </div>
          <Button
            mode="text"
            className="subtitle2 mx-auto gap-1"
            onClick={() => {
              setShowPoolDetails(!showPoolDetails);
            }}
          >
            <span>
              {showPoolDetails
                ? t("pool.collapseDetails")
                : t("pool.showDetails")}
            </span>
            <div
              className={classNames("flex items-center transition-transform", {
                "rotate-180": showPoolDetails,
              })}
            >
              <Icon id="chevron-down" width="14" height="8" />
            </div>
          </Button>
          {canIncentivize && (
            <UIButton
              variant="outline"
              size="sm"
              className="mx-auto w-fit"
              onClick={() => setShowIncentivizeModal(true)}
            >
              {t("incentivizePool.entry")}
            </UIButton>
          )}
        </div>
      </section>
      <TradesSection className="px-8 md:px-5" scope="pool" poolId={pool.id} />
      {canIncentivize && showIncentivizeModal && (
        <IncentivizePoolModal
          isOpen={true}
          poolId={pool.id}
          isConcentrated={true}
          onRequestClose={() => setShowIncentivizeModal(false)}
        />
      )}
    </main>
  );
};
