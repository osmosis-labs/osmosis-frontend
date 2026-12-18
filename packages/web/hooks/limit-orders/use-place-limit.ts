import { priceToTick } from "@osmosis-labs/math";
import { DEFAULT_VS_CURRENCY } from "@osmosis-labs/server";
import type { TxFeMemoFlags } from "@osmosis-labs/tx";
import {
  makeExecuteCosmwasmContractMsg,
  QuoteDirection,
} from "@osmosis-labs/tx";
import { CoinPretty, Dec, Int, PricePretty } from "@osmosis-labs/unit";
import {
  isValidNumericalRawInput,
  normalizeDecimalSeparator,
} from "@osmosis-labs/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { useAsync } from "react-use";

import { tError } from "~/components/localization";
import { OsmosisChainInfo } from "~/config/chain";
import { useAmountInput } from "~/hooks/input/use-amount-input";
import { useTranslation } from "~/hooks/language";
import { useOrderbook } from "~/hooks/limit-orders/use-orderbook";
import {
  makeFetchSessionAuthenticator,
  onAdd1CTSession,
  update1CTSessionAfterTrade,
} from "~/hooks/mutations/one-click-trading";
import { onEnd1CTSession } from "~/hooks/mutations/one-click-trading/use-remove-one-click-trading-session";
import { use1CTSwapReviewMessages } from "~/hooks/one-click-trading";
import { mulPrice } from "~/hooks/queries/assets/use-coin-fiat-value";
import { usePrice } from "~/hooks/queries/assets/use-price";
import { useEstimateTxFees } from "~/hooks/use-estimate-tx-fees";
import { useSwap, useSwapAssets } from "~/hooks/use-swap";
import { useWallet } from "~/hooks/use-wallet";
import { formatPretty, getPriceExtendedFormatOptions } from "~/utils/formatter";
import { getQuotePegStatus } from "~/utils/limit-quote-peg";
import { countDecimals, trimPlaceholderZeros } from "~/utils/number";
import { useTRPC } from "~/utils/trpc";

function getNormalizationFactor(
  baseAssetDecimals: number,
  quoteAssetDecimals: number
) {
  return new Dec(10).pow(new Int(quoteAssetDecimals - baseAssetDecimals));
}

export type OrderDirection = "bid" | "ask";

export const MIN_ORDER_VALUE =
  process.env.NEXT_PUBLIC_LIMIT_ORDER_MIN_AMOUNT ?? "";

interface UsePlaceLimitParams {
  osmosisChainId: string;
  orderDirection: OrderDirection;
  useQueryParams?: boolean;
  useOtherCurrencies?: boolean;
  baseDenom: string;
  quoteDenom: string;
  type: "limit" | "market";
  maxSlippage?: Dec;
  quoteType?: QuoteDirection;
  /** Limit orders only: the market side runs no router quotes. */
  limitOnly?: boolean;
}

export type PlaceLimitState = ReturnType<typeof usePlaceLimit>;

// TODO: adjust as necessary
const CLAIM_BOUNTY = "0.0001";

export const usePlaceLimit = ({
  osmosisChainId,
  quoteDenom,
  baseDenom,
  orderDirection,
  useQueryParams = false,
  useOtherCurrencies = true,
  type,
  maxSlippage,
  quoteType = "out-given-in",
  limitOnly = false,
}: UsePlaceLimitParams) => {
  const api = useTRPC();
  const queryClient = useQueryClient();
  const fetchSessionAuthenticator = useMemo(
    () => makeFetchSessionAuthenticator({ api, queryClient }),
    [api, queryClient]
  );
  const { t } = useTranslation();
  const walletApi = useWallet();
  const {
    makerFee,
    isMakerFeeLoading,
    contractAddress: orderbookContractAddress,
    error: orderbookError,
  } = useOrderbook({
    quoteDenom,
    baseDenom,
  });

  const isMarket = useMemo(
    () => type === "market",
    //|| priceState.isBeyondOppositePrice
    // Disabled auto market placing but can be readded with the above conditional
    [type]
  );

  const swapAssets = useSwapAssets({
    initialFromDenom: baseDenom,
    initialToDenom: quoteDenom,
    useQueryParams,
    useOtherCurrencies,
  });

  const inAmountInput = useAmountInput({
    currency: swapAssets.fromAsset,
  });

  const marketState = useSwap({
    initialFromDenom: orderDirection === "ask" ? baseDenom : quoteDenom,
    initialToDenom: orderDirection === "ask" ? quoteDenom : baseDenom,
    useQueryParams: false,
    useOtherCurrencies,
    maxSlippage,
    quoteType: type !== "market" ? "out-given-in" : quoteType,
    disableQuotes: limitOnly,
  });

  const quoteAsset = swapAssets.toAsset;
  const baseAsset = swapAssets.fromAsset;

  const {
    wallet: account,
    address,
    signAndBroadcast,
  } = useWallet(osmosisChainId);

  // TODO: Readd this once orderbooks support non-stablecoin pairs
  // const { price: quoteAssetPrice } = usePrice({
  //   coinMinimalDenom: quoteAsset?.coinMinimalDenom ?? "",
  // });
  const quoteAssetPrice = useMemo(
    () => new PricePretty(DEFAULT_VS_CURRENCY, new Dec(1)),
    []
  );

  // Order pricing above still assumes 1 quote = $1. These only check that
  // assumption, so a quote trading off its peg is warned about or blocked.
  const isQuotePegChecked = !!quoteAsset && !isMarket;
  // `isFetchedAfterMount` rather than `isLoading`: react-query resets a failed
  // query to pending on each refetch, which would make the status flicker, and
  // a price restored from the persisted cache must not count until refetched.
  const {
    data: quoteOnchainPrice,
    isFetchedAfterMount: isQuoteOnchainPriceFetched,
    isError: isQuoteOnchainPriceError,
  } = useQuery(
    api.edge.assets.getAssetPrice.queryOptions(
      { coinMinimalDenom: quoteAsset?.coinMinimalDenom ?? "" },
      { enabled: isQuotePegChecked, refetchInterval: 30_000 }
    )
  );
  // A failed refetch keeps the last price: treat it as unknown, not current.
  const quotePrice = isQuoteOnchainPriceError
    ? undefined
    : quoteOnchainPrice?.toDec();
  /** Undefined for market orders and while the onchain price loads. */
  const quotePegStatus =
    isQuotePegChecked && isQuoteOnchainPriceFetched
      ? getQuotePegStatus(quotePrice)
      : undefined;

  const { price: baseAssetPrice } = usePrice({
    coinMinimalDenom: baseAsset?.coinMinimalDenom ?? "",
  });

  /**
   * Calculates the amount of tokens to be sent with the order.
   * In the case of an Ask order the amount sent is the amount of tokens defined by the user in terms of the base asset.
   * In the case of a Bid order the amount sent is the requested fiat amount divided by the current quote asset price.
   * The amount is then multiplied by the number of decimal places the quote asset has.
   *
   * @returns The amount of tokens to be sent with the order in base asset amounts for an Ask and quote asset amounts for a Bid.
   */
  const paymentTokenValue = useMemo(() => {
    if (!quoteAsset || !baseAsset) return;

    if (isMarket)
      return (
        marketState.inAmountInput.amount ??
        new CoinPretty(
          orderDirection === "ask" ? baseAsset : quoteAsset,
          new Dec(0)
        )
      );
    // The amount of tokens the user wishes to buy/sell
    const baseTokenAmount =
      inAmountInput.amount ?? new CoinPretty(baseAsset, new Dec(0));
    if (orderDirection === "ask") {
      // In the case of an Ask we just return the amount requested to sell
      return baseTokenAmount;
    }

    // Determine the outgoing fiat amount the user wants to buy
    const outgoingFiatValue =
      marketState.inAmountInput.amount?.toDec() ?? new Dec(0);

    // Determine the amount of quote asset tokens to send by dividing the outgoing fiat amount by the current quote asset price
    // Multiply by 10^n where n is the amount of decimals for the quote asset
    const quoteTokenAmount = outgoingFiatValue!
      .quo(quoteAssetPrice.toDec() ?? new Dec(1))
      .mul(new Dec(Math.pow(10, quoteAsset!.coinDecimals)));
    return new CoinPretty(quoteAsset!, quoteTokenAmount);
  }, [
    quoteAssetPrice,
    baseAsset,
    orderDirection,
    inAmountInput.amount,
    quoteAsset,
    isMarket,
    marketState.inAmountInput.amount,
  ]);

  const normalizationFactor = useMemo(() => {
    if (!baseAsset || !quoteAsset) return new Dec(1);
    return getNormalizationFactor(
      baseAsset.coinDecimals,
      quoteAsset!.coinDecimals
    );
  }, [baseAsset, quoteAsset]);

  const priceState = useLimitPrice({
    orderDirection,
    baseDenom: baseAsset?.coinMinimalDenom,
    quoteDenom: quoteAsset?.coinMinimalDenom,
    orderbookAddress: orderbookContractAddress,
    normalizationFactor,
  });

  /**
   * Determines the fiat amount the user will pay for their order.
   * In the case of an Ask the fiat amount is the amount of tokens the user will sell multiplied by the currently selected price.
   * In the case of a Bid the fiat amount is the amount of quote asset tokens the user will send multiplied by the current price of the quote asset.
   */
  const paymentFiatValue = useMemo(() => {
    if (isMarket)
      return (
        marketState.inAmountInput.fiatValue ??
        new PricePretty(DEFAULT_VS_CURRENCY, new Dec(0))
      );
    return orderDirection === "ask"
      ? mulPrice(
          paymentTokenValue,
          new PricePretty(DEFAULT_VS_CURRENCY, priceState.price),
          DEFAULT_VS_CURRENCY
        )
      : mulPrice(paymentTokenValue, quoteAssetPrice, DEFAULT_VS_CURRENCY);
  }, [
    paymentTokenValue,
    orderDirection,
    quoteAssetPrice,
    priceState,
    isMarket,
    marketState.inAmountInput.fiatValue,
  ]);

  /**
   * Display-only fiat value of the payment at the current spot price, so the
   * review shows what an ask gives up when its limit is below market.
   * Fees, the minimum order check and the expected output still use `paymentFiatValue`.
   */
  const paymentFiatValueAtMarket = useMemo(() => {
    if (isMarket || orderDirection !== "ask") return paymentFiatValue;
    if (!priceState.spotPrice) return;
    return mulPrice(
      paymentTokenValue,
      new PricePretty(DEFAULT_VS_CURRENCY, priceState.spotPrice),
      DEFAULT_VS_CURRENCY
    );
  }, [
    isMarket,
    orderDirection,
    paymentFiatValue,
    paymentTokenValue,
    priceState.spotPrice,
  ]);

  const feeUsdValue = useMemo(() => {
    return (
      paymentFiatValue?.mul(makerFee) ??
      new PricePretty(DEFAULT_VS_CURRENCY, new Dec(0))
    );
  }, [paymentFiatValue, makerFee]);

  const placeLimitMsg = useMemo(() => {
    if (isMarket || !priceState.isValidPrice) return;

    const quantity = paymentTokenValue?.toCoin().amount ?? "0";

    if (quantity === "0") {
      return;
    }

    try {
      // The requested price must account for the ratio between the quote and base asset as the base asset may not be a stablecoin.
      // To account for this we divide by the quote asset price.
      const tickId = priceToTick(
        priceState.price.quo(quoteAssetPrice.toDec()).mul(normalizationFactor)
      );
      const msg = {
        place_limit: {
          tick_id: parseInt(tickId.toString()),
          order_direction: orderDirection,
          quantity,
          claim_bounty: CLAIM_BOUNTY,
        },
      };

      return msg;
    } catch (error) {
      console.error("Error attempting to place limit order", error);
      return;
    }
  }, [
    orderDirection,
    priceState.price,
    quoteAssetPrice,
    normalizationFactor,
    paymentTokenValue,
    priceState.isValidPrice,
    isMarket,
  ]);

  const { value: encodedMsg } = useAsync(async () => {
    if (!placeLimitMsg) return;

    return await makeExecuteCosmwasmContractMsg({
      contract: orderbookContractAddress,
      sender: address ?? "",
      msg: placeLimitMsg,
      funds: [
        {
          denom: paymentTokenValue?.toCoin().denom ?? "",
          amount: paymentTokenValue?.toCoin().amount ?? "0",
        },
      ],
    });
  }, [address, orderbookContractAddress, paymentTokenValue, placeLimitMsg]);

  const { oneClickMessages, isLoadingOneClickMessages, shouldSend1CTTx } =
    use1CTSwapReviewMessages();

  /**
   * Default isLedger to true, just in case the wallet does
   * not return the correct value
   */
  const { value: isLedger } = useAsync(async () => {
    const result = await account?.client?.getAccount?.(
      OsmosisChainInfo.chainId
    );
    return result?.isNanoLedger ?? true;
    // Refresh account metadata when the address changes, even if the wallet instance is unchanged.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, address]);

  const limitMessages = useMemo(() => {
    if (isLedger) {
      return encodedMsg && !isMarket ? [encodedMsg] : [];
    }

    return encodedMsg && !isMarket
      ? [encodedMsg, ...(oneClickMessages?.msgs ?? [])]
      : [];
  }, [encodedMsg, isLedger, isMarket, oneClickMessages?.msgs]);

  /**
   * `memoFlags` carries the figures the user acknowledged in the review-order
   * modal (MTN-137 / MTN-150) into the tx auth memo. Absent for an unwarned
   * order.
   */
  const placeLimit = useCallback(
    async (memoFlags?: TxFeMemoFlags) => {
      const quantity = paymentTokenValue?.toCoin().amount ?? "0";
      if (quantity === "0") {
        return;
      }

      if (isMarket) {
        try {
          // A market-type "limit" order is a swap, so the swap hook's own
          // stamping covers it.
          await marketState.sendTradeTokenInTx(memoFlags);
        } catch (error) {
          console.error("swap failed", error);
        } finally {
          return;
        }
      }

      if (!limitMessages || limitMessages.length === 0) return;
      if (quotePegStatus === "block") return;

      try {
        /**
         * If it's ledger and we have one-click messages, we need to add a 1CT session
         * before broadcasting the transaction as there is a payload limit on ledger
         */
        if (
          isLedger &&
          oneClickMessages &&
          oneClickMessages.msgs &&
          shouldSend1CTTx
        ) {
          await signAndBroadcast(
            "Add 1CT session",
            oneClickMessages.msgs,
            undefined,
            undefined,
            undefined,
            async (tx) => {
              const { code } = tx;
              if (code) {
                throw new Error("Failed to send swap exact amount in message");
              } else {
                if (
                  oneClickMessages &&
                  oneClickMessages.type === "create-1ct-session"
                ) {
                  await onAdd1CTSession({
                    privateKey: oneClickMessages.key,
                    tx,
                    userOsmoAddress: account?.address ?? "",
                    fallbackGetAuthenticatorId: fetchSessionAuthenticator,
                    walletApi,
                    allowedMessages: oneClickMessages.allowedMessages,
                    sessionPeriod: oneClickMessages.sessionPeriod,
                    spendLimitTokenDecimals:
                      oneClickMessages.spendLimitTokenDecimals,
                    transaction1CTParams: oneClickMessages.transaction1CTParams,
                    allowedAmount: oneClickMessages.allowedAmount,
                    t,
                  });
                } else if (
                  shouldSend1CTTx &&
                  oneClickMessages &&
                  oneClickMessages.type === "remove-1ct-session"
                ) {
                  await onEnd1CTSession({
                    walletApi,
                    authenticatorId: oneClickMessages.authenticatorId,
                  });
                }
              }
            }
          );

          // Widened from three arguments so the ledger path can carry the memo
          // at all — before this it had no way to record an acknowledgement.
          await signAndBroadcast(
            "executeWasm",
            limitMessages,
            undefined,
            undefined,
            memoFlags ? { preferNoSetMemo: true } : undefined,
            undefined,
            memoFlags
          );
        } else {
          await signAndBroadcast(
            "executeWasm",
            limitMessages,
            "",
            undefined,
            memoFlags ? { preferNoSetMemo: true } : undefined,
            async (tx) => {
              if (!tx.code) {
                if (
                  shouldSend1CTTx &&
                  oneClickMessages &&
                  oneClickMessages.type === "create-1ct-session"
                ) {
                  await update1CTSessionAfterTrade(
                    () =>
                      onAdd1CTSession({
                        privateKey: oneClickMessages.key,
                        tx,
                        userOsmoAddress: account?.address ?? "",
                        fallbackGetAuthenticatorId: fetchSessionAuthenticator,
                        walletApi,
                        allowedMessages: oneClickMessages.allowedMessages,
                        sessionPeriod: oneClickMessages.sessionPeriod,
                        spendLimitTokenDecimals:
                          oneClickMessages.spendLimitTokenDecimals,
                        transaction1CTParams:
                          oneClickMessages.transaction1CTParams,
                        allowedAmount: oneClickMessages.allowedAmount,
                        t,
                      }),
                    "create-1ct-session"
                  );
                } else if (
                  shouldSend1CTTx &&
                  oneClickMessages &&
                  oneClickMessages.type === "remove-1ct-session"
                ) {
                  await update1CTSessionAfterTrade(
                    () =>
                      onEnd1CTSession({
                        walletApi,
                        authenticatorId: oneClickMessages.authenticatorId,
                      }),
                    "remove-1ct-session"
                  );
                }
              }
            },
            memoFlags
          );
        }
      } catch (error) {
        console.error("Error attempting to broadcast place limit tx", error);
      }
    },
    [
      paymentTokenValue,
      isMarket,
      limitMessages,
      quotePegStatus,
      marketState,
      isLedger,
      oneClickMessages,
      shouldSend1CTTx,
      signAndBroadcast,
      account?.address,
      fetchSessionAuthenticator,
      walletApi,
      t,
    ]
  );

  // Read bank balances directly, as the swap tool does. The unpaginated
  // `assets.getUserAssets` query maps every asset listing and times out.
  const { data: balances, isFetched: isBalancesFetched } = useQuery(
    api.local.balances.getUserBalances.queryOptions(
      { bech32Address: address ?? "" },
      { enabled: !!address }
    )
  );

  const baseTokenBalance = useMemo(() => {
    if (!baseAsset || !balances) return;
    const amount = balances.find(
      ({ denom }) => denom === baseAsset.coinMinimalDenom
    )?.amount;
    return new CoinPretty(baseAsset, amount ?? 0);
  }, [balances, baseAsset]);
  const quoteTokenBalance = useMemo(() => {
    if (!quoteAsset || !balances) return;
    const amount = balances.find(
      ({ denom }) => denom === quoteAsset.coinMinimalDenom
    )?.amount;
    return new CoinPretty(quoteAsset, amount ?? 0);
  }, [balances, quoteAsset]);

  const insufficientFunds = useMemo(() => {
    return orderDirection === "bid"
      ? (quoteTokenBalance?.toDec() ?? new Dec(0)).lt(
          paymentTokenValue?.toDec() ?? new Dec(0)
        )
      : (baseTokenBalance?.toDec() ?? new Dec(0)).lt(
          paymentTokenValue?.toDec() ?? new Dec(0)
        );
  }, [orderDirection, paymentTokenValue, baseTokenBalance, quoteTokenBalance]);

  const expectedTokenAmountOut = useMemo(() => {
    if (!baseAsset || !quoteAsset) return;

    if (isMarket) {
      return quoteType === "out-given-in"
        ? (marketState.quote?.amount ??
            new CoinPretty(
              orderDirection === "ask" ? quoteAsset! : baseAsset!,
              new Dec(0)
            ))
        : (marketState.outAmountInput.amount ??
            new CoinPretty(
              orderDirection === "ask" ? baseAsset! : quoteAsset!,
              new Dec(0)
            ));
    }
    const preFeeAmount =
      orderDirection === "ask"
        ? new CoinPretty(
            quoteAsset!,
            paymentFiatValue?.quo(quoteAssetPrice?.toDec() ?? new Dec(1)) ??
              new Dec(1)
          ).mul(new Dec(Math.pow(10, quoteAsset!.coinDecimals)))
        : (inAmountInput.amount ?? new CoinPretty(baseAsset!, new Dec(0)));
    return preFeeAmount.mul(new Dec(1).sub(makerFee));
  }, [
    inAmountInput.amount,
    marketState.outAmountInput.amount,
    baseAsset,
    quoteAsset,
    orderDirection,
    makerFee,
    quoteAssetPrice,
    paymentFiatValue,
    isMarket,
    marketState.quote?.amount,
    quoteType,
  ]);

  const expectedFiatAmountOut = useMemo(() => {
    if (isMarket) {
      return marketState.tokenOutFiatValue;
    }
    if (orderDirection === "ask") {
      return new PricePretty(
        DEFAULT_VS_CURRENCY,
        quoteAssetPrice?.mul(expectedTokenAmountOut?.toDec() ?? new Dec(0)) ??
          new Dec(0)
      );
    }
    // A bid's received base asset is valued at spot rather than the limit
    // price, so the review shows the loss on a bid above market.
    if (!priceState.spotPrice) return;
    return new PricePretty(
      DEFAULT_VS_CURRENCY,
      priceState.spotPrice.mul(expectedTokenAmountOut?.toDec() ?? new Dec(0))
    );
  }, [
    priceState.spotPrice,
    expectedTokenAmountOut,
    orderDirection,
    quoteAssetPrice,
    isMarket,
    marketState.tokenOutFiatValue,
  ]);

  const reset = useCallback(() => {
    inAmountInput.reset();
    priceState.reset();
    marketState.inAmountInput.reset();
    marketState.outAmountInput.reset();
  }, [inAmountInput, priceState, marketState]);

  const error = useMemo(() => {
    if (!isMarket && orderbookError) {
      return orderbookError;
    }

    if (quotePegStatus === "block") {
      return "limitOrders.quoteOffPeg";
    }

    if (insufficientFunds) {
      return "limitOrders.insufficientFunds";
    }

    if (isMarket && marketState.error) {
      return tError(marketState.error)[0];
    }

    const quantity = paymentTokenValue?.toCoin().amount ?? "0";
    if (quantity === "0") {
      return "errors.zeroAmount";
    }

    if (!isMarket && priceState.priceError) {
      return priceState.priceError;
    }

    if (
      !isMarket &&
      !!MIN_ORDER_VALUE &&
      isValidNumericalRawInput(MIN_ORDER_VALUE) &&
      !!paymentFiatValue &&
      paymentFiatValue?.toDec().lt(new Dec(MIN_ORDER_VALUE))
    ) {
      return "limitOrders.belowMinimumAmount";
    }

    return;
  }, [
    insufficientFunds,
    isMarket,
    marketState.error,
    paymentTokenValue,
    orderbookError,
    priceState.priceError,
    paymentFiatValue,
    quotePegStatus,
  ]);

  const shouldEstimateLimitGas = useMemo(() => {
    return (
      !isMarket &&
      !!encodedMsg &&
      !!address &&
      !insufficientFunds &&
      !inAmountInput.isTyping &&
      !marketState.inAmountInput.isTyping
    );
  }, [
    isMarket,
    encodedMsg,
    address,
    insufficientFunds,
    inAmountInput.isTyping,
    marketState.inAmountInput.isTyping,
  ]);

  const {
    data: gasEstimate,
    isLoading: gasFeeLoading,
    error: limitGasError,
  } = useEstimateTxFees({
    chainId: OsmosisChainInfo.chainId,
    messages: limitMessages,
    enabled: shouldEstimateLimitGas,
  });

  const gasAmountFiat = useMemo(() => {
    if (isMarket) {
      return marketState.networkFee?.gasUsdValueToPay;
    }
    return gasEstimate?.gasUsdValueToPay;
  }, [
    isMarket,
    marketState.networkFee?.gasUsdValueToPay,
    gasEstimate?.gasUsdValueToPay,
  ]);

  const isGasLoading = useMemo(() => {
    if (isMarket) {
      return marketState.isLoadingNetworkFee;
    }
    return gasFeeLoading && shouldEstimateLimitGas;
  }, [
    isMarket,
    marketState.isLoadingNetworkFee,
    gasFeeLoading,
    shouldEstimateLimitGas,
  ]);

  const gasError = useMemo(() => {
    if (isMarket) {
      return marketState.networkFeeError;
    }
    return limitGasError;
  }, [isMarket, marketState.networkFeeError, limitGasError]);

  return {
    baseAsset,
    quoteAsset,
    priceState,
    inAmountInput,
    placeLimit,
    baseTokenBalance,
    quoteTokenBalance,
    isBalancesFetched,
    insufficientFunds,
    paymentFiatValue,
    paymentFiatValueAtMarket,
    paymentTokenValue,
    makerFee,
    isMakerFeeLoading,
    expectedTokenAmountOut,
    expectedFiatAmountOut,
    marketState,
    isMarket,
    quoteAssetPrice,
    quotePrice,
    quotePegStatus,
    baseAssetPrice,
    reset,
    error,
    feeUsdValue,
    isLoadingOneClickMessages,
    gas: {
      gasAmountFiat,
      isLoading: isGasLoading,
      error: gasError,
    },
  };
};

const DEFAULT_PERCENT_ADJUSTMENT = "0";

const MAX_TICK_PRICE = 340282300000000000000;
const MIN_TICK_PRICE = 0.000000000001;

/**
 * Handles the logic for the limit price selector.
 * Allows the user to input either a set fiat price or a percentage related to the current spot price.
 * Also returns relevant spot price for each direction.
 */
const useLimitPrice = ({
  orderDirection,
  baseDenom,
  quoteDenom,
  orderbookAddress,
  normalizationFactor,
}: {
  orderDirection: OrderDirection;
  baseDenom?: string;
  /** A price is quote per base, so it is reset when either denom changes. */
  quoteDenom?: string;
  /** The orderbook the price is for; a different book resets it too. */
  orderbookAddress?: string;
  normalizationFactor?: Dec;
}) => {
  const api = useTRPC();
  const [priceLocked, setPriceLock] = useState(false);

  const {
    data: assetPriceData,
    isLoading: loadingSpotPrice,
    isFetchedAfterMount: isSpotPriceFetched,
    isError: isSpotPriceError,
    isRefetching: isSpotPriceRefetching,
  } = useQuery(
    api.edge.assets.getAssetPrice.queryOptions(
      {
        coinMinimalDenom: baseDenom ?? "",
      },
      {
        refetchInterval: 5000,
        // A locked price stops polling, except while there is no usable price.
        enabled: (query) =>
          !!baseDenom &&
          (!priceLocked ||
            query.state.data === undefined ||
            query.state.status === "error"),
      }
    )
  );
  // Only a price fetched since mount and not followed by a failure is current:
  // the persisted cache restores prices up to a day old, and a failed refetch
  // keeps the last one.
  const assetPrice =
    isSpotPriceFetched && !isSpotPriceError ? assetPriceData : undefined;
  /** The price query has answered and there is no usable price: a base asset
   *  whose only pool is an orderbook (SQS doesn't price through orderbooks),
   *  or a failed price query. A typed limit price is then allowed, but nothing
   *  can be checked against the market. */
  const isMarketPriceUnknown = isSpotPriceFetched && !assetPrice;

  const [orderPrice, setOrderPrice] = useState("");
  const [manualPercentAdjusted, setManualPercentAdjusted] = useState("0");

  const minPrice = useMemo(() => {
    return new Dec(MIN_TICK_PRICE).quo(normalizationFactor ?? new Dec(1));
  }, [normalizationFactor]);

  const maxPrice = useMemo(() => {
    return new Dec(MAX_TICK_PRICE).quo(normalizationFactor ?? new Dec(1));
  }, [normalizationFactor]);

  // Decimal version of the spot price. Undefined while loading or when the
  // base asset has no price: unknown, never a stand-in value that the presets
  // and market checks would treat as real.
  const spotPrice = useMemo(() => {
    if (!assetPrice) return;
    return new Dec(
      formatPretty(
        assetPrice.toDec(),
        getPriceExtendedFormatOptions(assetPrice.toDec())
      ).replace(/,/g, "")
    );
  }, [assetPrice]);

  const setPriceAsPercentageOfSpotPrice = useCallback(
    (percent: Dec, lockPrice = true, format = true) => {
      if (!spotPrice) return;
      const percentAdjusted =
        orderDirection === "bid"
          ? // Adjust negatively for bid orders
            new Dec(1).sub(percent)
          : // Adjust positively for ask orders
            new Dec(1).add(percent);
      const newPrice = spotPrice.mul(percentAdjusted);

      setOrderPrice(
        format
          ? formatPretty(
              newPrice,
              getPriceExtendedFormatOptions(newPrice)
            ).replace(/,/g, "")
          : trimPlaceholderZeros(newPrice.toString())
      );
      setPriceLock(lockPrice);
    },
    [setOrderPrice, orderDirection, spotPrice]
  );

  // Sets a user based order price, if nothing is input it resets the form (including percentage adjustments)
  const setManualOrderPrice = useCallback(
    (rawPrice: string) => {
      const normalizedPrice = normalizeDecimalSeparator(rawPrice);
      if (normalizedPrice === null) return;
      const price = normalizedPrice.startsWith(".")
        ? "0" + normalizedPrice
        : normalizedPrice;
      if (countDecimals(price) > 12) {
        return;
      }

      if (!isValidNumericalRawInput(price)) return;
      // While the price loads the field isn't shown. With no market price the
      // typed price stands alone: there is no percentage to compare it with.
      if (!spotPrice) {
        if (!isMarketPriceUnknown) return;
        setPriceLock(true);
        setOrderPrice(price);
        setManualPercentAdjusted("");
        return;
      }

      const newPrice = new Dec(price.length > 0 ? price : "0");

      const percentAdjusted = newPrice
        .quo(spotPrice)
        .sub(new Dec(1))
        .mul(new Dec(100));

      const isPercentAdjustedTooLarge =
        percentAdjusted.toString().split(".")[0].length > 9;

      if (isPercentAdjustedTooLarge) return;

      setPriceLock(true);
      setOrderPrice(price);

      if (price.length === 0 || newPrice.isZero()) {
        setManualPercentAdjusted("");
        return;
      }

      setManualPercentAdjusted(
        percentAdjusted.isZero() || newPrice.isZero()
          ? "0"
          : trimPlaceholderZeros(
              formatPretty(percentAdjusted.abs(), {
                maxDecimals: 3,
              })
                .toString()
                .replace(/,/g, "")
            )
      );
    },
    [setOrderPrice, spotPrice, isMarketPriceUnknown]
  );

  // Adjusts the percentage for placing the order.
  // Adjusting the precentage also resets a user based input in order to maintain
  // a percentage related to the current spot price.
  const setManualPercentAdjustedSafe = useCallback(
    (rawPercentAdjusted: string) => {
      const normalized = normalizeDecimalSeparator(rawPercentAdjusted);
      if (normalized === null) return;
      let percentAdjusted = normalized;
      if (percentAdjusted.startsWith(".")) {
        percentAdjusted = "0" + percentAdjusted;
      }

      if (
        percentAdjusted.length > 0 &&
        !isValidNumericalRawInput(percentAdjusted)
      )
        return;

      if (countDecimals(percentAdjusted) > 3) {
        // percentAdjusted = parseFloat(percentAdjusted).toFixed(10).toString();
        return;
      }

      const split = percentAdjusted.split(".");
      if (split[0].length > 9) {
        return;
      }

      // Do not allow the user to input 100% below current price
      if (
        orderDirection === "bid" &&
        percentAdjusted.length > 0 &&
        new Dec(percentAdjusted).gte(new Dec(100))
      ) {
        return;
      }

      setManualPercentAdjusted(percentAdjusted);

      if (!percentAdjusted) {
        setPriceAsPercentageOfSpotPrice(new Dec(0), false);
        return;
      }

      setPriceAsPercentageOfSpotPrice(
        new Dec(percentAdjusted).quo(new Dec(100)),
        false,
        false
      );
    },
    [setManualPercentAdjusted, orderDirection, setPriceAsPercentageOfSpotPrice]
  );
  // Whether the user's manual order price is a valid price
  const isValidInputPrice =
    Boolean(orderPrice) &&
    orderPrice.length > 0 &&
    !new Dec(orderPrice).isZero() &&
    new Dec(orderPrice).isPositive() &&
    new Dec(orderPrice).gte(minPrice) &&
    new Dec(orderPrice).lte(maxPrice);
  // The current price. If the user has input a manual order price then that is used, otherwise we look at the percentage adjusted.
  // If the user has a percentage adjusted input we calculate the price relative to the spot price
  // given the current direction of the order.
  // If the form is empty we default to a percentage relative to the spot price.
  const price = useMemo(() => {
    if (isValidInputPrice) {
      return new Dec(orderPrice);
    }

    // Without a market price only a typed price can be placed (see `isValidPrice`).
    if (!spotPrice) return new Dec(0);

    const percent =
      manualPercentAdjusted.length > 0
        ? manualPercentAdjusted
        : DEFAULT_PERCENT_ADJUSTMENT;
    const percentAdjusted =
      orderDirection === "bid"
        ? // Adjust negatively for bid orders
          new Dec(1).sub(new Dec(percent).quo(new Dec(100)))
        : // Adjust positively for ask orders
          new Dec(1).add(new Dec(percent).quo(new Dec(100)));

    return spotPrice.mul(percentAdjusted);
  }, [
    orderPrice,
    spotPrice,
    manualPercentAdjusted,
    orderDirection,
    isValidInputPrice,
  ]);

  // The raw percentage adjusted based on the current order price state
  const percentAdjusted = useMemo(
    () =>
      !!manualPercentAdjusted
        ? new Dec(manualPercentAdjusted).quo(new Dec(100))
        : spotPrice
          ? price.quo(spotPrice).sub(new Dec(1))
          : new Dec(0),
    [price, spotPrice, manualPercentAdjusted]
  );

  // If the user is inputting a price that crosses over the spot price
  const isBeyondOppositePrice =
    !!spotPrice &&
    (orderDirection === "ask" ? spotPrice.gt(price) : spotPrice.lt(price));

  const priceFiat = useMemo(() => {
    return new PricePretty(DEFAULT_VS_CURRENCY, price);
  }, [price]);

  const reset = useCallback(() => {
    setManualPercentAdjusted("0");
    setOrderPrice("");
    setPriceLock(false);
  }, []);

  // A price entered for one pair or book must never carry over to another,
  // whatever set it (typed, preset or picked from a book).
  const [prevResetKey, setPrevResetKey] = useState({
    orderDirection,
    baseDenom,
    quoteDenom,
    orderbookAddress,
  });
  if (
    prevResetKey.orderDirection !== orderDirection ||
    prevResetKey.baseDenom !== baseDenom ||
    prevResetKey.quoteDenom !== quoteDenom ||
    prevResetKey.orderbookAddress !== orderbookAddress
  ) {
    setPrevResetKey({
      orderDirection,
      baseDenom,
      quoteDenom,
      orderbookAddress,
    });
    reset();
  }

  // With a market price, an empty field means "at market". Without one only a
  // typed price is valid, and the review gates it on `isMarketPriceUnknown`
  // since the beyond-market warning can't fire.
  const isValidPrice = spotPrice
    ? isValidInputPrice || !orderPrice || new Dec(orderPrice).isZero()
    : isMarketPriceUnknown && isValidInputPrice;

  const priceError = useMemo(() => {
    if (!spotPrice) {
      if (!isMarketPriceUnknown) return;
      if (!orderPrice || new Dec(orderPrice).isZero()) {
        return "limitOrders.marketPriceUnknownEnterPrice";
      }
      // `price` is zero for an out-of-range input here, so check what was typed.
      const typedPrice = new Dec(orderPrice);
      if (typedPrice.lt(minPrice)) return "limitOrders.priceTooLow";
      if (typedPrice.gt(maxPrice)) return "limitOrders.priceTooHigh";
      if (!isValidInputPrice) return "limitOrders.invalidPrice";
      return;
    }

    if (price.lt(minPrice)) {
      return "limitOrders.priceTooLow";
    }

    if (price.gt(maxPrice)) {
      return "limitOrders.priceTooHigh";
    }

    if (
      !(
        isValidInputPrice ||
        ((!orderPrice || new Dec(orderPrice).isZero()) && Boolean(spotPrice))
      )
    ) {
      return "limitOrders.invalidPrice";
    }
  }, [
    price,
    minPrice,
    maxPrice,
    isValidInputPrice,
    orderPrice,
    spotPrice,
    isMarketPriceUnknown,
  ]);

  return {
    spotPrice,
    isMarketPriceUnknown,
    orderPrice,
    price,
    priceFiat,
    manualPercentAdjusted,
    setPercentAdjusted: setManualPercentAdjustedSafe,
    _setPercentAdjustedUnsafe: setManualPercentAdjusted,
    percentAdjusted,
    isLoading: loadingSpotPrice,
    reset,
    setPrice: setManualOrderPrice,
    _setPriceUnsafe: setOrderPrice,
    isValidPrice,
    isBeyondOppositePrice,
    isSpotPriceRefetching,
    setPriceLock,
    priceLocked,
    setPriceAsPercentageOfSpotPrice,
    priceError,
  };
};
