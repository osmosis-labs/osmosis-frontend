import { type AssetVariant, isOneToOnePoolType } from "@osmosis-labs/server";
import { getSwapMessages, type QuoteOutGivenIn } from "@osmosis-labs/tx";
import { Dec } from "@osmosis-labs/unit";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { useConvertibleAssetVariants } from "~/hooks/use-convertible-asset-variants";
import { useTRPC } from "~/utils/trpc";

import { useCoinFiatValue } from "./queries/assets/use-coin-fiat-value";
import { useWallet } from "./use-wallet";

/** Slippage tolerance for a conversion through a single fixed-ratio pool
 *  (transmuter / alloyed), as a decimal fraction: 0.1%.
 *
 *  Deliberately not "0". `maxSlippage` sets `tokenOutMinAmount` to
 *  `quoted * (1 - maxSlippage)`, so exact zero demands byte-exact output and one
 *  unit of chain-side truncation reverts the tx. A fixed-ratio pool never moves
 *  against the user, so this only ever absorbs rounding, with room to spare. */
export const ONE_TO_ONE_MAX_SLIPPAGE = "0.001";

/** Slippage tolerance for any conversion that can genuinely move against the
 *  user between quote and execution: splits, multi-hops, and price-moving pools
 *  (AMMs, orderbooks). Unchanged long-standing default. */
export const DEFAULT_CONVERT_MAX_SLIPPAGE = "0.05";

/**
 * Hook to convert a variant asset to its canonical form.
 *
 * Takes either an AssetVariant object directly or a coin minimal denom string.
 * If a string is provided, the variant will be looked up from the user's portfolio assets.
 */
export function useConvertVariant(
  givenVariantOrCoinMinimalDenom?: AssetVariant | string,
  enabled = true
) {
  const api = useTRPC();
  const {
    wallet: account,
    address,
    txTypeInProgress,
    signAndBroadcast,
  } = useWallet();
  const transactionIdentifier = "convertVariant";

  // If the variant is not provided, we will fetch from user's list of variants
  const {
    assetVariants,
    isError: isPortfolioAssetsError,
    isLoading: isPortfolioAssetsLoading,
  } = useConvertibleAssetVariants({
    address,
    enabled:
      enabled &&
      typeof givenVariantOrCoinMinimalDenom === "string" &&
      Boolean(givenVariantOrCoinMinimalDenom),
  });

  const variant = useMemo(() => {
    if (typeof givenVariantOrCoinMinimalDenom !== "string")
      return givenVariantOrCoinMinimalDenom;

    return assetVariants?.find(
      (variant) =>
        variant.amount.currency.coinMinimalDenom ===
        givenVariantOrCoinMinimalDenom
    );
  }, [givenVariantOrCoinMinimalDenom, assetVariants]);

  const variantTransactionIdentifier = `${transactionIdentifier}-${variant?.amount.currency.coinMinimalDenom}`;

  const {
    data: quote,
    isError: isQuoteError,
    isLoading: isQuoteLoading,
  } = useQuery(
    api.local.quoteRouter.routeTokenOutGivenIn.queryOptions(
      {
        tokenInDenom: variant?.amount.currency.coinMinimalDenom ?? "",
        tokenInAmount: variant?.amount.toCoin().amount ?? "",
        tokenOutDenom: variant?.canonicalAsset?.coinMinimalDenom ?? "",
      },
      {
        // Coerce: an undefined `variant` would otherwise make `enabled` undefined,
        // which React Query treats as enabled.
        enabled: Boolean(
          enabled &&
          variant &&
          variant.amount.currency.coinMinimalDenom &&
          variant.canonicalAsset?.coinMinimalDenom
        ),
      }
    )
  );

  /** Resolves when conversion is successfully committed on chain (not just broadcasted). Rejects with an error message if something goes wrong. */
  const onConvert = useCallback(
    () =>
      new Promise<void>(async (resolve, reject) => {
        if (!variant) {
          console.error(
            "Cannot convert variant, no variant for given minimal denom"
          );
          return reject("No variant for given minimal denom");
        }

        if (!account?.address) {
          console.error("Cannot convert variant, no account address");
          return reject("No account address");
        }
        if (!quote) {
          console.error("Cannot convert variant, no quote");
          return reject("No quote");
        }

        const messages = await getConvertVariantMessages(
          variant,
          quote,
          account.address
        ).catch((e) => (e instanceof Error ? e.message : "Unknown error"));
        if (!messages || typeof messages === "string") {
          console.error(
            "Cannot convert variant, problem getting messages for transaction",
            messages
          );
          return reject(messages);
        }

        signAndBroadcast(
          variantTransactionIdentifier,
          messages,
          undefined,
          undefined,
          undefined,
          {
            onFulfill: (tx) => {
              if (tx.code) return reject(tx.code);
              resolve();
            },
            onBroadcastFailed: reject,
          }
        ).catch((e) => {
          console.error("Error broadcasting convert variant tx", e);
          reject(e);
        });
      }),
    [variant, account, quote, signAndBroadcast, variantTransactionIdentifier]
  );

  const { fiatValue: feeFiatValue } = useCoinFiatValue(quote?.feeAmount);

  // Check for large difference in amount of in v out
  const isLargeAmountDiff = useMemo(() => {
    const inAmount = variant?.amount.toDec();
    const outAmount = quote?.amount.toDec();
    return checkLargeAmountDiff(inAmount, outAmount);
  }, [variant, quote?.amount]);

  return {
    onConvert,
    quote,
    /** Undefined until priced, and always for a variant with no price; the
     *  fee rate is shown either way. */
    convertFee: feeFiatValue,
    variant,
    isLoading: isQuoteLoading || isPortfolioAssetsLoading,
    isError: isLargeAmountDiff || isQuoteError || isPortfolioAssetsError,
    /** Is any conversion in progress. */
    isConvertingVariant: Boolean(
      txTypeInProgress.startsWith(transactionIdentifier)
    ),
    /** Is this specific variant conversion in progress. */
    isConvertingThisVariant: txTypeInProgress === variantTransactionIdentifier,
  };
}

/**
 * Converts a variant asset to its canonical form by creating a swap message.
 *
 * @param variant - The asset variant to convert, containing source and destination asset details
 * @param quote - The swap quote containing route and pricing information
 * @param amount - The amount of the source asset to convert
 * @param address - The user's Osmosis address
 * @returns Promise resolving to swap messages, or undefined if conversion not possible
 * @throws Error if token denoms are missing or no quote is found
 */
export async function getConvertVariantMessages(
  variant: AssetVariant,
  quote: QuoteOutGivenIn,
  address: string
) {
  const tokenInDenom = variant.amount.currency.coinMinimalDenom;
  const tokenOutDenom = variant.canonicalAsset?.coinMinimalDenom;
  const amount = variant.amount.toCoin().amount;

  if (!tokenInDenom || !tokenOutDenom) {
    throw new Error("Missing token denoms");
  }
  if (!quote) {
    throw new Error("No quote found");
  }

  // A conversion routing through a single 1:1 pool (transmuter or alloyed) has a
  // fixed ratio, so it gets a near-zero tolerance instead of silently accepting
  // up to 5% less. Any other shape (a split, a multi-hop, or a price-moving
  // pool) can drift between quote and execution and keeps the full allowance.
  //
  // Not exactly zero: `maxSlippage` becomes `tokenOutMinAmount` via
  // `quoted * (1 - maxSlippage)`, so "0" demands byte-exact output and a single
  // unit of chain-side truncation reverts the tx. ONE_TO_ONE_MAX_SLIPPAGE
  // absorbs rounding while still capping loss at 0.1% (1,000 USDC on a 1M USDC
  // conversion, against 50,000 under the old 5%).
  //
  // Not every variant conversion is an alloy conversion: `variantGroupKey` also
  // groups non-alloy canonical assets, whose conversions route through ordinary
  // AMMs. The pool-type check, not the caller, is what makes this safe.
  //
  // NOTE: match the exact CosmWasm subtypes. On the quote path
  // `getCosmwasmPoolTypeFromCodeId` has already narrowed `type`, so a
  // `startsWith("cosmwasm")` prefix test would also catch Astroport PCL,
  // WhiteWhale and orderbook pools, which are not 1:1.
  const [singleRoute] = quote.split;
  const isOneToOneSwap =
    quote.split.length === 1 &&
    singleRoute.pools.length === 1 &&
    isOneToOnePoolType(singleRoute.pools[0].type);

  return await getSwapMessages({
    coinAmount: amount,
    maxSlippage: isOneToOneSwap
      ? ONE_TO_ONE_MAX_SLIPPAGE
      : DEFAULT_CONVERT_MAX_SLIPPAGE,
    quote,
    tokenInCoinMinimalDenom: tokenInDenom,
    tokenOutCoinMinimalDenom: tokenOutDenom,
    tokenOutCoinDecimals: variant.canonicalAsset?.coinDecimals ?? 0,
    tokenInCoinDecimals: variant.amount.currency?.coinDecimals ?? 0,
    userOsmoAddress: address,
  });
}

/**
 * Checks if there is a large difference between input and output amounts
 * Returns true if output amount is less than 95% of input amount
 */
export function checkLargeAmountDiff(inAmount?: Dec, outAmount?: Dec): boolean {
  if (!inAmount || !outAmount || inAmount.isZero()) return false;
  // Out amount should be 95% or more of the input amount
  return outAmount.quo(inAmount).lt(new Dec("0.95"));
}
