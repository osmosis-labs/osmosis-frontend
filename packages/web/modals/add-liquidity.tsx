import type { ConcentratedPoolRawResponse } from "@osmosis-labs/types";
import { NotInitializedError } from "@osmosis-labs/utils";
import { useQuery } from "@tanstack/react-query";
import { FunctionComponent, memo, useState } from "react";

import { AddConcLiquidity } from "~/components/complex/add-conc-liquidity";
import { AddLiquidity } from "~/components/complex/add-liquidity";
import { AddInitialLiquidity } from "~/components/complex/pool/create/cl/add-initial-liquidity";
import { SelectionToken } from "~/components/complex/pool/create/cl-pool";
import type { PoolType } from "~/components/complex/pools-table";
import { Spinner } from "~/components/loaders";
import { tError } from "~/components/localization";
import { useLossAcknowledgement } from "~/components/loss-acknowledgement/use-loss-acknowledgement";
import { OsmosisChainInfo } from "~/config/chain";
import { HighSlippageToleranceGate } from "~/config/trade-warnings";
import {
  useAddConcentratedLiquidityConfig,
  useAddLiquidityConfig,
  useConnectWalletModalRedirect,
  useTranslation,
  useWindowSize,
} from "~/hooks";
import { useWallet } from "~/hooks/use-wallet";
import { ModalBase, ModalBaseProps, ModalCloseButton } from "~/modals/base";
import { useTRPC } from "~/utils/trpc";

import { SuperfluidValidatorModal } from "./superfluid-validator";

export const AddLiquidityModal: FunctionComponent<
  {
    poolId: string;
    /**
     * Known pool type, when the caller already has it (e.g. from the pools
     * table row). Lets the modal render the correct add-liquidity UI
     * immediately instead of briefly flashing the share-pool UI while the
     * pool query resolves.
     */
    poolType?: PoolType;
    onAddLiquidity?: (result: Promise<void>) => void;
  } & ModalBaseProps
> = memo((props) => {
  const api = useTRPC();
  const { poolId } = props;
  const { t } = useTranslation();

  const { chainId } = OsmosisChainInfo;
  const { wallet, txTypeInProgress } = useWallet(chainId);
  const isSendingMsg = !wallet || txTypeInProgress !== "";
  const { isMobile } = useWindowSize();

  const { config: addLiquidityConfig, addLiquidity } = useAddLiquidityConfig(
    chainId,
    poolId
  );

  const [showSuperfluidValidatorModal, setShowSuperfluidValidatorModal] =
    useState(false);

  const {
    config: addConliqConfig,
    addLiquidity: addConLiquidity,
    zapInLiquidity,
    zapQuote,
    zapSlippageConfig,
    zapMinReceived,
    zapSlippageSource,
    zapSlippageLiquidityUnknown,
    zapValueIn,
    zapValueOut,
    zapTotalCostPercent,
    zapHighCost,
    zapImpactPending,
    zapImpactUnavailable,
  } = useAddConcentratedLiquidityConfig(chainId, poolId);

  // High total-cost acknowledgement for the single-asset zap-in, on the
  // shared frozen-basis model: the identity is the trade the user set (swap
  // direction, entered amount, tick range), so editing any of them re-arms the
  // checkbox; the total cost re-arms it when it worsens past tolerance, and
  // raising the slippage re-arms it too. The derived swap amount is left out:
  // it moves with the pool price on every refetch.
  // The same tolerance gate as the swap review: a high slippage tolerance
  // needs the tick too, whatever the total cost.
  const zapSlippageHigh = zapSlippageConfig.slippage
    .toDec()
    .gte(HighSlippageToleranceGate);
  const zapCostIdentity = `${
    addConliqConfig.requiredSwap?.tokenInCurrency.coinMinimalDenom ?? ""
  }>${addConliqConfig.requiredSwap?.tokenOutCurrency.coinMinimalDenom ?? ""}:${
    addConliqConfig.requiredSwap?.inputAmount.toString() ?? ""
  }:${addConliqConfig.tickRange[0].toString()}:${addConliqConfig.tickRange[1].toString()}`;
  const {
    hasAcknowledgedLoss: zapCostAcknowledged,
    setLossAcknowledged: setZapCostAcknowledged,
    warningNeedsAcknowledgement: zapCostNeedsAcknowledgement,
  } = useLossAcknowledgement(
    zapTotalCostPercent
      ? {
          identityKey: zapCostIdentity,
          slippage: zapSlippageConfig.slippage.toDec(),
          priceImpact: zapTotalCostPercent.toDec(),
          warnSlippage: zapSlippageHigh,
          warnPriceImpact: zapHighCost,
        }
      : undefined
  );

  // initialize pool data stores once root pool store is loaded
  const { data: pool, isLoading: isPoolLoading } = useQuery(
    api.local.pools.getPool.queryOptions({ poolId })
  );

  // Prefer the caller-provided type so we can pick the correct UI synchronously;
  // fall back to the fetched pool type for callers that only pass an id. Callers
  // that omit poolType still render correctly (loading -> correct UI, never a
  // weighted flash) via the guards below; passing it only skips the brief fetch.
  // TODO(follow-up PR): the remaining id-only callers — pool-detail
  // (components/pool-detail/share.tsx, pool-detail/concentrated.tsx) and the
  // create-pool "use existing pool" flow (pages/pools.tsx -> CreatePoolModal
  // onUseExistingPool, where the duplicate-pool callout already has the type) —
  // could pass `poolType` to skip the refetch. Left out here to keep the
  // footprint small (threading the type through several create-pool components).
  const resolvedPoolType = props.poolType ?? pool?.type;
  const isConcentrated = resolvedPoolType === "concentrated";

  const config = isConcentrated ? addConliqConfig : addLiquidityConfig;

  // In single-asset mode, block submission until the swap quote is ready
  // (unless the range is one-sided and no swap is needed). Also block on a
  // quote error: a failed refetch can leave a stale held quote that would
  // otherwise be broadcast.
  const zapNotReady =
    isConcentrated &&
    addConliqConfig.singleAssetMode &&
    Boolean(addConliqConfig.requiredSwap?.needsSwap) &&
    (zapQuote.isLoading ||
      !zapQuote.quote ||
      // Held quote for a previous swap amount: its route amounts don't match
      // the current split.
      zapQuote.isRefreshing ||
      zapQuote.isError ||
      Boolean(zapQuote.routerError) ||
      // The swap routes through this pool and the depth data for the
      // conservative (marginal) impact hasn't loaded: block until the gate
      // can be evaluated on the overstated figure, never the average fill.
      zapImpactPending);

  // Block an empty or sub-precision/dust single-asset amount (an amount that
  // rounds to zero micro units, or whose swap rounds to zero on a two-sided
  // range) — it can't produce a valid position.
  const zapInputInvalid =
    isConcentrated &&
    addConliqConfig.singleAssetMode &&
    (addConliqConfig.singleAssetInputState === "empty" ||
      addConliqConfig.singleAssetInputState === "too-small");

  const { showModalBase, accountActionButton } = useConnectWalletModalRedirect(
    {
      disabled:
        config.error !== undefined ||
        isSendingMsg ||
        zapNotReady ||
        zapInputInvalid ||
        zapCostNeedsAcknowledgement,
      onClick: () => {
        // Single-asset zap-in (CL only): swap + create position in one tx.
        // Superfluid staking is full-range two-asset only, so it never applies
        // here.
        if (isConcentrated && addConliqConfig.singleAssetMode) {
          // Every failure is toasted before the rejection reaches here:
          // broadcast failures by the global tx-event handler, preflight
          // failures by `zapInLiquidity` itself. The catch only consumes the
          // rejection so the modal stays open for a retry instead of closing
          // on an unhandled rejection.
          zapInLiquidity()
            .then(() => props.onRequestClose())
            .catch(console.error);
          return;
        }

        // New CL position: move to next step if superfluid validator selection is needed
        if (isConcentrated && addConliqConfig.shouldBeSuperfluidStaked) {
          setShowSuperfluidValidatorModal(true);
          return;
        }

        const addLiquidityPromise = isConcentrated
          ? addConLiquidity()
          : addLiquidity();
        const addLiquidityResult = addLiquidityPromise.then(() =>
          props.onRequestClose()
        );

        if (!isConcentrated && props.onAddLiquidity) {
          props.onAddLiquidity(addLiquidityResult);
        } else {
          // Broadcast failures are toasted by the tx client; keep the modal open.
          addLiquidityResult.catch(() => {});
        }
      },
      isLoading: config.error && config.error instanceof NotInitializedError,
      children: config.error
        ? t(...tError(config.error))
        : isConcentrated && addConliqConfig.shouldBeSuperfluidStaked
          ? t("addConcentratedLiquidity.buttonCreateAndStake")
          : t("addLiquidity.title"),
    },
    props.onRequestClose
  );

  const loadingModal = (
    <ModalBase {...props} isOpen={props.isOpen && showModalBase}>
      <div className="flex items-center justify-center py-16">
        <Spinner />
      </div>
    </ModalBase>
  );

  const errorModal = (
    <ModalBase {...props} isOpen={props.isOpen && showModalBase}>
      <div className="flex w-full flex-col items-center justify-center py-8">
        <h6 className="mb-2">{t("addLiquidity.title")}</h6>
        <p className="text-body1 font-body1 text-osmoverse-300">
          {t("errors.fallbackText1")}
        </p>
      </div>
    </ModalBase>
  );

  // add concentrated liquidity
  if (isConcentrated) {
    // The concentrated UI needs the full fetched pool data (raw sqrt price,
    // reserve coins). When the type came from the caller, the query may still
    // be resolving, so wait for it without flashing the weighted UI. Once the
    // query settles without a pool (error / not found), surface an error
    // instead of spinning forever.
    if (!pool) return isPoolLoading ? loadingModal : errorModal;

    // Pool state detection based on liquidity
    const poolRaw = pool.raw as ConcentratedPoolRawResponse;
    const currentSqrtPrice = poolRaw?.current_sqrt_price;
    const currentTickLiquidity = poolRaw?.current_tick_liquidity;

    // Check if values are zero (handles both "0" and "0.000000..." strings)
    const isSqrtPriceZero = currentSqrtPrice
      ? parseFloat(currentSqrtPrice) === 0
      : false;
    const isTickLiquidityZero = currentTickLiquidity
      ? parseFloat(currentTickLiquidity) === 0
      : false;

    // Tier 1: Uninitialized Pool - has never been initialized (no first
    // position created). On Osmosis CL, current_sqrt_price only becomes
    // non-zero when the first position is created, so this is a reliable
    // chain-derived signal regardless of whether TVL is known. Avoid relying
    // on hasTVL here so a future regression in the TVL signal cannot route
    // an uninitialized pool into the inactive flow.
    // Note: Inactive pools (positions exist but all out of range) are handled inside AddConcLiquidity component
    const isUninitializedPool = isSqrtPriceZero && isTickLiquidityZero;

    // For uninitialized pools (but NOT inactive pools), show the initial liquidity addition interface
    // Inactive pools already have out-of-range liquidity, so they should use the normal add liquidity flow
    if (isUninitializedPool) {
      const [baseCoin, quoteCoin] = pool.reserveCoins;

      const selectedBase: SelectionToken | undefined = baseCoin?.currency
        ? {
            token: {
              coinDenom: baseCoin.currency.coinDenom,
              coinDecimals: baseCoin.currency.coinDecimals,
              coinMinimalDenom: baseCoin.currency.coinMinimalDenom,
              coinImageUrl: baseCoin.currency.coinImageUrl,
            },
            chainName: "osmosis", // Default to osmosis chain
          }
        : undefined;

      const selectedQuote: SelectionToken | undefined = quoteCoin?.currency
        ? {
            token: {
              coinDenom: quoteCoin.currency.coinDenom,
              coinDecimals: quoteCoin.currency.coinDecimals,
              coinMinimalDenom: quoteCoin.currency.coinMinimalDenom,
              coinImageUrl: quoteCoin.currency.coinImageUrl,
            },
            chainName: "osmosis", // Default to osmosis chain
          }
        : undefined;

      return (
        <ModalBase
          {...props}
          isOpen={props.isOpen && showModalBase}
          hideCloseButton
          className="max-h-[98vh] !max-w-[57.5rem] overflow-auto"
          title={
            isUninitializedPool
              ? t("pools.createSupercharged.addInitialLiquidity", {
                  poolNumber: pool.id,
                })
              : t("addLiquidity.title") + " - Pool " + pool.id
          }
        >
          <AddInitialLiquidity
            selectedBase={selectedBase}
            selectedQuote={selectedQuote}
            poolId={pool.id}
            onClose={props.onRequestClose}
          />
        </ModalBase>
      );
    }

    // For pools with existing liquidity, show the normal interface
    return (
      <>
        {showSuperfluidValidatorModal &&
          addConliqConfig.shouldBeSuperfluidStaked && (
            <SuperfluidValidatorModal
              isOpen={true}
              onRequestClose={() => setShowSuperfluidValidatorModal(false)}
              onSelectValidator={(address) =>
                addConLiquidity(address)
                  .then(() => props.onRequestClose())
                  // Broadcast failures are toasted by the tx client.
                  .catch(() => {})
              }
              ctaLabel={t("addConcentratedLiquidity.buttonCreateAndStake")}
            />
          )}
        <ModalBase
          {...props}
          isOpen={
            props.isOpen && showModalBase && !showSuperfluidValidatorModal
          }
          hideCloseButton
          className="max-h-[98vh] !max-w-[57.5rem] overflow-auto"
        >
          {/* The desktop header shows a "prices shown in" caption where the
              close button would sit, so the button is hidden there and the
              backdrop closes the modal. On mobile the modal fills the screen,
              leaving no backdrop to tap, and the caption is hidden. */}
          {isMobile && <ModalCloseButton onClick={props.onRequestClose} />}
          <AddConcLiquidity
            addLiquidityConfig={addConliqConfig}
            zap={{
              zapQuote,
              zapSlippageConfig,
              zapMinReceived,
              zapSlippageSource,
              zapSlippageLiquidityUnknown,
              zapValueIn,
              zapValueOut,
              zapTotalCostPercent,
              zapHighCost,
              zapImpactUnavailable,
              slippageHigh: zapSlippageHigh,
              costAcknowledged: zapCostAcknowledged,
              onCostAcknowledgedChange: setZapCostAcknowledged,
            }}
            actionButton={accountActionButton}
            onRequestClose={props.onRequestClose}
          />
        </ModalBase>
      </>
    );
  }

  // If we still don't know the pool type at all (no hint from the caller and
  // the query hasn't produced a pool), don't fall through to the share-pool
  // (weighted) UI below — otherwise a concentrated (supercharged) pool flashes
  // the weighted modal before the query resolves. Show loading while the query
  // is in flight, or an error once it has settled without a pool (error /
  // offline / not found).
  if (!resolvedPoolType) {
    return isPoolLoading ? loadingModal : errorModal;
  }

  // add share pool liquidity
  return (
    <ModalBase
      title={t("addLiquidity.title")}
      {...props}
      isOpen={props.isOpen && showModalBase}
    >
      <AddLiquidity
        className="pt-4"
        addLiquidityConfig={addLiquidityConfig}
        actionButton={accountActionButton}
      />
    </ModalBase>
  );
});
