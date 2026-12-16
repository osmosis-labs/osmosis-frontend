import { DEFAULT_VS_CURRENCY } from "@osmosis-labs/server";
import { QuoteDirection } from "@osmosis-labs/tx";
import { Dec, DecUtils, PricePretty } from "@osmosis-labs/unit";
import {
  InsufficientBalanceForFeeError,
  isValidNumericalRawInput,
  normalizeDecimalSeparator,
} from "@osmosis-labs/utils";
import classNames from "classnames";
import { parseAsString, parseAsStringLiteral, useQueryStates } from "nuqs";
import {
  FunctionComponent,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Icon } from "~/components/assets/icon";
import {
  AssetFieldset,
  AssetFieldsetFooter,
  AssetFieldsetHeader,
  AssetFieldsetHeaderBalance,
  AssetFieldsetHeaderLabel,
  AssetFieldsetInput,
  AssetFieldsetTokenSelector,
} from "~/components/complex/asset-fieldset";
import {
  ATOM_BASE_DENOM,
  deferQueryCorrection,
  getAllowedQuoteDenom,
  TRADE_PAIR_QUERY_OPTIONS,
  USDC_BASE_DENOM,
  USDT_BASE_DENOM,
} from "~/components/place-limit-tool/defaults";
import { LimitPriceSelector } from "~/components/place-limit-tool/limit-price-selector";
import {
  AmountPresetFraction,
  AmountPresetRow,
} from "~/components/swap-tool/amount-preset-row";
import { TRADE_TYPES } from "~/components/swap-tool/order-type-selector";
import { PriceSelector } from "~/components/swap-tool/price-selector";
import { TradeDetails } from "~/components/swap-tool/trade-details";
import { getShouldHideSlippage } from "~/components/swap-tool/utils";
import { GenericDisclaimer } from "~/components/tooltip/generic-disclaimer";
import { Button } from "~/components/ui/button";
import { OsmosisChainInfo } from "~/config/chain";
import { DefaultSlippage } from "~/config/swap";
import {
  useDisclosure,
  useFeatureFlags,
  useSlippageConfig,
  useTranslation,
  useWalletSelect,
} from "~/hooks";
import { MIN_ORDER_VALUE, usePlaceLimit } from "~/hooks/limit-orders";
import { useInvalidateOrderbookOrders } from "~/hooks/limit-orders/use-orderbook";
import { mulPrice } from "~/hooks/queries/assets/use-coin-fiat-value";
import {
  useAmountWithSlippage,
  useDynamicSlippageConfig,
} from "~/hooks/use-swap";
import { useWallet } from "~/hooks/use-wallet";
import { AddFundsModal } from "~/modals/add-funds";
import { ReviewOrder } from "~/modals/review-order";
import { formatFiatPrice, formatPretty } from "~/utils/formatter";
import { countDecimals, trimPlaceholderZeros } from "~/utils/number";

interface PlaceLimitToolProps {
  initialBaseDenom?: string;
  initialQuoteDenom?: string;
  onOrderSuccess?: (baseDenom?: string, quoteDenom?: string) => void;
  alwaysExpandedDetails?: boolean;
  externalOrderPrice?: string;
  /** Fixes the pair to the initial base and quote: no token selection. */
  lockPair?: boolean;
  /** Limit orders only: ignores a market type in the URL and runs no market quotes. */
  limitOnly?: boolean;
  /** Called with the selected base and quote minimal denoms whenever they change. */
  onPairChange?: (pair: { base: string; quote: string }) => void;
}

/** Safely converts a raw input string to a Dec value.
 * Returns "0" for empty strings or lone decimals that can't be parsed.
 */
function safeInputToDec(input: string): string {
  const trimmed = input.trim();
  if (trimmed === "" || trimmed === ".") return "0";
  return trimmed;
}

/* Roundes a given number to the given precision
 * i.e. roundUpToDecimal(0.23456, 2) = 0.24
 */
function roundUpToDecimal(value: number, precision: number) {
  const multiplier = Math.pow(10, precision || 0);
  return Math.ceil(value * multiplier) / multiplier;
}

/**
 * Fixes a given string representation of a number to the given decimal count
 * Rounds to the decimal count if rounding is true
 */
const fixDecimalCount = (
  value: string,
  decimalCount = 18,
  rounding = false
) => {
  if (rounding) {
    return roundUpToDecimal(parseFloat(value), decimalCount).toString();
  }
  const split = value.split(".");
  const result =
    split[0] +
    (decimalCount > 0 ? "." + split[1].substring(0, decimalCount) : "");
  return result;
};

/**
 * Transforms a given amount to the given decimal count and handles period inputs
 * Rounds to the decimal count if rounding is true
 */
const transformAmount = (
  value: string,
  decimalCount = 18,
  rounding = false
) => {
  let updatedValue = value;
  if (value.endsWith(".") && value.length === 1) {
    updatedValue = value + "0";
  }

  if (value.startsWith(".")) {
    updatedValue = "0" + value;
  }

  const decimals = countDecimals(updatedValue);
  return decimals > decimalCount
    ? fixDecimalCount(updatedValue, decimalCount, rounding)
    : updatedValue;
};

// Certain errors we do not wish to show on the button
const NON_DISPLAY_ERRORS = [
  "errors.zeroAmount",
  "errors.emptyAmount",
  "limitOrders.priceTooLow",
  "limitOrders.priceTooHigh",
];

export const PlaceLimitTool: FunctionComponent<PlaceLimitToolProps> = memo(
  ({
    initialBaseDenom = ATOM_BASE_DENOM,
    initialQuoteDenom = USDC_BASE_DENOM,
    onOrderSuccess,
    alwaysExpandedDetails = false,
    externalOrderPrice,
    lockPair = false,
    limitOnly = false,
    onPairChange,
  }: PlaceLimitToolProps) => {
    const [quoteType, setQuoteType] = useState<QuoteDirection>("out-given-in");
    const invalidateOrders = useInvalidateOrderbookOrders();
    const { t } = useTranslation();
    const [reviewOpen, setReviewOpen] = useState<boolean>(false);
    const {
      isOpen: isAddFundsModalOpen,
      onClose: closeAddFundsModal,
      onOpen: openAddFundsModal,
    } = useDisclosure();
    const inputRef = useRef<HTMLInputElement>(null);
    const featureFlags = useFeatureFlags();

    const [{ from, quote, tab, type: queryType }, set] = useQueryStates({
      from: parseAsString
        .withDefault(initialBaseDenom)
        .withOptions(TRADE_PAIR_QUERY_OPTIONS),
      quote: parseAsString
        .withDefault(initialQuoteDenom)
        .withOptions(TRADE_PAIR_QUERY_OPTIONS),
      type: parseAsStringLiteral(TRADE_TYPES).withDefault("market"),
      tab: parseAsString,
      to: parseAsString,
    });
    // Limit orders kill switch: with the flag off, only market orders can be
    // placed, even if the URL asks for a limit order. Existing orders stay
    // claimable and cancellable from order history.
    const limitOrdersDisabled =
      featureFlags._isInitialized && !featureFlags.limitOrders;
    // The kill switch wins over a limit-only widget: it then places nothing.
    const type = limitOrdersDisabled
      ? "market"
      : limitOnly
        ? "limit"
        : queryType;

    // The flag can flip while a review is open (flags are re-read every minute),
    // which would turn a reviewed limit order into an unreviewed market order.
    // Close the review so the user must review the new order type.
    useEffect(() => {
      setReviewOpen(false);
    }, [type]);

    const [isSendingTx, setIsSendingTx] = useState(false);

    const [focused, setFocused] = useState<"fiat" | "token">(
      !featureFlags.inGivenOut && tab === "sell" ? "token" : "fiat"
    );

    const [fiatAmount, setFiatAmount] = useState<string>("");
    /** Set when the user switches between the fiat and token fields. */
    const userPickedField = useRef(false);

    // Highlight state for the amount presets in limit-buy. Unlike market and
    // limit-sell (which drive a `useAmountInput` whose own `fraction` tracks
    // the active preset), limit-buy computes the spend amount imperatively via
    // `setAmountSafe`, so the active fraction has to be tracked here and
    // cleared whenever the user edits the amount manually.
    const [limitBuyFraction, setLimitBuyFraction] = useState<number | null>(
      null
    );

    const setBase = useCallback((base: string) => set({ from: base }), [set]);

    // A locked pair ignores any pair left in the URL by another page.
    useEffect(() => {
      if (
        lockPair &&
        (from !== initialBaseDenom || quote !== initialQuoteDenom)
      ) {
        return deferQueryCorrection(() =>
          set({ from: initialBaseDenom, quote: initialQuoteDenom })
        );
      }
    }, [lockPair, from, quote, initialBaseDenom, initialQuoteDenom, set]);

    useEffect(() => {
      if (from === quote) {
        return deferQueryCorrection(() =>
          set({
            quote:
              quote === USDC_BASE_DENOM ? USDT_BASE_DENOM : USDC_BASE_DENOM,
          })
        );
      }
    }, [from, quote, set]);

    const orderDirection = useMemo(
      () => (tab === "buy" ? "bid" : "ask"),
      [tab]
    );

    const { onOpenWalletSelect } = useWalletSelect();

    const slippageConfig = useSlippageConfig({
      defaultSlippage: quoteType === "in-given-out" ? "0.1" : "0.1",
      selectedIndex: quoteType === "in-given-out" ? 0 : 0,
    });

    // The price selector resets a quote that is not on the allowlist, but
    // that lands a task later; never price or place an order against one in
    // the meantime.
    const allowedQuote = useMemo(
      () => getAllowedQuoteDenom(quote, tab) ?? USDC_BASE_DENOM,
      [quote, tab]
    );

    const swapState = usePlaceLimit({
      osmosisChainId: OsmosisChainInfo.chainId,
      orderDirection,
      useQueryParams: false,
      baseDenom: from,
      quoteDenom: allowedQuote,
      type,
      maxSlippage: slippageConfig.slippage.toDec(),
      quoteType,
      limitOnly,
    });

    // The default field (`focused`) depends on `inGivenOut`, which can still be loading
    // when the tool mounts. Apply it once the flags load, unless the user has already
    // switched fields or typed an amount (switching then would change its meaning).
    const flagsReady = featureFlags._isInitialized;
    const flagDefaultApplied = useRef(flagsReady);
    const tokenAmountEntered = Boolean(
      swapState.inAmountInput.inputAmount ||
      swapState.marketState.inAmountInput.inputAmount
    );
    useEffect(() => {
      if (!flagsReady || flagDefaultApplied.current) return;
      flagDefaultApplied.current = true;
      if (userPickedField.current || fiatAmount !== "" || tokenAmountEntered) {
        return;
      }
      setFocused(!featureFlags.inGivenOut && tab === "sell" ? "token" : "fiat");
    }, [
      flagsReady,
      featureFlags.inGivenOut,
      tab,
      fiatAmount,
      tokenAmountEntered,
    ]);

    // Without in-given-out a market order can only be entered on the input side, and the
    // field switch is disabled. Move off the output side if the flag turns off while it
    // is focused, or typing would only ever set the output amount and never quote.
    const marketOutputFocused =
      type === "market" &&
      ((tab === "sell" && focused === "fiat") ||
        (tab === "buy" && focused === "token"));
    useEffect(() => {
      if (featureFlags.inGivenOut === false && marketOutputFocused) {
        setFocused(tab === "buy" ? "fiat" : "token");
      }
    }, [featureFlags.inGivenOut, marketOutputFocused, tab]);

    const selectedBaseDenom = swapState.baseAsset?.coinMinimalDenom;
    const selectedQuoteDenom = swapState.quoteAsset?.coinMinimalDenom;
    useEffect(() => {
      if (selectedBaseDenom && selectedQuoteDenom) {
        onPairChange?.({ base: selectedBaseDenom, quote: selectedQuoteDenom });
      }
      // Report only when the pair changes, not when the callback identity does.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedBaseDenom, selectedQuoteDenom]);

    useEffect(() => {
      if (externalOrderPrice) swapState.priceState.setPrice(externalOrderPrice);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [externalOrderPrice]);

    const resetSlippage = useCallback(() => {
      const defaultSlippage =
        quoteType === "in-given-out" ? DefaultSlippage : DefaultSlippage;
      if (
        slippageConfig.slippage
          .toDec()
          .equals(new Dec(defaultSlippage).quo(DecUtils.getTenExponentN(2)))
      ) {
        return;
      }
      slippageConfig.select(quoteType === "in-given-out" ? 0 : 0);
      slippageConfig.setDefaultSlippage(defaultSlippage);
    }, [quoteType, slippageConfig]);

    useEffect(() => {
      if (!featureFlags.inGivenOut && quoteType === "in-given-out") {
        setQuoteType("out-given-in");

        setFocused(tab === "buy" ? "fiat" : "token");
      }
    }, [featureFlags.inGivenOut, quoteType, tab]);

    useDynamicSlippageConfig({
      slippageConfig,
      feeError: swapState.marketState.networkFeeError,
      quoteType,
    });

    // Adjust price to base price if the type changes to "market". A typed price
    // on an unpriced asset has no percentage, so a lock carried over from the
    // limit tab also resets it, as does a price the limit tab auto-filled.
    useEffect(() => {
      if (
        type === "market" &&
        (swapState.priceState.percentAdjusted.abs().gt(new Dec(0)) ||
          swapState.priceState.priceLocked ||
          Boolean(swapState.priceState.orderPrice))
      ) {
        swapState.priceState.reset();
      }
    }, [swapState.priceState, type]);

    const { isWalletConnected } = useWallet();

    // const isSwapToolLoading = false;
    const hasFunds = useMemo(
      () =>
        (tab === "buy"
          ? swapState.quoteTokenBalance
          : swapState.baseTokenBalance
        )
          ?.toDec()
          .gt(new Dec(0)),
      [swapState.baseTokenBalance, swapState.quoteTokenBalance, tab]
    );

    const tokenAmount = useMemo(
      () => swapState.inAmountInput.inputAmount,
      [swapState.inAmountInput.inputAmount]
    );

    const isMarketLoading = useMemo(() => {
      return (
        swapState.isMarket &&
        swapState.marketState.isQuoteLoading &&
        !Boolean(swapState.marketState.error)
      );
    }, [
      swapState.isMarket,
      swapState.marketState.isQuoteLoading,
      swapState.marketState.error,
    ]);

    const selectableBaseAssets = useMemo(() => {
      return swapState.marketState.selectableAssets.filter(
        (asset) =>
          asset.coinMinimalDenom !== swapState.quoteAsset?.coinMinimalDenom
      );
    }, [swapState.marketState.selectableAssets, swapState.quoteAsset]);

    const { amountWithSlippage, fiatAmountWithSlippage } =
      useAmountWithSlippage({
        swapState: swapState.marketState,
        slippageConfig,
        quoteType,
      });

    const setAmountSafe = useCallback(
      (
        amountType: "fiat" | "token",
        value?: string,
        maxDecimals: number = 2,
        rounding: boolean = false
      ) => {
        const isFocused = focused === amountType;
        const normalizedValue =
          value === undefined ? value : normalizeDecimalSeparator(value);
        // Ambiguous or malformed comma input is rejected, not guessed.
        if (normalizedValue === null) return;
        value = normalizedValue;
        // Derived-field synchronization must not reset the user's slippage or
        // quote direction; only edits to the active field should do that.
        if (isFocused) resetSlippage();
        const update =
          amountType === "fiat"
            ? setFiatAmount
            : swapState.inAmountInput.setAmount;
        const isMarketOutAmount =
          (tab === "sell" && amountType === "fiat") ||
          (tab === "buy" && amountType === "token");
        const setMarketAmount = isMarketOutAmount
          ? swapState.marketState.outAmountInput.setAmount
          : swapState.marketState.inAmountInput.setAmount;
        const setOppositeMarketAmount = isMarketOutAmount
          ? swapState.marketState.inAmountInput.setAmount
          : swapState.marketState.outAmountInput.setAmount;

        if (isFocused) {
          setQuoteType(
            !isMarketOutAmount || !featureFlags.inGivenOut
              ? "out-given-in"
              : "in-given-out"
          );
        }

        // If value is empty clear values
        if (!value?.trim()) {
          if (type === "market") {
            setMarketAmount("");
            setOppositeMarketAmount("");
          }
          return update("");
        }

        const updatedValue = transformAmount(
          value,
          amountType === "fiat"
            ? maxDecimals
            : swapState.baseAsset?.coinDecimals,
          rounding
        ).trim();

        if (
          !isValidNumericalRawInput(updatedValue) ||
          updatedValue.length > 26 ||
          (updatedValue.length > 0 && updatedValue.startsWith("-"))
        ) {
          return;
        }

        if (type === "market" || (amountType === "fiat" && tab === "buy")) {
          setMarketAmount(updatedValue);
        }
        const formattedValue = !isFocused
          ? trimPlaceholderZeros(updatedValue)
          : updatedValue;
        update(formattedValue);
      },
      [
        focused,
        swapState.baseAsset?.coinDecimals,
        swapState.inAmountInput.setAmount,
        swapState.marketState.inAmountInput.setAmount,
        swapState.marketState.outAmountInput.setAmount,
        tab,
        type,
        resetSlippage,
        featureFlags.inGivenOut,
      ]
    );

    // Applies a fraction of the quote balance the buyer spends in limit-buy.
    // Mirrors the previous Max button's buy math (quote balance when the fiat
    // field is focused, quote balance converted to base via the limit price
    // when the token field is focused), scaled by the chosen fraction.
    const setLimitBuyBalanceFraction = useCallback(
      (fraction: AmountPresetFraction) => {
        const quoteBalance = swapState.quoteTokenBalance?.toDec();
        if (!quoteBalance) return;
        const scaledQuote = quoteBalance.mul(new Dec(fraction));
        const amount =
          focused === "fiat"
            ? scaledQuote.toString()
            : swapState.priceState.price && !swapState.priceState.price.isZero()
              ? scaledQuote.quo(swapState.priceState.price).toString()
              : undefined;
        if (amount === undefined) return;
        setAmountSafe(focused, amount);
        setLimitBuyFraction(fraction);
      },
      [
        focused,
        setAmountSafe,
        swapState.quoteTokenBalance,
        swapState.priceState.price,
      ]
    );

    // Applies a fraction of the base balance being spent in market mode and
    // limit-sell, honoring the active input focus. Token focus drives the
    // input's own fraction (which routes Max through the gas reserve); fiat
    // focus mirrors the previous Max button, scaled: base balance x price via
    // `setAmountSafe`, so the visible fiat amount, market amounts, and quote
    // type stay in sync instead of the display going stale while the
    // underlying order amount changes.
    const setSellBalanceFraction = useCallback(
      (fraction: AmountPresetFraction) => {
        const presetInput =
          type === "market"
            ? swapState.marketState.inAmountInput
            : swapState.inAmountInput;
        if (focused === "token") {
          presetInput.setFraction(fraction);
          return;
        }
        // Fiat focused: mirror the removed Max button's per-tab balance math,
        // scaled by the fraction, routed through `setAmountSafe` so the
        // visible fiat amount, market amounts, and quote type stay in sync.
        if (tab === "buy") {
          // Market buy spends the quote asset; its fiat value is the quote
          // balance as-is (matching the removed Max button's buy branch).
          const quoteBalance = swapState.quoteTokenBalance?.toDec();
          if (!quoteBalance) return;
          setAmountSafe(
            "fiat",
            quoteBalance.mul(new Dec(fraction)).toString(),
            10
          );
          return;
        }
        const baseBalance = swapState.baseTokenBalance?.toDec();
        const price = swapState.priceState.price;
        if (!baseBalance || !price || price.isZero()) return;
        setAmountSafe(
          "fiat",
          baseBalance.mul(new Dec(fraction)).mul(price).toString(),
          10
        );
      },
      [
        focused,
        setAmountSafe,
        tab,
        type,
        swapState.marketState.inAmountInput,
        swapState.inAmountInput,
        swapState.baseTokenBalance,
        swapState.quoteTokenBalance,
        swapState.priceState.price,
      ]
    );

    // Adjusts the fiat value when the user updates the token value.
    useEffect(() => {
      if (
        focused !== "token" ||
        !swapState.priceState.price ||
        swapState.priceState.price.isZero() ||
        type === "market"
      )
        return;

      const value =
        tokenAmount.length > 0
          ? new Dec(safeInputToDec(tokenAmount))
          : undefined;
      const fiatValue = value
        ? swapState.priceState.price.mul(value)
        : undefined;

      setAmountSafe("fiat", fiatValue ? fiatValue.toString() : undefined, 10);
    }, [focused, setAmountSafe, swapState.priceState.price, tokenAmount, type]);

    // Adjusts the token value when the user updates the fiat value
    useEffect(() => {
      if (
        focused !== "fiat" ||
        !swapState.priceState.price ||
        swapState.priceState.price.isZero() ||
        type === "market"
      )
        return;

      const value =
        fiatAmount && fiatAmount.length > 0 ? fiatAmount : undefined;
      const tokenValue = value
        ? new Dec(safeInputToDec(value)).quo(swapState.priceState.price)
        : undefined;

      // When setting the token amount for a sell we want to round up due to
      // rounding occuring when dividing the fiat amount by the token price.
      // Without rounding there is a common case where the user inputs $1
      // but the actual token value is only $0.99 (0.999999....) and the
      // user is unable to place the order. With rounding we overestimate by a value of
      // 1*10^(-tokenDecimals).
      setAmountSafe(
        "token",
        tokenValue ? tokenValue.toString() : undefined,
        swapState.baseAsset?.coinDecimals,
        true
      );
    }, [
      fiatAmount,
      setAmountSafe,
      focused,
      swapState.priceState.price,
      type,
      swapState.baseAsset?.coinDecimals,
    ]);

    const inputValue = useMemo(() => {
      const shouldTrim = (amount: string) =>
        parseInt(amount) !== 0 && !amount.endsWith(".");
      if (type === "market") {
        if (tab === "sell") {
          return focused === "fiat"
            ? transformAmount(
                swapState.marketState.outAmountInput.inputAmount ?? "",
                2
              )
            : shouldTrim(swapState.marketState.inAmountInput.inputAmount)
              ? trimPlaceholderZeros(
                  swapState.marketState.inAmountInput.inputAmount
                )
              : (swapState.marketState.inAmountInput.inputAmount ?? "");
        } else {
          return focused === "fiat"
            ? transformAmount(
                swapState.marketState.inAmountInput.inputAmount ?? "",
                2
              )
            : shouldTrim(swapState.marketState.outAmountInput.inputAmount)
              ? trimPlaceholderZeros(
                  swapState.marketState.outAmountInput.inputAmount
                )
              : (swapState.marketState.outAmountInput.inputAmount ?? "");
        }
      }
      return focused === "fiat"
        ? transformAmount(fiatAmount, 2)
        : shouldTrim(swapState.inAmountInput.inputAmount)
          ? trimPlaceholderZeros(swapState.inAmountInput.inputAmount)
          : (swapState.inAmountInput.inputAmount ?? "");
    }, [
      focused,
      tab,
      type,
      swapState.inAmountInput.inputAmount,
      swapState.marketState.inAmountInput.inputAmount,
      swapState.marketState.outAmountInput.inputAmount,
      fiatAmount,
    ]);

    const hasInsufficientFeeTokens =
      swapState.gas.error instanceof InsufficientBalanceForFeeError;

    const buttonText = useMemo(() => {
      if (hasInsufficientFeeTokens) {
        return t("errors.insufficientFeeTokens.buttonLabel");
      }
      return orderDirection === "bid"
        ? t("portfolio.buy")
        : t("limitOrders.sell");
    }, [orderDirection, t, hasInsufficientFeeTokens]);

    const isButtonDisabled = useMemo(() => {
      if (swapState.insufficientFunds) {
        return true;
      }

      // Block placement on both market and limit tabs when fee estimation fails
      // because the user has no fee token with sufficient balance — the on-chain
      // tx would otherwise fail at signing time.
      if (hasInsufficientFeeTokens) {
        return true;
      }

      if (swapState.isMarket) {
        return (
          swapState.marketState.inAmountInput.isEmpty ||
          swapState.marketState.inAmountInput.amount?.toDec().isZero() ||
          isMarketLoading ||
          Boolean(swapState.marketState.error) ||
          Boolean(swapState.marketState.networkFeeError)
        );
      }

      return (
        Boolean(swapState.error) ||
        !swapState.isBalancesFetched ||
        // Also covers the moment before the market price has loaded.
        !swapState.priceState.isValidPrice
      );
    }, [
      swapState.priceState.isValidPrice,
      swapState.error,
      swapState.isBalancesFetched,
      swapState.isMarket,
      swapState.marketState.inAmountInput.amount,
      swapState.marketState.inAmountInput.isEmpty,
      isMarketLoading,
      swapState.insufficientFunds,
      swapState.marketState.error,
      swapState.marketState.networkFeeError,
      hasInsufficientFeeTokens,
    ]);

    const isButtonLoading = useMemo(() => {
      return !swapState.isBalancesFetched;
    }, [swapState.isBalancesFetched]);

    // Limit prices assume 1 quote = $1. Off by 5% or more blocks the order
    // (see `swapState.error`); between 1% and 5% warns; unknown is noted on
    // the review only.
    const quotePegNote = useMemo(() => {
      const denom = swapState.quoteAsset?.coinDenom ?? "";
      if (swapState.quotePegStatus === "warn" && swapState.quotePrice) {
        return t("limitOrders.quoteOffPegWarning", {
          denom,
          price: formatPretty(
            new PricePretty(DEFAULT_VS_CURRENCY, swapState.quotePrice),
            { maxDecimals: 4 }
          ),
        });
      }
      if (swapState.quotePegStatus === "unknown") {
        return t("limitOrders.quotePegUnverified", { denom });
      }
      if (swapState.quotePegStatus === "block") {
        return t("limitOrders.quoteOffPeg");
      }
    }, [
      swapState.quoteAsset?.coinDenom,
      swapState.quotePegStatus,
      swapState.quotePrice,
      t,
    ]);

    const errorDisplay = useMemo(() => {
      if (
        swapState.error === "limitOrders.insufficientFunds" &&
        !isWalletConnected
      ) {
        return;
      }

      if (swapState.error && !NON_DISPLAY_ERRORS.includes(swapState.error)) {
        if (swapState.error === "errors.generic") {
          return t("errors.uhOhSomethingWentWrong");
        }

        if (swapState.error === "limitOrders.belowMinimumAmount") {
          return t("limitOrders.belowMinimumAmount", {
            amount: formatFiatPrice(
              new PricePretty(DEFAULT_VS_CURRENCY, MIN_ORDER_VALUE)
            ),
          });
        }
        return t(swapState.error);
      }

      if (
        swapState.isMarket &&
        !!swapState.marketState.networkFeeError &&
        (swapState.marketState.isSlippageOverBalance ||
          swapState.marketState.networkFeeError.message.includes(
            "insufficient funds"
          ))
      ) {
        return t("swap.slippageOverBalance");
      }
    }, [
      swapState.error,
      swapState.isMarket,
      swapState.marketState.networkFeeError,
      swapState.marketState.isSlippageOverBalance,
      isWalletConnected,
      t,
    ]);

    const nonFocusedDisplayAmount = useMemo(() => {
      const formatInputAsPrice = (inputAmount: string | undefined) =>
        formatFiatPrice(
          new PricePretty(DEFAULT_VS_CURRENCY, inputAmount || "0")
        );
      const getTrimmedAmount = (inputAmount: string | undefined) =>
        trimPlaceholderZeros(inputAmount ?? "") ?? "";
      const handleMarketTab = () => {
        if (tab === "sell") {
          return focused === "fiat"
            ? transformAmount(
                getTrimmedAmount(
                  swapState.marketState.inAmountInput.inputAmount
                ),
                10
              )
            : formatInputAsPrice(
                swapState.marketState.outAmountInput.inputAmount
              );
        } else {
          return focused === "fiat"
            ? transformAmount(
                getTrimmedAmount(
                  swapState.marketState.outAmountInput.inputAmount
                ),
                10
              )
            : formatInputAsPrice(
                swapState.marketState.inAmountInput.inputAmount
              );
        }
      };

      if (type === "market") {
        return handleMarketTab();
      } else {
        return focused === "fiat"
          ? transformAmount(swapState.inAmountInput.inputAmount, 10)
          : formatInputAsPrice(fiatAmount);
      }
    }, [
      focused,
      swapState.marketState.inAmountInput.inputAmount,
      swapState.marketState.outAmountInput.inputAmount,
      type,
      tab,
      fiatAmount,
      swapState.inAmountInput.inputAmount,
    ]);

    const isInputLessThanOneCent = useMemo(() => {
      if (focused !== "fiat") return false;

      let inputValueRaw = "0";
      if (tab === "buy" && type === "market") {
        inputValueRaw = swapState.marketState.inAmountInput.inputAmount;
      } else if (tab === "sell" && type === "market") {
        inputValueRaw = swapState.marketState.outAmountInput.inputAmount;
      } else {
        inputValueRaw = fiatAmount;
      }

      const valueDec = new Dec(safeInputToDec(inputValueRaw));

      return !valueDec.isZero() && valueDec.lt(new Dec(0.01));
    }, [
      tab,
      type,
      swapState.marketState.inAmountInput.inputAmount,
      swapState.marketState.outAmountInput.inputAmount,
      fiatAmount,
      focused,
    ]);

    const { tokenBalance, fiatBalance } = useMemo(() => {
      if (tab === "buy") {
        const fiatBalance = mulPrice(
          swapState.quoteTokenBalance,
          swapState.quoteAssetPrice,
          DEFAULT_VS_CURRENCY
        );
        return { tokenBalance: swapState.quoteTokenBalance, fiatBalance };
      } else if (tab === "sell") {
        const fiatBalance = mulPrice(
          swapState.baseTokenBalance,
          swapState.baseAssetPrice,
          DEFAULT_VS_CURRENCY
        );
        return { tokenBalance: swapState.baseTokenBalance, fiatBalance };
      }

      return {
        tokenBalance: undefined,
        fiatBalance: undefined,
      };
    }, [
      tab,
      swapState.quoteTokenBalance,
      swapState.quoteAssetPrice,
      swapState.baseTokenBalance,
      swapState.baseAssetPrice,
    ]);

    return (
      <>
        <div>
          <AssetFieldset>
            <AssetFieldsetHeader>
              <AssetFieldsetHeaderLabel>
                <span
                  className={classNames(
                    "body2 sm:caption py-1.5 text-osmoverse-300",
                    {
                      "text-rust-400": errorDisplay,
                    }
                  )}
                >
                  {errorDisplay ? (
                    errorDisplay
                  ) : (
                    <>
                      {t("limitOrders.enterAnAmountTo")}{" "}
                      <span className="sm:hidden">
                        {orderDirection === "bid"
                          ? t("limitOrders.toBuy").toLowerCase()
                          : t("limitOrders.toSell").toLowerCase()}
                      </span>
                    </>
                  )}
                </span>
              </AssetFieldsetHeaderLabel>
              <AssetFieldsetHeaderBalance
                availableBalance={
                  // An unpriced base asset has no fiat balance to sell: show
                  // the token balance rather than $0.
                  tab === "buy" || (focused === "fiat" && fiatBalance)
                    ? formatFiatPrice(
                        fiatBalance ?? new PricePretty(DEFAULT_VS_CURRENCY, "0")
                      )
                    : formatPretty(tokenBalance ?? new Dec(0), {
                        minimumSignificantDigits: 6,
                        maximumSignificantDigits: 6,
                        maxDecimals: 10,
                        notation: "standard",
                      })
                }
                openAddFundsModal={openAddFundsModal}
                showAddFundsButton={!hasFunds}
              />
            </AssetFieldsetHeader>
            {hasFunds && (
              <div className="flex justify-end">
                {(() => {
                  // Limit-buy is special: the visible spend amount is driven
                  // by `fiatAmount` / `swapState.inAmountInput` through
                  // `setAmountSafe`, not by a single `useAmountInput` whose
                  // `fraction` we can reuse. So it routes through the
                  // imperative `setLimitBuyBalanceFraction` and tracks its
                  // own highlight in `limitBuyFraction`.
                  if (type === "limit" && tab === "buy") {
                    const balanceZero =
                      !swapState.quoteTokenBalance ||
                      swapState.quoteTokenBalance.toDec().isZero();
                    return (
                      <AmountPresetRow
                        onSelect={(fraction: AmountPresetFraction) => {
                          setLimitBuyBalanceFraction(fraction);
                          inputRef.current?.focus();
                        }}
                        activeFraction={limitBuyFraction}
                        isDisabled={balanceZero}
                        isLoadingMax={false}
                      />
                    );
                  }

                  // Market mode and limit-sell drive a `useAmountInput`
                  // directly, always on the asset the user spends:
                  //  - market: `marketState.inAmountInput` (sell tab is base,
                  //    buy tab is quote).
                  //  - limit sell: `swapState.inAmountInput` (base, the asset
                  //    being sold).
                  const presetInput =
                    type === "market"
                      ? swapState.marketState.inAmountInput
                      : swapState.inAmountInput;
                  const balanceZero =
                    !presetInput.balance ||
                    presetInput.balance.toDec().isZero();
                  return (
                    <AmountPresetRow
                      onSelect={(fraction: AmountPresetFraction) => {
                        setSellBalanceFraction(fraction);
                        inputRef.current?.focus();
                      }}
                      activeFraction={presetInput.fraction}
                      isDisabled={balanceZero}
                      isLoadingMax={false}
                    />
                  );
                })()}
              </div>
            )}
            <div className="flex items-center justify-between py-3 ">
              <AssetFieldsetInput
                inputPrefix={
                  focused === "fiat" && (
                    <span
                      className={classNames({
                        "text-osmoverse-600": inputValue === "",
                      })}
                    >
                      {isInputLessThanOneCent && "<"}$
                    </span>
                  )
                }
                ref={inputRef}
                inputValue={
                  isInputLessThanOneCent && focused === "fiat"
                    ? "0.01"
                    : inputValue
                }
                onInputChange={(e) => {
                  setLimitBuyFraction(null);
                  setAmountSafe(focused, e.target.value);
                }}
                data-testid={`trade-input-${type}`}
              />
              <AssetFieldsetTokenSelector
                locked={lockPair}
                onSelect={setBase}
                selectableAssets={selectableBaseAssets}
                orderDirection={orderDirection}
                selectedCoinDenom={swapState.baseAsset?.coinDenom}
                selectedCoinImageUrl={swapState.baseAsset?.coinImageUrl}
                fetchNextPageAssets={swapState.marketState.fetchNextPageAssets}
                hasNextPageAssets={swapState.marketState.hasNextPageAssets}
                isFetchingNextPageAssets={
                  swapState.marketState.isFetchingNextPageAssets
                }
                isLoadingSelectAssets={
                  swapState.marketState.isLoadingSelectAssets
                }
                data-testid="token-in"
                setAssetQueryInput={swapState.marketState.setAssetsQueryInput}
                assetQueryInput={swapState.marketState.assetsQueryInput}
              />
            </div>
            <AssetFieldsetFooter>
              <button
                type="button"
                className="inline-flex min-h-[2rem] flex-1 items-center gap-2 text-start disabled:pointer-events-none disabled:cursor-default"
                onClick={() => {
                  userPickedField.current = true;
                  setFocused((p) => (p === "fiat" ? "token" : "fiat"));
                  if (inputRef.current) {
                    inputRef.current.focus();
                  }
                }}
                disabled={!featureFlags.inGivenOut && type === "market"}
              >
                {(featureFlags.inGivenOut || type === "limit") && (
                  <Icon
                    id="switch"
                    width={16}
                    height={16}
                    className="text-wosmongton-300"
                  />
                )}
                <span className="body2 sm:caption flex text-wosmongton-300 transition-opacity sm:my-px sm:py-2">
                  {nonFocusedDisplayAmount || "0"}{" "}
                  {focused === "fiat" && (
                    <span className="ml-1">
                      {swapState.baseAsset?.coinDenom}
                    </span>
                  )}{" "}
                  {type === "market" &&
                    swapState.marketState.quote?.priceImpactTokenOut && (
                      <GenericDisclaimer
                        title={t("tradeDetails.outputDifference.header")}
                        body={t("tradeDetails.outputDifference.content")}
                        disabled={swapState.marketState.quote?.priceImpactTokenOut
                          .toDec()
                          .lt(new Dec(-0.01))}
                        childWrapperClassName={classNames(
                          "ml-1 text-osmoverse-500 !cursor-pointer !pointer-events-auto",
                          {
                            hidden: getShouldHideSlippage(
                              swapState.marketState.quote?.priceImpactTokenOut
                            ),
                          }
                        )}
                        tooltipClassName="!cursor-pointer"
                      >
                        &#40;
                        {formatPretty(
                          swapState.marketState.quote?.priceImpactTokenOut
                        )}
                        &#41;
                      </GenericDisclaimer>
                    )}
                </span>
              </button>
              <PriceSelector
                initialBaseDenom={initialBaseDenom}
                initialQuoteDenom={initialQuoteDenom}
                locked={lockPair}
              />
            </AssetFieldsetFooter>
          </AssetFieldset>
          {type === "limit" && (
            <LimitPriceSelector
              swapState={swapState}
              orderDirection={orderDirection}
            />
          )}
          {swapState.quotePegStatus === "warn" && (
            <p className="caption pb-2 text-rust-400">{quotePegNote}</p>
          )}
          {hasInsufficientFeeTokens && (
            <div className="flex gap-3 border border-osmoverse-700 p-4 rounded-2xl mt-3">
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
          <div className="flex w-full flex-col py-3">
            {!isWalletConnected ? (
              <Button
                onClick={() =>
                  onOpenWalletSelect({
                    walletOptions: [
                      {
                        walletType: "cosmos",
                        chainId: OsmosisChainInfo.chainId,
                      },
                    ],
                  })
                }
              >
                <h6>{t("connectWallet")}</h6>
              </Button>
            ) : (
              <Button
                disabled={isButtonDisabled || !hasFunds}
                isLoading={isButtonLoading}
                loadingText={<h6>{t("assets.transfer.loading")}</h6>}
                onClick={() => setReviewOpen(true)}
                data-testid={`trade-button-${tab}-${type}`}
              >
                <h6>{buttonText}</h6>
              </Button>
            )}
          </div>
          <TradeDetails
            swapState={swapState.marketState}
            type={type}
            makerFee={swapState.makerFee}
            treatAsStable={tab === "buy" ? "in" : "out"}
            tab={tab as "buy" | "sell"}
            alwaysExpanded={alwaysExpandedDetails}
            priceOverride={
              type === "limit" && swapState.priceState.spotPrice
                ? new PricePretty(
                    DEFAULT_VS_CURRENCY,
                    swapState.priceState.spotPrice
                  )
                : undefined
            }
          />
        </div>
        <ReviewOrder
          title={t("limitOrders.reviewTrade")}
          orderType={type}
          confirmAction={async (opts) => {
            setIsSendingTx(true);
            await swapState.placeLimit(opts?.warnFlags);
            swapState.reset();
            setAmountSafe("fiat", "");
            setReviewOpen(false);
            setIsSendingTx(false);
            // Show the new order in any Your Orders list without waiting for a poll.
            invalidateOrders();
            onOrderSuccess?.(
              swapState.baseAsset?.coinMinimalDenom,
              swapState.quoteAsset?.coinMinimalDenom
            );
            resetSlippage();
          }}
          amountWithSlippage={amountWithSlippage}
          fiatAmountWithSlippage={fiatAmountWithSlippage}
          isConfirmationDisabled={
            isSendingTx ||
            swapState.isLoadingOneClickMessages ||
            hasInsufficientFeeTokens ||
            // The peg and market price are re-polled while the review is open.
            swapState.quotePegStatus === "block" ||
            (type === "limit" && !swapState.priceState.isValidPrice)
          }
          isAwaitingSignature={isSendingTx}
          isOpen={reviewOpen}
          onClose={() => setReviewOpen(false)}
          expectedOutput={swapState.expectedTokenAmountOut}
          expectedOutputFiat={swapState.expectedFiatAmountOut}
          percentAdjusted={swapState.priceState.percentAdjusted}
          limitPriceFiat={swapState.priceState.priceFiat}
          baseDenom={swapState.baseAsset?.coinDenom}
          slippageConfig={slippageConfig}
          gasAmount={swapState.gas.gasAmountFiat}
          isGasLoading={swapState.gas.isLoading}
          gasError={swapState.gas.error}
          limitSetPriceLock={swapState.priceState.setPriceLock}
          inAmountToken={swapState.paymentTokenValue}
          inAmountFiat={swapState.paymentFiatValueAtMarket}
          fromAsset={swapState.marketState.fromAsset}
          toAsset={swapState.marketState.toAsset}
          isBeyondOppositePrice={swapState.priceState.isBeyondOppositePrice}
          isMarketPriceUnknown={
            type === "limit" && swapState.priceState.isMarketPriceUnknown
          }
          limitQuotePegNote={quotePegNote}
          quoteType={swapState.marketState.quoteType}
          priceImpactTokenOut={swapState.marketState.quote?.priceImpactTokenOut}
          priceImpactUnknown={swapState.marketState.quote?.priceImpactUnknown}
          quoteAmount={swapState.marketState.quote?.amount.toDec()}
          outAssetPrice={swapState.marketState.outAmountInput.price}
        />
        <AddFundsModal
          isOpen={isAddFundsModalOpen}
          onRequestClose={closeAddFundsModal}
          /** This modal is set to "swap" mode even on sell mode
           *  as we need the same functionality on both the sell tab
           *  and the swap tab, but not on the buy tab.
           */
          from={tab === "swap" || tab === "sell" ? "swap" : "buy"}
          fromAsset={swapState.baseAsset}
          setFromAssetDenom={(e) => set({ from: e })}
          setToAssetDenom={(e) => set({ to: e })}
        />
      </>
    );
  }
);
