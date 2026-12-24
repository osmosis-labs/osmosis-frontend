import { Disclosure } from "@headlessui/react";
import type {
  PositionHistoricalPerformance,
  UserPosition,
  UserPositionDetails,
} from "@osmosis-labs/server";
import { DEFAULT_VS_CURRENCY } from "@osmosis-labs/server";
import {
  CoinPretty,
  Dec,
  Int,
  PricePretty,
  RatePretty,
} from "@osmosis-labs/unit";
import classNames from "classnames";
import { FunctionComponent, memo, ReactNode, useRef } from "react";

import { Icon } from "~/components/assets";
import { MyPositionStatus } from "~/components/cards/my-position/status";
import { SkeletonLoader } from "~/components/loaders/skeleton-loader";
import { tError } from "~/components/localization";
import {
  type LossFigures,
  priceImpactLoss,
} from "~/components/loss-acknowledgement";
import { useLossAcknowledgement } from "~/components/loss-acknowledgement/use-loss-acknowledgement";
import {
  SlippageToleranceInput,
  SlippageToleranceRow,
  useSlippageToleranceInput,
} from "~/components/swap-tool/slippage-tolerance-row";
import { RouteLane } from "~/components/swap-tool/split-route";
import { Checkbox } from "~/components/ui/checkbox";
import { EntityImage } from "~/components/ui/entity-image";
import { RecapRow } from "~/components/ui/recap-row";
import { Slider } from "~/components/ui/slider";
import { OsmosisChainInfo } from "~/config/chain";
import {
  HighPriceImpactGate,
  HighSlippageToleranceGate,
} from "~/config/trade-warnings";
import { useConnectWalletModalRedirect, useTranslation } from "~/hooks";
import {
  getTokenInFeeAmountFiatValue,
  getTokenOutFiatValue,
} from "~/hooks/fiat-getters";
import { usePrice } from "~/hooks/queries/assets/use-price";
import { useRemoveConcentratedLiquidityConfig } from "~/hooks/ui-config/use-remove-concentrated-liquidity-config";
import type { SlippageConfig } from "~/hooks/ui-config/use-slippage-config";
import { useWallet } from "~/hooks/use-wallet";
import { ModalBase, ModalBaseProps } from "~/modals/base";
import { formatFiatPrice, formatPretty } from "~/utils/formatter";
import type { SlippageSource } from "~/utils/slippage";

export const RemoveConcentratedLiquidityModal: FunctionComponent<
  {
    poolId: string;
    position: UserPosition;
    status: UserPositionDetails["status"];
    claimableRewardCoins?: PositionHistoricalPerformance["claimableRewardCoins"];
  } & ModalBaseProps
> = memo((props) => {
  const {
    poolId,
    status,
    claimableRewardCoins,
    position: {
      currentCoins: [positionBaseAsset, positionQuoteAsset],
    },
  } = props;

  const { t } = useTranslation();

  const { chainId } = OsmosisChainInfo;
  const { wallet: account, txTypeInProgress } = useWallet(chainId);
  const isSendingMsg = !account || txTypeInProgress !== "";

  const {
    config,
    removeLiquidity,
    zapOutLiquidity,
    zapQuote,
    zapSlippageConfig,
    zapSlippageSource,
    zapSlippageLiquidityUnknown,
    requiredSwap,
    currentBaseValueFraction,
    quoteInSync,
    swapMinOut,
    swapExecutedIn,
    swapExpectedOut,
    swapExecutedFeeIn,
    swapEffectiveImpact,
    swapImpactUnknown,
    zapOutBlockedReason,
    isPoolLoading,
  } = useRemoveConcentratedLiquidityConfig(chainId, poolId, props.position);

  // Typed tolerance lives here, not in the breakdown rows, so swapping the
  // breakdown for its skeleton can't reset the field while the typed value
  // stays active.
  const slippageInput = useSlippageToleranceInput({
    slippageConfig: zapSlippageConfig,
    slippageSource: zapSlippageSource,
  });

  const baseAsset = config.effectiveLiquidityAmounts?.base;
  const quoteAsset = config.effectiveLiquidityAmounts?.quote;
  const baseCurrency = positionBaseAsset.currency;
  const quoteCurrency = positionQuoteAsset.currency;

  // The output-mix target is `undefined` until the user moves the slider (= the
  // no-swap state). When undefined, the slider renders at the position's current
  // value split (the no-swap point) so the handle still shows where "no swap"
  // sits. No seeding effect and no lossy default: undefined is the no-swap
  // signal end to end.
  const displayMixFraction =
    config.targetBaseValueFraction ?? currentBaseValueFraction;
  const setTargetMix = (fraction: number | undefined) =>
    config.setTargetBaseValueFraction(fraction);
  // Slider position of the no-swap point (where the handle renders while no
  // target is chosen); the center until the current ratio loads.
  const mixStartValue =
    currentBaseValueFraction === undefined
      ? 50
      : Math.round((1 - currentBaseValueFraction) * 100);
  // Whether the mix slider's current interaction started with a pointer (see
  // its `onValueCommit`).
  const mixPointerActive = useRef(false);

  const { price: baseAssetPrice, isLoading: isLoadingBaseAssetPrice } =
    usePrice(baseAsset?.currency);
  const { price: quoteAssetPrice, isLoading: isLoadingQuoteAssetPrice } =
    usePrice(quoteAsset?.currency);

  const baseAssetValue =
    baseAssetPrice && baseAsset
      ? new PricePretty(
          DEFAULT_VS_CURRENCY,
          baseAsset.toDec().mul(baseAssetPrice.toDec())
        )
      : undefined;
  const quoteAssetValue =
    quoteAssetPrice && quoteAsset
      ? new PricePretty(
          DEFAULT_VS_CURRENCY,
          quoteAsset.toDec().mul(quoteAssetPrice.toDec())
        )
      : undefined;

  // Single-asset exit (zap-out) is hidden entirely on superfluid-staked /
  // unstaking positions: those have lock/unbonding handling the swap+withdraw
  // composition doesn't account for. The user sees the plain two-asset
  // withdrawal only, no banner (discoverable as "missing", not "broken").
  const isSuperfluid =
    status === "superfluidStaked" || status === "superfluidUnstaking";
  const singleAssetExitEnabled = !isSuperfluid;

  const needsSwap = singleAssetExitEnabled && Boolean(requiredSwap?.needsSwap);
  const quote = zapQuote.quote;
  // The quote describes the live target: the debounce has caught up and it is
  // not a held quote for an older amount.
  const quoteCurrent = quoteInSync && !zapQuote.isRefreshing;
  // The latest fetch failed: a kept quote from before the failure must not be
  // shown or submitted as live.
  const quoteFailed = zapQuote.isError || Boolean(zapQuote.routerError);

  // Whole-position value in vs out: the total value being withdrawn, and the
  // total value the user ends holding after the swap (the retained side at full
  // value plus the swapped side's value minus impact + fee). The gap is the
  // swap cost, expressed against the entire position.
  const positionValueIn =
    baseAssetValue && quoteAssetValue
      ? baseAssetValue.add(quoteAssetValue)
      : undefined;

  // The sold amount the tx will actually execute. Per-leg inputs are scaled
  // deterministically by (1 - slippage), so before the execution plan exists
  // (quote still fetching) the instant displays apply the same scale to the
  // live swap amount, then switch to the plan's exact `swapExecutedIn` once
  // available. Every breakdown row below describes this EXECUTED amount, not
  // the raw quote input — at a large manual slippage the two differ
  // materially.
  const slippageMultiplier = new Dec(1).sub(zapSlippageConfig.slippage.toDec());
  const displayedSwapIn: CoinPretty | undefined = requiredSwap
    ? ((quoteCurrent ? swapExecutedIn : undefined) ??
      new CoinPretty(
        requiredSwap.tokenInCurrency,
        new Dec(requiredSwap.swapInAmount).mul(slippageMultiplier).truncate()
      ))
    : undefined;

  // Price of the side being swapped, used to value the swapped slice and to
  // express the swapped amount as a % of the whole position's value.
  const swapSidePrice =
    requiredSwap?.swapSide === "base" ? baseAssetPrice : quoteAssetPrice;
  const swapInValue =
    displayedSwapIn && swapSidePrice
      ? new PricePretty(
          DEFAULT_VS_CURRENCY,
          displayedSwapIn.toDec().mul(swapSidePrice.toDec())
        )
      : undefined;

  // The execution plan for the current quote exists: the only state in which
  // the breakdown, the high-cost warning and its Confirm describe what will
  // be signed.
  const planReady =
    quoteCurrent && !quoteFailed && !zapOutBlockedReason && Boolean(swapMinOut);

  // The impact figure every guard and value display below must use: the
  // quoted impact compounded with the own-pool post-withdraw degradation
  // (`swapEffectiveImpact`). A direct own-pool route can quote ~1% impact
  // while the withdraw-thinned book degrades the output far past the
  // high-cost threshold; the raw quote figure alone would let that through
  // unconfirmed and overstate value out. Undefined until the plan exists,
  // and when SQS could not compute the impact: never a 0% placeholder.
  const effectiveImpact = swapImpactUnknown ? undefined : swapEffectiveImpact;

  // Value lost on the swapped slice (impact + fee), then the whole-position
  // value out. Uses the swap tool's fiat method so value out can't exceed in.
  // The fee is the executed plan's (scaled) fee amount when available.
  const swapValueOut =
    quote && effectiveImpact && swapInValue && swapSidePrice && requiredSwap
      ? getTokenOutFiatValue(effectiveImpact, swapInValue.toDec()).sub(
          getTokenInFeeAmountFiatValue(
            requiredSwap.tokenInCurrency,
            swapExecutedFeeIn
              ? new Int(swapExecutedFeeIn.toCoin().amount)
              : quote.tokenInFeeAmount,
            swapSidePrice
          )
        )
      : undefined;
  // The swapped slice can lose at most its whole value (a fee larger than a
  // near-zero output would otherwise push value out below zero).
  const swapCost =
    swapInValue && swapValueOut
      ? swapInValue
          .toDec()
          .sub(
            swapValueOut.toDec().isNegative()
              ? new Dec(0)
              : swapValueOut.toDec()
          )
      : undefined;
  // No value out without a known cost: showing value in instead would read as
  // a free swap.
  const positionValueOut =
    positionValueIn && swapCost
      ? new PricePretty(
          DEFAULT_VS_CURRENCY,
          positionValueIn.toDec().sub(swapCost)
        )
      : undefined;

  // % of the withdrawn value being swapped (not the slider position), at pool
  // spot so a missing fiat price can't show it as 0%.
  const swapShare =
    displayedSwapIn && requiredSwap
      ? requiredSwap.shareOfWithdrawn(new Int(displayedSwapIn.toCoin().amount))
      : undefined;
  const swapPercentOfPosition = swapShare
    ? new RatePretty(swapShare)
    : undefined;

  // Estimated holdings after exit, per token: the retained (un-swapped) side
  // at its PROJECTED withdrawn amount, plus the target side's projected
  // withdrawn amount plus the executed plan's expected output. Built from
  // `swapExecutedIn` / `swapExpectedOut` (the post-scaling amounts the tx
  // actually submits), not the raw quote, so a large manual slippage cannot
  // open a gap between the estimate and execution. Still estimates, not
  // guarantees: MsgWithdrawPosition enforces no token minima, so the
  // withdrawn amounts can move with spot right up to execution while the tx
  // still succeeds. The only onchain-enforced floor is the swap leg's
  // min-out (`swapMinOut`), shown on its own row. Drops any side that rounds
  // to zero (e.g. a full single-asset exit leaves only the target).
  const estimatedReceiveCoins: CoinPretty[] = (() => {
    if (
      !needsSwap ||
      !requiredSwap ||
      !swapExecutedIn ||
      !swapExpectedOut ||
      !baseAsset ||
      !quoteAsset
    )
      return [];
    const swapSideWithdrawn =
      requiredSwap.swapSide === "base" ? baseAsset : quoteAsset;
    const targetSideWithdrawn =
      requiredSwap.swapSide === "base" ? quoteAsset : baseAsset;

    // Retained amount of the sold side = withdrawn minus what the plan
    // actually spends.
    const retained = swapSideWithdrawn.sub(swapExecutedIn);
    // Target side: its own withdrawn amount plus the executed plan's
    // expected output.
    const targetTotal = targetSideWithdrawn.add(swapExpectedOut);

    return [targetTotal, retained].filter((c) => c.toDec().isPositive());
  })();

  // A real target mix is selected but the swap leg can't be computed: the
  // pool query is loading, failed, or returned no usable spot price. This
  // must block submission — dispatching would silently execute a PLAIN
  // withdrawal while the slider still shows the selected mix.
  // At a 0% withdrawal there is nothing to swap, which is not a data problem.
  const mixUncomputable =
    singleAssetExitEnabled &&
    config.percentage > 0 &&
    config.targetBaseValueFraction !== undefined &&
    !requiredSwap;

  // High-cost guard, on the shared trade gates: an effective impact at or
  // above `HighPriceImpactGate`, an impact SQS could not compute, or a
  // tolerance at or above `HighSlippageToleranceGate` (the slippage row shows
  // its warning) requires an explicit Confirm before submission. Evaluated
  // only once the plan exists, so the Confirm is never given against figures
  // other than the ones being signed.
  const slippageHigh = zapSlippageConfig.slippage
    .toDec()
    .gte(HighSlippageToleranceGate);
  const impactOverGate = effectiveImpact
    ? priceImpactLoss(effectiveImpact).gte(HighPriceImpactGate)
    : false;
  const highImpact = swapImpactUnknown || impactOverGate;
  const highCost = needsSwap && planReady && (highImpact || slippageHigh);

  // The shared frozen-basis acknowledgement: the Confirm holds only for the
  // swap it was given for (identity: direction plus the live swap amount, which
  // changes when the user moves the mix, not on the 5s refetch), and re-arms
  // when a refetch worsens the effective impact past `AckReArmTolerance`, the
  // tolerance rises, or a new warning type appears.
  const lossFigures: LossFigures | undefined =
    needsSwap && planReady && requiredSwap
      ? {
          identityKey: `${requiredSwap.tokenInCurrency.coinMinimalDenom}>${
            requiredSwap.tokenOutCurrency.coinMinimalDenom
          }:${requiredSwap.swapInAmount.toString()}`,
          slippage: zapSlippageConfig.slippage.toDec(),
          priceImpact: effectiveImpact
            ? priceImpactLoss(effectiveImpact)
            : new Dec(0),
          priceImpactUnknown: swapImpactUnknown,
          warnSlippage: slippageHigh,
          warnPriceImpact: impactOverGate,
          swapImpactUnknown,
        }
      : undefined;
  const {
    hasAcknowledgedLoss,
    setLossAcknowledged,
    warningNeedsAcknowledgement,
  } = useLossAcknowledgement(lossFigures);

  const { showModalBase, accountActionButton } = useConnectWalletModalRedirect(
    {
      disabled:
        config.error !== undefined ||
        isSendingMsg ||
        // Block submission while a needed swap quote isn't ready, while the
        // quote (debounced) doesn't yet reflect the live slider target (so we
        // never execute a stale target mix), or while the execution plan is
        // withheld (`!swapMinOut`): a route through the position's own pool
        // needs the pool's tick depths to derive a safe min-out, and the plan
        // fails closed until they load.
        (needsSwap &&
          (zapQuote.isLoading ||
            !quote ||
            !quoteCurrent ||
            quoteFailed ||
            !swapMinOut)) ||
        // The user chose a real target mix but the swap can't be computed
        // (pool data loading, failed, or unusable). NEVER fall through to a
        // plain withdrawal while a mix is selected — that silently discards
        // the requested conversion. Submission stays blocked; the user is
        // never trapped, because moving the handle back to its starting
        // point (the explicit no-swap state) re-enables the standard
        // withdrawal without any pool data. An error caption below the mix
        // slider says exactly that once the query has settled.
        mixUncomputable ||
        warningNeedsAcknowledgement,
      onClick: () =>
        (needsSwap ? zapOutLiquidity() : removeLiquidity())
          .then(() => props.onRequestClose())
          .catch(console.error),
      children: config.error
        ? t(...tError(config.error))
        : t("clPositions.removeLiquidity"),
    },
    props.onRequestClose
  );

  const totalFiat =
    baseAssetValue && quoteAssetValue
      ? baseAssetValue.add(quoteAssetValue)
      : undefined;

  return (
    <ModalBase
      {...props}
      isOpen={props.isOpen && showModalBase}
      className="!max-w-[500px]"
      title={t("clPositions.removeLiquidity")}
    >
      <div className="pt-8">
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="pl-4 text-subtitle1 font-subtitle1 xs:pl-0">
              {t("clPositions.yourPosition")}
            </div>
            <MyPositionStatus className="xs:px-0" status={status} negative />
          </div>
          <div className="mb-8 flex justify-between rounded-xl bg-osmoverse-700 px-5 py-3 text-osmoverse-100 xs:flex-wrap xs:gap-y-2 xs:px-3">
            <AssetAmount amount={positionBaseAsset} />
            <AssetAmount amount={positionQuoteAsset} />
          </div>
        </div>
      </div>
      <div className="flex w-full flex-col items-center gap-9">
        <SkeletonLoader
          isLoaded={!isLoadingBaseAssetPrice || !isLoadingQuoteAssetPrice}
        >
          <h2>
            {DEFAULT_VS_CURRENCY.symbol}
            {totalFiat?.toDec().toString(2) ?? "0.00"}
          </h2>
        </SkeletonLoader>
        <div className="flex w-full flex-col items-center gap-6">
          <Slider
            variant="secondary"
            value={[Math.round(config.percentage * 100)]}
            onValueChange={(value: number[]) => {
              config.setPercentage(Number((value[0] / 100).toFixed(2)));
            }}
            min={0}
            max={100}
            step={1}
          />
          <div className="flex w-full gap-2 px-5">
            <PresetPercentageButton onClick={() => config.setPercentage(0.25)}>
              25%
            </PresetPercentageButton>
            <PresetPercentageButton onClick={() => config.setPercentage(0.5)}>
              50%
            </PresetPercentageButton>
            <PresetPercentageButton onClick={() => config.setPercentage(0.75)}>
              75%
            </PresetPercentageButton>
            <PresetPercentageButton onClick={() => config.setPercentage(1)}>
              {t("components.MAX")}
            </PresetPercentageButton>
          </div>
        </div>

        {/* Output-mix slider: target value split. Ends are clickable token
            icons (all token0 / all token1); the handle starts at the position's
            current ratio (no swap). Moving it off that point swaps one side.
            Hidden on superfluid positions. */}
        {singleAssetExitEnabled && (
          <div className="flex w-full flex-col gap-3">
            <div className="pl-4 text-subtitle1 font-subtitle1 xs:pl-0">
              {t("clPositions.receiveAs")}
            </div>
            <div className="flex w-full items-center gap-3">
              <AssetIconButton
                currency={baseCurrency}
                onClick={() => setTargetMix(1)}
              />
              <Slider
                className="flex-1"
                variant="secondary"
                // Left end = base (matches the left icon), right end = quote.
                // The slider position is the quote-value fraction, the inverse of
                // the base-value fraction, so the handle sits under the icon it
                // favours. When no target is chosen it renders at the current
                // ratio (the no-swap point); falls back to center until that
                // loads.
                value={[Math.round((1 - (displayMixFraction ?? 0.5)) * 100)]}
                // Landing on the start position, by any input and including an
                // end when the start rounds to one, restores the explicit
                // no-swap state (undefined) rather than a near-equal numeric
                // target, so returning there never leaves a dust swap. This
                // lives in the change handler because Radix fires a key step's
                // commit BEFORE its change, and skips the commit when a drag
                // ends where it began.
                onValueChange={(value: number[]) => {
                  setTargetMix(
                    value[0] === mixStartValue
                      ? undefined
                      : Number((1 - value[0] / 100).toFixed(2))
                  );
                }}
                // Pointer release within 2% of the current ratio also counts
                // as returning to the start. Pointer only: Radix commits on
                // every key step too, and a one-step arrow move would always
                // snap straight back. The ends are always a deliberate
                // all-one-asset choice.
                onPointerDown={() => {
                  mixPointerActive.current = true;
                }}
                onKeyDown={() => {
                  mixPointerActive.current = false;
                }}
                onValueCommit={(value: number[]) => {
                  const fromPointer = mixPointerActive.current;
                  mixPointerActive.current = false;
                  if (
                    fromPointer &&
                    currentBaseValueFraction !== undefined &&
                    value[0] !== 0 &&
                    value[0] !== 100 &&
                    Math.abs(1 - value[0] / 100 - currentBaseValueFraction) <=
                      0.02
                  )
                    setTargetMix(undefined);
                }}
                min={0}
                max={100}
                step={1}
              />
              <AssetIconButton
                currency={quoteCurrency}
                onClick={() => setTargetMix(0)}
              />
            </div>

            {/* A mix is selected but the swap can't be computed and the pool
                query has settled: submission is blocked (never a silent
                plain withdrawal); tell the user how to proceed. While the
                query is still loading, the disabled button is enough. */}
            {mixUncomputable && !isPoolLoading && (
              <p className="caption text-center text-rust-300">
                {t("addConcentratedLiquidity.singleAsset.poolDataUnavailable")}
              </p>
            )}

            {needsSwap && requiredSwap && displayedSwapIn && (
              <div className="flex flex-col gap-2 rounded-2xl bg-osmoverse-900 p-4">
                {/* The EXECUTED amount (scaled per-leg inputs), not the raw
                    quote input — see `displayedSwapIn`. */}
                <p className="body2 text-center text-osmoverse-200">
                  {t("clPositions.swapBreakdown", {
                    swapAmount: formatPretty(displayedSwapIn.hideDenom(true)),
                    inDenom: requiredSwap.tokenInCurrency.coinDenom,
                    swapPercent: formatPretty(
                      (swapPercentOfPosition ?? new RatePretty(0)).maxDecimals(
                        0
                      )
                    ),
                    outDenom: requiredSwap.tokenOutCurrency.coinDenom,
                  })}
                </p>

                {zapQuote.isLoading || !quoteCurrent ? (
                  // While the quote is fetching OR the debounced target is
                  // still catching up to the live slider, hold the card at its
                  // populated size (same rows, skeleton values) so the modal
                  // doesn't jump in height when the quote lands, and a stale
                  // breakdown (fees/min/route for the old target) is never
                  // rendered.
                  <ZapOutBreakdownSkeleton
                    zapSlippageConfig={zapSlippageConfig}
                    slippageInput={slippageInput}
                    slippageSource={zapSlippageSource}
                    slippageLiquidityUnknown={zapSlippageLiquidityUnknown}
                  />
                ) : !quote || quoteFailed ? (
                  // No quote, or the latest fetch failed: show the typed router
                  // error (no route / insufficient liquidity / amount too
                  // small). Submit stays disabled.
                  <p className="caption py-2 text-center text-rust-300">
                    {zapQuote.routerError
                      ? t(...tError(zapQuote.routerError))
                      : t("errors.generic")}
                  </p>
                ) : zapOutBlockedReason ? (
                  // The execution plan is deliberately withheld: a split
                  // route passes partly through the position's own pool and
                  // no safe minimum can be derived for it (the 5s requote
                  // usually resolves to a clean route), or the own pool's
                  // tick depths needed for the minimum could not be loaded.
                  <p className="caption py-2 text-center text-rust-300">
                    {t(
                      zapOutBlockedReason === "mixedOwnPoolRoute"
                        ? "addConcentratedLiquidity.singleAsset.mixedOwnPoolRoute"
                        : "addConcentratedLiquidity.singleAsset.poolDataUnavailable"
                    )}
                  </p>
                ) : !swapMinOut ? (
                  // Quote is current but the execution plan is still being
                  // built (an own-pool route waiting on tick depths). Never
                  // show the ready breakdown here: its value out would use the
                  // undegraded quote impact.
                  <ZapOutBreakdownSkeleton
                    zapSlippageConfig={zapSlippageConfig}
                    slippageInput={slippageInput}
                    slippageSource={zapSlippageSource}
                    slippageLiquidityUnknown={zapSlippageLiquidityUnknown}
                  />
                ) : (
                  <ZapOutBreakdown
                    quote={quote}
                    valueOut={positionValueOut}
                    swapMinOut={swapMinOut}
                    estimatedReceiveCoins={estimatedReceiveCoins}
                    swapExecutedFeeIn={swapExecutedFeeIn}
                    zapSlippageConfig={zapSlippageConfig}
                    slippageInput={slippageInput}
                    slippageSource={zapSlippageSource}
                    slippageLiquidityUnknown={zapSlippageLiquidityUnknown}
                  />
                )}

                {highCost && (
                  <div className="flex items-center gap-3 rounded-xl border border-rust-500 bg-rust-800/40 p-3">
                    <Icon
                      id="alert-circle-filled"
                      width={16}
                      height={16}
                      className="shrink-0 text-rust-300"
                    />
                    <p className="body2 flex-1 text-left text-rust-300">
                      {/* The EFFECTIVE impact (quoted x own-pool
                          degradation) — the figure the gate trips on. */}
                      {!highImpact
                        ? t("limitOrders.errors.tradeMayResultInLossOfValue")
                        : effectiveImpact
                          ? t("transfer.priceImpactWarning", {
                              priceImpact: formatPretty(
                                new RatePretty(effectiveImpact)
                              ),
                            })
                          : t("transfer.unknownSwapImpactTitle")}
                    </p>
                    <label
                      htmlFor="cl-zap-out-cost-ack"
                      className="body2 shrink-0"
                    >
                      {t("transfer.confirm")}
                    </label>
                    <Checkbox
                      id="cl-zap-out-cost-ack"
                      variant="destructive"
                      className="shrink-0"
                      checked={hasAcknowledgedLoss}
                      onCheckedChange={(checked) =>
                        setLossAcknowledged(checked === true)
                      }
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        {(claimableRewardCoins?.length ?? 0) > 0 && (
          <div className="flex w-full flex-col gap-3 py-3">
            <div className="pl-4 text-subtitle1 font-subtitle1 xl:pl-1">
              {t("clPositions.pendingRewards")}
            </div>
            <div className="flex flex-wrap justify-between gap-3 rounded-xl border-[1.5px]  border-osmoverse-700 px-5 py-3 xs:flex-wrap xs:gap-y-2 xs:px-3">
              {claimableRewardCoins?.map((coin) => (
                <AssetAmount
                  key={coin.currency.coinMinimalDenom}
                  className="!text-body2 !font-body2"
                  amount={coin}
                />
              ))}
            </div>
          </div>
        )}
        {accountActionButton}
      </div>
    </ModalBase>
  );
});

/** Swap-leg breakdown for the single-asset exit, mirroring the zap-in display
 *  (receive-at-least, value in/out, swap fees, route). Copied rather than shared
 *  to keep the exit feature independent from the zap-in PR; can DRY once both
 *  have shipped. */
const ZapOutBreakdown: FunctionComponent<{
  quote: NonNullable<
    ReturnType<typeof useRemoveConcentratedLiquidityConfig>["zapQuote"]["quote"]
  >;
  /** Whole-position value the user ends holding after the swap. Value in is the
   *  headline total above the amount slider, so it is not repeated here. */
  valueOut?: PricePretty;
  /** The swap leg's onchain-enforced minimum output — the ONLY quantity in
   *  this breakdown the transaction actually guarantees
   *  (`MsgWithdrawPosition` carries no token minima). */
  swapMinOut: CoinPretty | undefined;
  /** Estimated holdings after exit, per token (projected withdrawn amounts +
   *  the executed plan's expected output). Estimates, not guarantees. */
  estimatedReceiveCoins: CoinPretty[];
  /** Swap fee on the executed (scaled) input; the row is hidden without it. */
  swapExecutedFeeIn: CoinPretty | undefined;
  zapSlippageConfig: SlippageConfig;
  slippageInput: SlippageToleranceInput;
  slippageSource: SlippageSource;
  slippageLiquidityUnknown: boolean;
}> = memo((props) => {
  const {
    quote,
    valueOut,
    swapMinOut,
    estimatedReceiveCoins,
    swapExecutedFeeIn,
    zapSlippageConfig,
    slippageInput,
    slippageSource,
    slippageLiquidityUnknown,
  } = props;
  const { t } = useTranslation();

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col">
      {estimatedReceiveCoins.length > 0 && (
        <RecapRow
          left={t("addConcentratedLiquidity.singleAsset.estimatedTotalReceive")}
          right={
            <span className="body2 text-right text-osmoverse-200">
              {estimatedReceiveCoins.map((c) => formatPretty(c)).join(" + ")}
            </span>
          }
        />
      )}
      {/* Only the swap leg carries an onchain floor; the withdrawn amounts
          above are projections the tx does not enforce. */}
      {swapMinOut && (
        <RecapRow
          left={t("receiveAtLeast")}
          right={
            <span className="body2 text-right text-white-full">
              {formatPretty(swapMinOut)}
            </span>
          }
        />
      )}
      {valueOut && (
        <RecapRow
          left={t("addConcentratedLiquidity.singleAsset.valueOut")}
          right={
            <span className="body2 text-osmoverse-200">
              {formatFiatPrice(valueOut)}
            </span>
          }
        />
      )}
      {/* Fee amount on the EXECUTED input (scaled), not the full quote's;
          the effective fee rate is scale-invariant so the quote's rate
          stands. */}
      {quote.swapFee && swapExecutedFeeIn && (
        <RecapRow
          left={t("pools.aprBreakdown.swapFees")}
          right={
            <span className="body2 text-osmoverse-200">
              {formatPretty(swapExecutedFeeIn)} ({quote.swapFee.toString()})
            </span>
          }
        />
      )}
      <SlippageToleranceRow
        slippageConfig={zapSlippageConfig}
        input={slippageInput}
        slippageSource={slippageSource}
        slippageLiquidityUnknown={slippageLiquidityUnknown}
      />
      {quote.split.length > 0 && (
        <Disclosure>
          {({ open }) => (
            <>
              <Disclosure.Button className="flex min-h-[2rem] w-full items-center justify-between sm:min-h-[1.5rem]">
                <span className="sm:caption text-osmoverse-300">
                  {t("swap.autoRouter")}
                </span>
                <div className="flex items-center gap-1 text-wosmongton-300">
                  <span>
                    {quote.split.length}{" "}
                    {quote.split.length === 1
                      ? t("swap.route")
                      : t("swap.routes")}
                  </span>
                  <Icon
                    id="chevron-down"
                    className={classNames(
                      "h-[7px] w-3 text-wosmongton-200 transition-transform",
                      { "rotate-180": open }
                    )}
                  />
                </div>
              </Disclosure.Button>
              <Disclosure.Panel className="flex w-full flex-col gap-2 pb-2">
                {quote.split.map((route) => (
                  <RouteLane
                    key={route.pools.map(({ id }) => id).join()}
                    route={route}
                  />
                ))}
              </Disclosure.Panel>
            </>
          )}
        </Disclosure>
      )}
    </div>
  );
});

/** Same rows as `ZapOutBreakdown` with skeleton values, so the breakdown card
 *  reserves its populated height while the quote fetches instead of jumping
 *  from a one-line spinner to the full card. The slippage input is
 *  quote-independent, so the live control renders even while loading. */
const ZapOutBreakdownSkeleton: FunctionComponent<{
  zapSlippageConfig: SlippageConfig;
  slippageInput: SlippageToleranceInput;
  slippageSource: SlippageSource;
  slippageLiquidityUnknown: boolean;
}> = memo(
  ({
    zapSlippageConfig,
    slippageInput,
    slippageSource,
    slippageLiquidityUnknown,
  }) => {
    const { t } = useTranslation();

    return (
      <div className="mx-auto flex w-full max-w-lg flex-col">
        <RecapRow
          left={t("addConcentratedLiquidity.singleAsset.estimatedTotalReceive")}
          right={<SkeletonLoader className="h-4 w-40" />}
        />
        <RecapRow
          left={t("receiveAtLeast")}
          right={<SkeletonLoader className="h-4 w-40" />}
        />
        <RecapRow
          left={t("addConcentratedLiquidity.singleAsset.valueOut")}
          right={<SkeletonLoader className="h-4 w-20" />}
        />
        <RecapRow
          left={t("pools.aprBreakdown.swapFees")}
          right={<SkeletonLoader className="h-4 w-28" />}
        />
        <SlippageToleranceRow
          slippageConfig={zapSlippageConfig}
          input={slippageInput}
          slippageSource={slippageSource}
          slippageLiquidityUnknown={slippageLiquidityUnknown}
        />
        <div className="flex min-h-[2rem] w-full items-center justify-between sm:min-h-[1.5rem]">
          <span className="sm:caption text-osmoverse-300">
            {t("swap.autoRouter")}
          </span>
          <SkeletonLoader className="h-4 w-16" />
        </div>
      </div>
    );
  }
);

const AssetIconButton: FunctionComponent<{
  currency: { coinDenom: string; coinImageUrl?: string };
  onClick: () => void;
}> = ({ currency, onClick }) => (
  <button
    type="button"
    aria-label={currency.coinDenom}
    title={currency.coinDenom}
    onClick={onClick}
    className="h-8 w-8 shrink-0 overflow-hidden rounded-full transition-transform hover:scale-110"
  >
    <EntityImage
      logoURIs={{ png: currency.coinImageUrl }}
      name={currency.coinDenom}
      symbol={currency.coinDenom}
      height={32}
      width={32}
    />
  </button>
);

const PresetPercentageButton: FunctionComponent<{
  children: ReactNode;
  selected?: boolean;
  onClick: () => void;
  disabled?: boolean;
}> = ({ selected, children, onClick, disabled }) => {
  return (
    <button
      className={classNames(
        "flex flex-1 cursor-pointer items-center justify-center",
        "rounded-lg bg-osmoverse-700 px-5 py-2 text-h6 font-h6 text-wosmongton-100 hover:bg-osmoverse-600 xs:px-3 xs:text-subtitle1",
        "whitespace-nowrap",
        {
          "!bg-osmoverse-600": selected,
        }
      )}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
};

const AssetAmount: FunctionComponent<{
  amount: CoinPretty;
  className?: string;
}> = ({ amount, className }) => (
  <div
    className={classNames(
      "flex shrink-0 items-center gap-2 text-subtitle1 font-subtitle1 xs:text-body2",
      className
    )}
  >
    <div className="h-6 w-6 shrink-0 overflow-hidden rounded-full">
      <EntityImage
        logoURIs={{
          png: amount.currency.coinImageUrl,
        }}
        name={amount.currency.coinDenom}
        symbol={amount.currency.coinDenom}
        height={24}
        width={24}
      />
    </div>
    <span>{formatPretty(amount, { maxDecimals: 2 })}</span>
  </div>
);
