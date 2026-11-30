import { WalletStatus } from "@cosmos-kit/core";
import { DEFAULT_VS_CURRENCY, getAsset } from "@osmosis-labs/server";
import type { TxFeMemoFlags } from "@osmosis-labs/tx";
import { QuoteDirection } from "@osmosis-labs/tx";
import { Dec, PricePretty, RatePretty } from "@osmosis-labs/unit";
import { InsufficientBalanceForFeeError, isNil } from "@osmosis-labs/utils";
import classNames from "classnames";
import { parseAsBoolean, useQueryState } from "nuqs";
import {
  FunctionComponent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useMeasure, useMount } from "react-use";

import { isOverspendErrorMessage } from "~/components/alert/prettify";
import { Icon } from "~/components/assets";
import {
  AssetFieldset,
  AssetFieldsetFooter,
  AssetFieldsetHeader,
  AssetFieldsetHeaderBalance,
  AssetFieldsetHeaderLabel,
  AssetFieldsetInput,
  AssetFieldsetTokenSelector,
} from "~/components/complex/asset-fieldset";
import { tError } from "~/components/localization";
import { priceImpactLoss } from "~/components/loss-acknowledgement";
import { USDC_BASE_DENOM } from "~/components/place-limit-tool/defaults";
import {
  AmountPresetFraction,
  AmountPresetRow,
} from "~/components/swap-tool/amount-preset-row";
import { TradeDetails } from "~/components/swap-tool/trade-details";
import { getShouldHideSlippage } from "~/components/swap-tool/utils";
import { GenericDisclaimer } from "~/components/tooltip/generic-disclaimer";
import { Button } from "~/components/ui/button";
import { OsmosisChainInfo } from "~/config/chain";
import { ClientAssetLists as AssetLists } from "~/config/generated/client-asset-lists";
import { HighPriceImpactGate } from "~/config/trade-warnings";
import {
  useDisclosure,
  useFeatureFlags,
  useOneClickTradingSession,
  useTranslation,
  useWalletSelect,
  useWindowSize,
} from "~/hooks";
import { useAmountWithSlippage, useSwap } from "~/hooks/use-swap";
import {
  useSwapSlippage,
  useSwapSlippageConfig,
} from "~/hooks/use-swap-slippage";
import { useWallet } from "~/hooks/use-wallet";
import { AddFundsModal } from "~/modals/add-funds";
import { ReviewOrder } from "~/modals/review-order";
import { TokenSelectModalLimit } from "~/modals/token-select-modal-limit";
import { formatPretty, getPriceExtendedFormatOptions } from "~/utils/formatter";
import { trimPlaceholderZeros } from "~/utils/number";

export interface SwapToolProps {
  fixedWidth?: boolean;
  useOtherCurrencies: boolean | undefined;
  useQueryParams: boolean | undefined;
  onRequestModalClose?: () => void;
  swapButton?: React.ReactElement;
  initialSendTokenDenom?: string;
  initialOutTokenDenom?: string;
  forceSwapInPoolId?: string;
  onSwapSuccess?: (params: {
    sendTokenDenom: string;
    outTokenDenom: string;
  }) => void;
  /** Called with the selected from and to minimal denoms whenever they change. */
  onPairChange?: (pair: { base: string; quote: string }) => void;
}

const LOW_LIQUIDITY_WARNING_THRESHOLD = new Dec(3000);

export const SwapTool: FunctionComponent<SwapToolProps> = memo(
  ({
    useOtherCurrencies,
    useQueryParams,
    onRequestModalClose,
    swapButton,
    initialSendTokenDenom,
    initialOutTokenDenom,
    forceSwapInPoolId,
    onSwapSuccess,
    onPairChange,
  }) => {
    const { t } = useTranslation();
    const { chainId } = OsmosisChainInfo;
    const { isMobile } = useWindowSize();
    const { isLoading: isWalletLoading, onOpenWalletSelect } =
      useWalletSelect();
    const featureFlags = useFeatureFlags();
    const { isOneClickTradingEnabled } = useOneClickTradingSession();
    const [isSendingTx, setIsSendingTx] = useState(false);
    const [quoteType, setQuoteType] = useState<QuoteDirection>("out-given-in");
    // auto focus from amount on token switch
    const fromAmountInputEl = useRef<HTMLInputElement | null>(null);
    const toAmountInputEl = useRef<HTMLInputElement | null>(null);

    const [type, setType] = useQueryState("type");

    useMount(() => {
      // Clearing an absent param still makes nuqs replace the route, which
      // cancels a navigation the user started while the swap tool mounted.
      if (type !== null) setType(null);
    });

    // Only once the flags have loaded: while they load `inGivenOut` is undefined, and
    // an amount typed into the output field must not be turned into an input amount.
    const inGivenOutOff =
      featureFlags._isInitialized && !featureFlags.inGivenOut;
    useEffect(() => {
      if (inGivenOutOff && quoteType === "in-given-out") {
        setQuoteType("out-given-in");
        fromAmountInputEl.current?.focus();
      }
    }, [inGivenOutOff, quoteType]);

    const { address, walletStatus, isWalletConnected } = useWallet(chainId);
    const slippageConfig = useSwapSlippageConfig();

    const swapState = useSwap({
      initialFromDenom: initialSendTokenDenom,
      initialToDenom: initialOutTokenDenom,
      useOtherCurrencies,
      useQueryParams,
      forceSwapInPoolId,
      maxSlippage: slippageConfig.slippage.toDec(),
      quoteType,
    });

    const selectedFromDenom = swapState.fromAsset?.coinMinimalDenom;
    const selectedToDenom = swapState.toAsset?.coinMinimalDenom;
    useEffect(() => {
      if (selectedFromDenom && selectedToDenom) {
        onPairChange?.({ base: selectedFromDenom, quote: selectedToDenom });
      }
      // Report only when the pair changes, not when the callback identity does.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedFromDenom, selectedToDenom]);

    // review swap modal
    const [showSwapReviewModal, setShowSwapReviewModal] = useState(false);

    const swapSlippage = useSwapSlippage({
      slippageConfig,
      quote: swapState.quote,
      quoteType,
      feeError: swapState.networkFeeError,
      isReviewOpen: showSwapReviewModal,
      // While typing or quoting, swapState.quote is the previous input's quote.
      isQuoteSettled:
        !swapState.isQuoteLoading &&
        !(quoteType === "in-given-out"
          ? swapState.outAmountInput.isTyping
          : swapState.inAmountInput.isTyping),
    });
    const { resetForReview } = swapSlippage;
    const closeReview = useCallback(() => {
      setShowSwapReviewModal(false);
      resetForReview();
    }, [resetForReview]);

    if (
      swapState.fromAsset?.coinMinimalDenom ===
      swapState.toAsset?.coinMinimalDenom
    ) {
      if (swapState.toAsset?.coinMinimalDenom === "uosmo") {
        swapState.setToAssetDenom(USDC_BASE_DENOM);
      } else {
        swapState.setToAssetDenom("uosmo");
      }
    }

    const outputDifference = useMemo(() => {
      // Without a price impact from SQS, only the fiat comparison below can
      // say anything; the fee alone would read as a real difference.
      if (
        quoteType === "in-given-out" &&
        !swapState.quote?.priceImpactUnknown
      ) {
        // priceImpactTokenOut is (effectivePrice / spotPrice) - 1, negative
        // for an adverse trade, and excludes the swap fee. Negate the impact
        // and add the fee so the figure matches the exact-in fiat branch
        // below, whose output amount is already net of fees.
        return new RatePretty(
          (swapState.quote?.priceImpactTokenOut?.toDec() ?? new Dec(0))
            .neg()
            .add(swapState.quote?.swapFee?.toDec() ?? new Dec(0))
        );
      }
      // Without a fiat value on both sides the difference is unknown, not
      // zero: return undefined so neither the swap tool nor the review shows
      // a figure for it. An unpriced output arrives as a zero fiat value
      // (see tokenOutFiatValue in use-swap), so zero counts as missing too.
      const inFiat = swapState.inAmountInput?.fiatValue?.toDec();
      const outFiat = swapState.tokenOutFiatValue?.toDec();
      if (!inFiat?.isPositive() || !outFiat?.isPositive()) return undefined;
      return new RatePretty(inFiat.sub(outFiat).quo(inFiat));
    }, [
      quoteType,
      swapState.inAmountInput?.fiatValue,
      swapState.tokenOutFiatValue,
      swapState.quote?.priceImpactTokenOut,
      swapState.quote?.priceImpactUnknown,
      swapState.quote?.swapFee,
    ]);

    const showOutputDifferenceWarning =
      outputDifference?.toDec().abs().gt(new Dec(0.05)) ?? false;

    const quotedPriceImpact = swapState.quote?.priceImpactTokenOut;

    // Same constant and same comparison as the acknowledgement gate in the
    // review modal, so this button label and that checkbox can never disagree
    // about what counts as high impact — including at the boundary, which the
    // previous `lt(new Dec(-0.05))` form got wrong by one tick.
    const showPriceImpactWarning =
      Boolean(swapState.quote?.priceImpactUnknown) ||
      (quotedPriceImpact
        ? priceImpactLoss(quotedPriceImpact.toDec()).gte(HighPriceImpactGate)
        : false);

    // token select dropdown
    const [showFromTokenSelectModal, setFromTokenSelectDropdownLocal] =
      useState(false);
    const [sellOpen, setSellOpen] = useQueryState(
      "sellOpen",
      parseAsBoolean.withDefault(false)
    );

    const [buyOpen, setBuyOpen] = useQueryState(
      "buyOpen",
      parseAsBoolean.withDefault(false)
    );

    const [showToTokenSelectModal, setToTokenSelectDropdownLocal] =
      useState(false);
    const setOneTokenSelectOpen = useCallback((dropdown: "to" | "from") => {
      if (dropdown === "to") {
        setToTokenSelectDropdownLocal(true);
        setFromTokenSelectDropdownLocal(false);
      } else {
        setFromTokenSelectDropdownLocal(true);
        setToTokenSelectDropdownLocal(false);
      }
    }, []);
    const closeTokenSelectModals = useCallback(() => {
      setFromTokenSelectDropdownLocal(false);
      setToTokenSelectDropdownLocal(false);
      setSellOpen(false);
      setBuyOpen(false);
    }, [setBuyOpen, setSellOpen]);

    const resetSlippage = swapSlippage.reset;

    const { amountWithSlippage, fiatAmountWithSlippage } =
      useAmountWithSlippage({
        swapState,
        slippageConfig,
        quoteType,
      });

    // user action
    const sendSwapTx = useCallback(
      (opts?: { warnFlags?: TxFeMemoFlags }) => {
        if (!swapState.inAmountInput.amount) return;

        setIsSendingTx(true);
        swapState
          .sendTradeTokenInTx(opts?.warnFlags)
          .then(() => {
            if (swapState.toAsset && swapState.fromAsset) {
              onSwapSuccess?.({
                outTokenDenom: swapState.toAsset.coinMinimalDenom,
                sendTokenDenom: swapState.fromAsset.coinMinimalDenom,
              });
            }

            resetSlippage();
          })
          .catch((error) => {
            console.error("swap failed", error);
          })
          .finally(() => {
            setIsSendingTx(false);
            onRequestModalClose?.();
            closeReview();
          });
      },
      [
        swapState,
        resetSlippage,
        onSwapSuccess,
        onRequestModalClose,
        closeReview,
      ]
    );

    const isSwapToolLoading =
      isWalletLoading ||
      swapState.isQuoteLoading ||
      swapState.isLoadingNetworkFee ||
      swapState.isLoadingOneClickMessages;

    const hasInsufficientFeeTokens =
      swapState.networkFeeError instanceof InsufficientBalanceForFeeError;

    let buttonText: string;
    if (swapState.error) {
      buttonText = t(...tError(swapState.error));
    } else if (hasInsufficientFeeTokens) {
      // Surface the fee-token shortage even when there's also a price-impact
      // warning — the user can't proceed regardless, and "Swap anyway" would
      // be misleading for a fee-balance issue.
      buttonText = t("errors.insufficientFeeTokens.buttonLabel");
    } else if (showPriceImpactWarning) {
      buttonText = t("swap.buttonError");
    } else if (
      !!swapState.networkFeeError &&
      swapState.isSlippageOverBalance &&
      swapState.networkFeeError.message.includes("insufficient funds")
    ) {
      buttonText = t("swap.slippageOverBalance");
    } else {
      buttonText = t("swap.button");
    }

    const isLoadingMaxButton =
      featureFlags.swapToolSimulateFee &&
      !isNil(address) &&
      !swapState.inAmountInput.hasErrorWithCurrentBalanceQuote &&
      !swapState.inAmountInput?.balance?.toDec().isZero() &&
      swapState.inAmountInput.isLoadingCurrentBalanceNetworkFee;

    const onSelectAmountPreset = useCallback(
      (fraction: AmountPresetFraction) => {
        if (quoteType !== "out-given-in") {
          setQuoteType("out-given-in");
        }
        swapState.inAmountInput.setFraction(fraction);
        fromAmountInputEl.current?.focus();
      },
      [quoteType, setQuoteType, swapState.inAmountInput]
    );

    const isConfirmationDisabled =
      isSendingTx ||
      isWalletLoading ||
      (walletStatus === WalletStatus.Connected &&
        ((quoteType === "out-given-in" && swapState.inAmountInput.isEmpty) ||
          (quoteType === "in-given-out" && swapState.outAmountInput.isEmpty) ||
          !Boolean(swapState.quote) ||
          isSwapToolLoading ||
          Boolean(swapState.error) ||
          Boolean(
            swapState.networkFeeError &&
            /**
             * We can increase spend limit from the review order modal
             * so the decision to disable the button should be made there
             */
            !isOverspendErrorMessage({
              message: swapState.networkFeeError.message,
            })
          )));

    const showTokenSelectRecommendedTokens = isNil(forceSwapInPoolId);

    const {
      isOpen: isAddFundsModalOpen,
      onClose: closeAddFundsModal,
      onOpen: openAddFundsModal,
    } = useDisclosure();

    const displayedOutputDifference = outputDifference
      ?.toDec()
      .abs()
      .mul(new Dec(100))
      .toString(4);

    const { shouldDisplayLowLiquidityWarning, tokenWithLowLiquidity } =
      useMemo(() => {
        if (!swapState.quote?.tokens) {
          return {
            shouldDisplayLowLiquidityWarning: false,
            tokenWithLowLiquidity: undefined,
          };
        }

        const tokenWithLowLiquidity = swapState.quote.tokens.find((token) => {
          return new Dec(token.liquidity_cap).lte(
            LOW_LIQUIDITY_WARNING_THRESHOLD
          );
        });

        if (!tokenWithLowLiquidity) {
          return {
            shouldDisplayLowLiquidityWarning: false,
            tokenWithLowLiquidity: undefined,
          };
        }

        const { coinDenom } = getAsset({
          anyDenom: tokenWithLowLiquidity.denom,
          assetLists: AssetLists,
        });

        return {
          shouldDisplayLowLiquidityWarning: true,
          tokenWithLowLiquidity: coinDenom,
        };
      }, [swapState.quote]);

    const [containerRef, { width }] = useMeasure<HTMLDivElement>();

    return (
      <>
        <div ref={containerRef} className="relative flex flex-col">
          <div className="flex flex-col gap-3">
            <div className="relative flex flex-col">
              <AssetFieldset>
                <AssetFieldsetHeader>
                  <AssetFieldsetHeaderLabel>
                    <span className="body2 py-1.5 text-osmoverse-300">
                      From
                    </span>
                  </AssetFieldsetHeaderLabel>
                  <AssetFieldsetHeaderBalance
                    availableBalance={
                      swapState.inAmountInput.balance &&
                      formatPretty(
                        swapState.inAmountInput.balance.toDec(),
                        swapState.inAmountInput.balance.toDec().gt(new Dec(0))
                          ? {
                              minimumSignificantDigits: 6,
                              maximumSignificantDigits: 6,
                              maxDecimals: 10,
                              notation: "standard",
                            }
                          : undefined
                      )
                    }
                    showAddFundsButton={
                      !isWalletConnected ||
                      (swapState.inAmountInput.balance &&
                        swapState.inAmountInput.balance.toDec().isZero())
                    }
                    openAddFundsModal={openAddFundsModal}
                  />
                </AssetFieldsetHeader>
                {isWalletConnected &&
                  swapState.inAmountInput.balance &&
                  !swapState.inAmountInput.balance.toDec().isZero() && (
                    <div className="flex justify-end">
                      <AmountPresetRow
                        onSelect={onSelectAmountPreset}
                        activeFraction={swapState.inAmountInput.fraction}
                        isDisabled={false}
                        isMaxDisabled={
                          swapState.inAmountInput.notEnoughBalanceForMax
                        }
                        isLoadingMax={isLoadingMaxButton}
                      />
                    </div>
                  )}
                <div className="flex items-center justify-between py-3">
                  <AssetFieldsetInput
                    ref={fromAmountInputEl}
                    inputValue={
                      quoteType === "in-given-out" &&
                      swapState.inAmountInput.amount
                        ? trimPlaceholderZeros(
                            formatPretty(
                              swapState.inAmountInput.amount?.toDec(),
                              {
                                minimumSignificantDigits: 6,
                                maximumSignificantDigits: 6,
                                maxDecimals: 10,
                                notation: "standard",
                              }
                            )
                          ).replace(/,/g, "")
                        : swapState.inAmountInput.inputAmount
                    }
                    onInputChange={(e) => {
                      e.preventDefault();

                      if (quoteType !== "out-given-in") {
                        setQuoteType("out-given-in");
                      }
                      if (e.target.value.length <= (isMobile ? 19 : 26)) {
                        swapState.inAmountInput.setAmount(e.target.value);
                      }

                      if (e.target.value.length === 0) {
                        swapState.outAmountInput.setAmount("");
                      }

                      resetSlippage();
                    }}
                    data-testid="trade-input-swap"
                    wrapperClassNames={classNames({
                      "opacity-50":
                        quoteType === "in-given-out" && isSwapToolLoading,
                    })}
                  />
                  <AssetFieldsetTokenSelector
                    selectedCoinDenom={swapState.fromAsset?.coinDenom}
                    selectedCoinImageUrl={swapState.fromAsset?.coinImageUrl}
                    isModalExternal
                    onSelectorClick={() =>
                      showTokenSelectRecommendedTokens &&
                      setOneTokenSelectOpen("from")
                    }
                    isLoadingSelectAssets={swapState.isLoadingSelectAssets}
                    data-testid="token-in"
                  />
                </div>
                <AssetFieldsetFooter>
                  <span
                    className={classNames(
                      "body2 h-5 text-osmoverse-300 transition-all",
                      {
                        "!text-osmoverse-600":
                          !swapState.inAmountInput?.fiatValue,
                      }
                    )}
                  >
                    {formatPretty(
                      swapState.inAmountInput?.fiatValue ??
                        new PricePretty(DEFAULT_VS_CURRENCY, new Dec(0)),
                      swapState.inAmountInput?.fiatValue?.toDec() && {
                        ...getPriceExtendedFormatOptions(
                          swapState.inAmountInput?.fiatValue?.toDec()
                        ),
                      }
                    )}
                  </span>
                </AssetFieldsetFooter>
              </AssetFieldset>
              <div className="relative flex w-full">
                <div
                  className="absolute top-0 h-0.5 -translate-x-5 bg-[#3C356D4A]"
                  style={{ width: width + 40 }}
                />
                <button
                  className="group absolute top-1/2 left-1/2 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-solid border-[#3C356D4A] bg-osmoverse-900"
                  onClick={() => {
                    const inAmount = swapState.inAmountInput.inputAmount;
                    const outAmount = swapState.outAmountInput.inputAmount;

                    swapState.switchAssets();
                    resetSlippage();

                    if (quoteType === "out-given-in") {
                      if (featureFlags.inGivenOut) {
                        setQuoteType("in-given-out");
                        swapState.outAmountInput.setAmount(inAmount);
                      } else {
                        swapState.inAmountInput.setAmount(outAmount);
                      }
                    } else {
                      setQuoteType("out-given-in");
                      swapState.inAmountInput.setAmount(outAmount);
                    }
                  }}
                >
                  <Icon
                    id="switch"
                    className="h-6 w-6 text-wosmongton-200 transition-transform group-hover:rotate-180"
                  />
                </button>
              </div>
              <AssetFieldset>
                <AssetFieldsetHeader>
                  <AssetFieldsetHeaderLabel>
                    <span className="body2 py-1.5 text-osmoverse-300">
                      {t("assets.transfer.to")}
                    </span>
                  </AssetFieldsetHeaderLabel>
                </AssetFieldsetHeader>
                <div className="flex items-center justify-between py-3">
                  <AssetFieldsetInput
                    ref={toAmountInputEl}
                    wrapperClassNames={classNames({
                      "opacity-50":
                        quoteType === "out-given-in" && isSwapToolLoading,
                    })}
                    inputValue={
                      quoteType === "out-given-in" &&
                      swapState.outAmountInput.amount
                        ? trimPlaceholderZeros(
                            formatPretty(
                              swapState.outAmountInput.amount?.toDec(),
                              {
                                minimumSignificantDigits: 6,
                                maximumSignificantDigits: 6,
                                maxDecimals: 10,
                                notation: "standard",
                              }
                            )
                          ).replace(/,/g, "")
                        : swapState.outAmountInput.inputAmount
                    }
                    onInputChange={(e) => {
                      e.preventDefault();

                      if (quoteType !== "in-given-out")
                        setQuoteType("in-given-out");
                      if (e.target.value.length <= (isMobile ? 19 : 26)) {
                        swapState.outAmountInput.setAmount(e.target.value);
                      }

                      if (e.target.value.length === 0) {
                        swapState.inAmountInput.setAmount("");
                      }

                      resetSlippage();
                    }}
                    disabled={!featureFlags.inGivenOut}
                  />
                  <AssetFieldsetTokenSelector
                    selectedCoinDenom={swapState.toAsset?.coinDenom}
                    selectedCoinImageUrl={swapState.toAsset?.coinImageUrl}
                    isModalExternal
                    onSelectorClick={() =>
                      showTokenSelectRecommendedTokens &&
                      setOneTokenSelectOpen("to")
                    }
                    isLoadingSelectAssets={swapState.isLoadingSelectAssets}
                    data-testid="token-out"
                  />
                </div>
                <AssetFieldsetFooter>
                  <div
                    className={classNames(
                      "body2 flex h-5 text-osmoverse-300 transition-all",
                      {
                        "!text-osmoverse-600": swapState.tokenOutFiatValue
                          ?.toDec()
                          .isZero(),
                      }
                    )}
                  >
                    {swapState.tokenOutFiatValue ? (
                      <>
                        <span>
                          {formatPretty(
                            swapState.tokenOutFiatValue,
                            swapState.tokenOutFiatValue?.toDec().gt(new Dec(0))
                              ? {
                                  ...getPriceExtendedFormatOptions(
                                    swapState.tokenOutFiatValue.toDec()
                                  ),
                                }
                              : undefined
                          )}
                        </span>
                        <span
                          className={classNames(
                            "opacity-0 transition-opacity",
                            {
                              "opacity-100": swapState.tokenOutFiatValue
                                ?.toDec()
                                .gt(new Dec(0)),
                              "text-rust-400": showOutputDifferenceWarning,
                              "text-osmoverse-600":
                                !showOutputDifferenceWarning,
                              hidden: getShouldHideSlippage(outputDifference),
                            }
                          )}
                        >
                          <GenericDisclaimer
                            title={t("tradeDetails.outputDifference.header")}
                            body={t("tradeDetails.outputDifference.content")}
                            childWrapperClassName="ml-1"
                          >{`(${
                            outputDifference?.toDec().isNegative() ? "+" : "-"
                          }${displayedOutputDifference}%)`}</GenericDisclaimer>
                        </span>
                      </>
                    ) : (
                      ""
                    )}
                  </div>
                </AssetFieldsetFooter>
              </AssetFieldset>
              {/*
                Suppress the non-blocking low-liquidity advisory while the
                blocking fee-shortage warning (below) is showing -- the user
                can't proceed regardless of slippage until they fund a fee
                token, and stacking two visually identical rust-bordered
                warnings just competes for attention with the actionable one.
              */}
              {!hasInsufficientFeeTokens &&
                shouldDisplayLowLiquidityWarning &&
                tokenWithLowLiquidity && (
                  <div className="flex gap-3 border border-osmoverse-700 p-4 rounded-2xl mb-3">
                    <Icon
                      id="alert-triangle"
                      width={20}
                      height={20}
                      className="text-rust-600 min-w-[20px] mt-1"
                    />
                    <div className="flex flex-col gap-1">
                      <span className="body2 text-base text-rust-500">
                        {t("lowLiquidityAlert.title")}
                      </span>
                      <span className="subtitle2 text-osmoverse-400">
                        {t("lowLiquidityAlert.description", {
                          tokenWithLowLiquidity,
                        })}
                      </span>
                    </div>
                  </div>
                )}
              {hasInsufficientFeeTokens && (
                <div className="flex gap-3 border border-osmoverse-700 p-4 rounded-2xl mb-3">
                  <Icon
                    id="alert-triangle"
                    width={20}
                    height={20}
                    className="text-rust-600 min-w-[20px] mt-1"
                  />
                  <div className="flex flex-col gap-1">
                    <span className="body2 text-base text-rust-500">
                      {t("errors.insufficientFeeTokens.title")}
                    </span>
                    <span className="subtitle2 text-osmoverse-400">
                      {t("errors.insufficientFeeTokens.body")}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
          {swapButton ?? (
            <div className="flex w-full pb-3">
              <Button
                disabled={
                  isSendingTx ||
                  isWalletLoading ||
                  (walletStatus === WalletStatus.Connected &&
                    (swapState.inAmountInput.isEmpty ||
                      !Boolean(swapState.quote) ||
                      isSwapToolLoading ||
                      Boolean(swapState.error) ||
                      // Fee-token shortage must hard-disable independently of
                      // the overspend-limit short-circuit below: when 1CT is
                      // active and a swap exceeds the spend limit we still
                      // *let* the user click through (overspend triggers a
                      // re-auth flow), but a wallet with no usable fee token
                      // can't sign anything regardless, so the button must
                      // stay disabled to match its "Insufficient fee balance"
                      // label.
                      hasInsufficientFeeTokens ||
                      (Boolean(swapState.networkFeeError) &&
                        !swapState.hasOverSpendLimitError)))
                }
                isLoading={
                  /**
                   * While 1-Click is enabled, display a loading spinner when simulation
                   * is in progress since we don't have a wallet to compute the fee for
                   * us. We need the network fee to be calculated before we can proceed
                   * with the trade.
                   */
                  isOneClickTradingEnabled &&
                  swapState.isLoadingNetworkFee &&
                  !swapState.inAmountInput.isEmpty
                }
                loadingText={buttonText}
                onClick={() => {
                  if (walletStatus !== WalletStatus.Connected) {
                    return onOpenWalletSelect({
                      walletOptions: [
                        { walletType: "cosmos", chainId: chainId },
                      ],
                    });
                  }

                  setShowSwapReviewModal(true);
                }}
                className="w-full"
                data-testid="trade-button-swap"
              >
                <h6>
                  {walletStatus === WalletStatus.Connected
                    ? buttonText
                    : t("connectWallet")}
                </h6>
              </Button>
            </div>
          )}
          <TradeDetails
            type="market"
            swapState={swapState}
            slippageConfig={slippageConfig}
          />
        </div>
        <TokenSelectModalLimit
          headerTitle={t("limitOrders.selectAnAssetTo.sell")}
          isOpen={showFromTokenSelectModal || sellOpen}
          onClose={closeTokenSelectModals}
          selectableAssets={swapState.selectableAssets}
          onSelect={useCallback(
            (tokenDenom: string) => {
              // If the selected token is the same as the current "to" token, switch the assets
              if (tokenDenom === swapState.toAsset?.coinMinimalDenom) {
                swapState.switchAssets();
              } else {
                swapState.setFromAssetDenom(tokenDenom);
              }
              resetSlippage();

              closeTokenSelectModals();
              fromAmountInputEl.current?.focus();
            },
            [swapState, closeTokenSelectModals, resetSlippage]
          )}
          showRecommendedTokens={showTokenSelectRecommendedTokens}
          setAssetQueryInput={swapState.setAssetsQueryInput}
          assetQueryInput={swapState.assetsQueryInput}
          fetchNextPageAssets={swapState.fetchNextPageAssets}
          hasNextPageAssets={swapState.hasNextPageAssets}
          isFetchingNextPageAssets={swapState.isFetchingNextPageAssets}
          isLoadingSelectAssets={swapState.isLoadingSelectAssets}
        />
        <TokenSelectModalLimit
          headerTitle={t("limitOrders.selectAnAssetTo.buy")}
          isOpen={showToTokenSelectModal || buyOpen}
          onClose={closeTokenSelectModals}
          selectableAssets={swapState.selectableAssets}
          onSelect={useCallback(
            (tokenDenom: string) => {
              // If the selected token is the same as the current "from" token, switch the assets
              if (tokenDenom === swapState.fromAsset?.coinMinimalDenom) {
                swapState.switchAssets();
              } else {
                swapState.setToAssetDenom(tokenDenom);
              }
              resetSlippage();

              closeTokenSelectModals();
            },
            [swapState, closeTokenSelectModals, resetSlippage]
          )}
          showRecommendedTokens={showTokenSelectRecommendedTokens}
          setAssetQueryInput={swapState.setAssetsQueryInput}
          assetQueryInput={swapState.assetsQueryInput}
          fetchNextPageAssets={swapState.fetchNextPageAssets}
          hasNextPageAssets={swapState.hasNextPageAssets}
          isFetchingNextPageAssets={swapState.isFetchingNextPageAssets}
          isLoadingSelectAssets={swapState.isLoadingSelectAssets}
        />
        <ReviewOrder
          title={t("limitOrders.reviewTrade")}
          isOpen={showSwapReviewModal}
          onClose={closeReview}
          orderType="market"
          confirmAction={sendSwapTx}
          isConfirmationDisabled={isConfirmationDisabled}
          isAwaitingSignature={isSendingTx}
          slippageConfig={slippageConfig}
          amountWithSlippage={amountWithSlippage}
          fiatAmountWithSlippage={fiatAmountWithSlippage}
          outputDifference={outputDifference}
          showOutputDifferenceWarning={showOutputDifferenceWarning}
          fromAsset={swapState.fromAsset}
          toAsset={swapState.toAsset}
          inAmountToken={swapState.inAmountInput.amount}
          inAmountFiat={swapState.inAmountInput.fiatValue}
          expectedOutput={swapState.quote?.amountOut}
          expectedOutputFiat={swapState.tokenOutFiatValue}
          gasAmount={swapState.networkFee?.gasUsdValueToPay}
          isGasLoading={swapState.isLoadingNetworkFee}
          gasError={swapState.networkFeeError}
          overspendErrorParams={swapState.overspendErrorParams}
          quoteType={swapState.quoteType}
          priceImpactTokenOut={swapState.quote?.priceImpactTokenOut}
          priceImpactUnknown={swapState.quote?.priceImpactUnknown}
          quoteAmount={swapState.quote?.amount.toDec()}
          outAssetPrice={swapState.outAmountInput.price}
          slippageSource={swapSlippage.source}
          slippageLiquidityUnknown={swapSlippage.liquidityUnknown}
          swapFee={swapState.quote?.swapFee}
          swapFeeFiat={swapState.tokenInFeeAmountFiatValue}
        />
        <AddFundsModal
          isOpen={isAddFundsModalOpen}
          onRequestClose={() => {
            closeAddFundsModal();
            onRequestModalClose?.();
          }}
          from="swap"
          fromAsset={swapState.fromAsset}
          setFromAssetDenom={swapState.setFromAssetDenom}
          setToAssetDenom={swapState.setToAssetDenom}
          standalone={!showTokenSelectRecommendedTokens}
        />
      </>
    );
  }
);
