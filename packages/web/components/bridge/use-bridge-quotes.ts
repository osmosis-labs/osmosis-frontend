import {
  Bridge,
  BridgeAsset,
  BridgeChain,
  BridgeError,
  CosmosBridgeTransactionRequest,
  EvmBridgeTransactionRequest,
  SolanaBridgeTransactionRequest,
  TxSnapshot,
} from "@osmosis-labs/bridge";
import { type DeliverTxResponse, TxStatusUnknownError } from "@osmosis-labs/tx";
import { CoinPretty, Dec, DecUtils, RatePretty } from "@osmosis-labs/unit";
import { getEvmExplorerUrl, isNil } from "@osmosis-labs/utils";
import type { Transaction, VersionedTransaction } from "@solana/web3.js";
import dayjs from "dayjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebounce, useUnmount } from "react-use";
import { Address, createPublicClient } from "viem";
import { waitForTransactionReceipt } from "viem/actions";
import { BaseError } from "wagmi";

import { displayToast } from "~/components/alert/toast";
import { ToastType } from "~/components/alert/types";
import { isSourceWalletConnected } from "~/components/bridge/source-wallet";
import {
  getChainBalance,
  getMultiTxErrorToastContent,
  useMultiTxFinalStep,
  waitForSkipStepArrival,
} from "~/components/bridge/use-multi-tx-step";
import {
  deriveBridgeMemoFlags,
  LossFigures,
  needsAcknowledgement,
  priceImpactLoss,
} from "~/components/loss-acknowledgement";
import { useLossAcknowledgement } from "~/components/loss-acknowledgement/use-loss-acknowledgement";
import { ClientChainList as ChainList } from "~/config/generated/client-chain-list";
import { HighPriceImpactGate, HighSlippageGate } from "~/config/trade-warnings";
import { useEvmWalletAccount, useSendEvmTransaction } from "~/hooks/evm-wallet";
import { useTranslation } from "~/hooks/language";
import { useFeatureFlags } from "~/hooks/use-feature-flags";
import {
  getPhantomProvider,
  usePhantomWallet,
} from "~/hooks/use-phantom-wallet";
import { useWallet } from "~/hooks/use-wallet";
import { useTransferHistoryStore } from "~/stores/transfer-history-instance";
import { isSameCoinDenom } from "~/utils/denom";
import { INSUFFICIENT_FEE_TOKENS_OSMOSIS_MARKER } from "~/utils/error";
import { getWagmiToastErrorMessage } from "~/utils/ethereum";
import { getClientEvmRpcTransport } from "~/utils/evm-rpc";
import { extractFeeDetailsFromError } from "~/utils/parse-fee";
import {
  classifySolanaSimulation,
  clientSolanaRpc,
  getSolanaRpcProxyUrl,
  waitForSolanaSignature,
} from "~/utils/solana";
import { api, RouterInputs } from "~/utils/trpc";

const refetchInterval = 30 * 1000; // 30 seconds

/**
 * Bridges that can quote a fast transfer route (`fastTransfer` on a quote
 * request): Skip, through Go Fast today and CCTP v2 Fast Transfer later. Any
 * other provider would ignore the param and return its standard route again.
 */
const FAST_TRANSFER_BRIDGES: Bridge[] = ["Skip"];

/**
 * How long the quote keeps loading, after the first quote arrives, while a
 * fast-capable bridge's standard or fast quote is still pending. Showing the
 * first quote straight away made the screen change when the other one landed
 * (the toggle appearing, or the default switching). Measured on 2026-11-10 for
 * Ethereum ETH into allETH, the second Skip quote landed within 0.9 s in 9 of
 * 10 runs and 2.2 s after a cold cache.
 */
const SPEED_QUOTE_HOLD_MS = 2_500;

/** An EVM transaction that was mined but reverted: it definitively failed
 *  on-chain, unlike a receipt timeout, where the tx may still land. */
class EvmTxRevertedError extends Error {
  constructor(readonly txHash: Address) {
    super(`Transaction ${txHash} reverted on-chain`);
  }
}

/** An EVM transaction the wallet broadcast whose receipt couldn't be
 *  fetched (an RPC error while polling, or viem's receipt timeout). It may
 *  still land, so this is not a failure. */
class EvmTxStatusUnknownError extends Error {
  constructor(
    readonly txHash: Address,
    readonly chainId: number
  ) {
    super(`Status of transaction ${txHash} is unknown`);
  }
}

/** Points to the explorer rather than reporting a failure: the user should
 *  check there before sending again. */
function getEvmTxStatusUnknownToastContent(e: EvmTxStatusUnknownError) {
  return {
    titleTranslationKey: "transactionStatusUnknown",
    captionTranslationKey: "transactionStatusUnknownCaption",
    learnMoreUrl: getEvmExplorerUrl({ hash: e.txHash, chainId: e.chainId }),
    learnMoreUrlCaption: "viewExplorer",
  } as const;
}

/** A Solana transaction that definitively moved nothing: it executed with
 *  an error, or its blockhash expired before it landed. */
class SolanaTxFailedError extends Error {
  constructor(
    readonly txHash: string,
    readonly outcome: "failed" | "dropped"
  ) {
    super(
      outcome === "failed"
        ? `Solana transaction ${txHash} failed on-chain`
        : `Solana transaction ${txHash} expired before landing`
    );
  }
}

/** A pre-signing simulation showed the Solana transaction can only fail:
 *  the payer lacks SOL for fees or rent, or its blockhash has expired.
 *  Raised BEFORE the wallet opens, so nothing has been signed. */
class SolanaPreflightError extends Error {
  constructor(readonly reason: "needs-sol" | "expired") {
    super(
      reason === "needs-sol"
        ? "Solana fee payer cannot cover the network fee or rent"
        : "Solana transaction blockhash has expired"
    );
  }
}

/** Phantom (like EIP-1193 wallets) rejects a declined signature with 4001. */
const isWalletRejection = (e: unknown) =>
  typeof e === "object" &&
  e !== null &&
  "code" in e &&
  (e as { code: unknown }).code === 4001;

/** Toast for a failed Solana signing attempt, before or after the wallet
 *  opened. Actionable causes get their own copy; the rest stay generic. */
const getSolanaErrorToastContent = (e: unknown) => {
  if (e instanceof SolanaPreflightError) {
    return e.reason === "needs-sol"
      ? {
          titleTranslationKey: "transfer.insufficientFundsForFees",
          captionTranslationKey: "transfer.solanaNeedsSol",
        }
      : {
          titleTranslationKey: "transfer.quoteUpdatedTitle",
          captionTranslationKey: "transfer.quoteUpdatedCaption",
        };
  }
  if (isWalletRejection(e)) {
    return {
      titleTranslationKey: "transactionFailed",
      captionTranslationKey: "requestRejected",
    };
  }
  return {
    titleTranslationKey: "transfer.somethingIsntWorking",
    captionTranslationKey: "transfer.sorryForTheInconvenience",
  };
};

/** Display denom of a chain's fee token (e.g. USDC.n for uusdc on noble-1),
 *  for user-facing copy; falls back to the minimal denom when unknown. */
const displayFeeDenom = (chainId: string, minimalDenom: string) =>
  ChainList.find((c) => c.chain_id === chainId)?.feeCurrencies.find(
    (fc) => fc.coinMinimalDenom === minimalDenom
  )?.coinDenom ?? minimalDenom;

export type BridgeQuote = ReturnType<typeof useBridgeQuotes>;

/**
 * Sends and collects bridge qoutes from multiple bridge providers given
 * the from and to chain & asset info. Defaults selection to the cheapest quote.
 *
 * Includes utilities for selecting a preferred quote,
 * and sending the transaction for the
 * currently selected quote.
 */
export const useBridgeQuotes = ({
  direction,

  inputAmount: inputAmountRaw,

  fromAddress,
  fromChain,
  fromAsset,

  toAddress,
  toAsset,
  toChain,

  bridges,

  onRequestClose,
  onTransfer: onTransferProp,
}: {
  direction: "deposit" | "withdraw";

  inputAmount: string;

  fromAsset:
    | (BridgeAsset & {
        amount: CoinPretty;
        imageUrl: string | undefined;
        isUnstable: boolean;
      })
    | undefined;
  fromChain: (BridgeChain & { prettyName: string }) | undefined;
  fromAddress: string | undefined;

  toAsset:
    | (BridgeAsset & { imageUrl: string | undefined; isUnstable: boolean })
    | undefined;
  toChain: (BridgeChain & { prettyName: string }) | undefined;
  toAddress: string | undefined;

  bridges: Bridge[];

  onRequestClose: () => void;
  onTransfer?: () => void;
}) => {
  const transferHistoryStore = useTransferHistoryStore();
  const {
    connector: evmConnector,
    address: evmAddress,
    isConnected: isEvmWalletConnected,
    chainId: currentEvmChainId,
    chain: currentEvmChain,
  } = useEvmWalletAccount();
  const { mutateAsync: sendTransactionAsync, isPending: isEthTxPending } =
    useSendEvmTransaction();
  const { t } = useTranslation();
  const [isBroadcastingTx, setIsBroadcastingTx] = useState(false);
  /**
   * Phase of an in-flight multi-transaction transfer:
   * - "preflight": validating the intermediate signer (may pop wallet
   *   prompts) before anything irreversible
   * - "waiting-arrival": first tx sent; polling until the funds reach the
   *   intermediate chain
   * - "step2-signing": prompting the wallet for the final step
   */
  const [multiTxPhase, setMultiTxPhase] = useState<
    "preflight" | "waiting-arrival" | "step2-signing" | undefined
  >();
  // Synchronous re-entry guard for the multi-tx flow: multiTxPhase only
  // commits on the next render, so two rapid confirms could both pass a
  // state-based check and broadcast the first transaction twice.
  const multiTxInFlightRef = useRef(false);
  // Same synchronous guard for single-tx Solana signing: React state only
  // commits on the next render, so two Confirm clicks in one frame would
  // both reach Phantom, and a quote refresh between them could yield two
  // distinct transactions that both land.
  const solanaTxInFlightRef = useRef(false);
  // Covers the Phantom prompt itself, so Confirm stays disabled while the
  // wallet is open. EVM gets this from wagmi's pending state; Solana has no
  // equivalent, and `isBroadcastingTx` only starts once the wallet returns.
  const [isAwaitingSolanaSignature, setIsAwaitingSolanaSignature] =
    useState(false);
  const isMountedRef = useRef(true);
  useUnmount(() => {
    isMountedRef.current = false;
  });

  const isDeposit = direction === "deposit";
  const isWithdraw = direction === "withdraw";

  const featureFlags = useFeatureFlags();
  /**
   * Multi-tx routes end with a step signed by the user's cosmos wallet on an
   * intermediate chain (e.g. noble-1), so only request them when that wallet
   * is connected — it's the Osmosis-side account, which chain-suggests the
   * intermediate chain at signing time.
   */
  const cosmosSideChain = isWithdraw ? fromChain : toChain;
  // falls back to Osmosis when the chain isn't cosmos; ignored in that case
  const { isWalletConnected: isCosmosSideWalletConnected, getChainWallet } =
    useWallet(
      cosmosSideChain?.chainType === "cosmos"
        ? cosmosSideChain.chainId
        : undefined
    );
  const { isWalletConnected: isFromCosmosWalletConnected, txTypeInProgress } =
    useWallet(
      fromChain?.chainType === "cosmos" ? fromChain.chainId : undefined
    );
  const allowMultiTx =
    featureFlags.multiTxBridgeRoutes === true &&
    // deposits only: the executor supports exactly an EVM or Solana first tx
    // followed by one cosmos step, so a multi-tx withdraw route would quote (and
    // render its steps badge) only to be refused at Confirm
    !isWithdraw &&
    cosmosSideChain?.chainType === "cosmos" &&
    isCosmosSideWalletConnected;
  // Kill switch for the Phantom-signed Solana routes; the provider refuses a
  // Solana quote without it.
  const allowSolana = featureFlags.solanaSkipRoutes === true;
  const { address: phantomAddress } = usePhantomWallet({
    restoreSession: allowSolana,
  });

  const quoteParams: Partial<
    Omit<
      RouterInputs["bridgeTransfer"]["getQuoteByBridge"],
      "bridge" | "fromAmount"
    >
  > = useMemo(
    () => ({
      fromAddress,
      fromAsset,
      fromChain,
      toAddress,
      toAsset,
      toChain,
      allowMultiTx,
      allowSolana,
    }),
    [
      fromAddress,
      fromAsset,
      fromChain,
      toAddress,
      toAsset,
      toChain,
      allowMultiTx,
      allowSolana,
    ]
  );

  const [selectedBridgeProvider, setSelectedBridgeProvider] =
    useState<Bridge | null>(null);
  const [isBridgeProviderControlledMode, setBridgeProviderControlledMode] =
    useState(false);

  /**
   * The speed toggle's opt-in: the key of the transfer (see `transferKey`)
   * the user turned it on for. Off by default, and it selects nothing unless
   * a fast option exists (`fastTransfer` below).
   */
  const [fastTransferOptInKey, setFastTransferOptInKey] = useState<string>();

  // Input
  const [debouncedInputValue, setDebouncedInputValue] =
    useState(inputAmountRaw);
  useDebounce(
    () => {
      setDebouncedInputValue(inputAmountRaw);
      // Every time the input amount changes, deactivate the controlled mode.
      // Best quotes will be selected automatically.
      setBridgeProviderControlledMode(false);
      // The speed toggle resets the same way: a new amount gets new quotes,
      // and the fast option may cost a different share of it or not exist at
      // all (Go Fast caps order size). Typing the old amount back does not
      // bring the opt-in back.
      setFastTransferOptInKey(undefined);
    },
    300,
    [inputAmountRaw]
  );
  /** NOTE: Debounced amount. */
  const inputAmount = useMemo(
    () =>
      new Dec(debouncedInputValue === "" ? "0" : debouncedInputValue)
        .mul(
          // CoinPretty only accepts whole amounts
          DecUtils.getTenExponentNInPrecisionRange(fromAsset?.decimals ?? 0)
        )
        .truncate(),
    [debouncedInputValue, fromAsset?.decimals]
  );

  /**
   * Identifies the pair and addresses of one transfer. A different pair or
   * address is a different transfer, so the speed toggle's opt-in only holds
   * for the one it was made for, and every other transfer starts on standard
   * again. Amount changes clear the opt-in outright (see the debounce above).
   */
  const transferKey = [
    fromChain?.chainId,
    toChain?.chainId,
    fromAsset?.address,
    toAsset?.address,
    fromAddress,
    toAddress,
  ].join("|");
  const isFastTransferSelected = fastTransferOptInKey === transferKey;
  const setFastTransferSelected = useCallback(
    (selected: boolean) =>
      setFastTransferOptInKey(selected ? transferKey : undefined),
    [transferKey]
  );

  const availableBalance = fromAsset?.amount;
  const inputCoin = useMemo(
    () =>
      availableBalance
        ? new CoinPretty(availableBalance.currency, inputAmount)
        : undefined,
    [availableBalance, inputAmount]
  );

  const isInsufficientBal =
    availableBalance &&
    inputCoin &&
    inputCoin.toDec().gt(availableBalance.toDec());

  const isTxPending = (() => {
    if (!fromChain) return false;
    if (fromChain.chainType === "cosmos") {
      return Boolean(txTypeInProgress);
    } else if (fromChain.chainType === "evm") {
      return isEthTxPending || isBroadcastingTx;
    } else if (fromChain.chainType === "solana") {
      return isAwaitingSolanaSignature || isBroadcastingTx;
    }
    return false;
  })();

  /**
   * Kill switch for fast transfers (MTN-435). With the flag off, no fast quote
   * is requested and every request is identical to before fast transfers
   * existed. With it on, each bridge that offers fast transfers gets a second
   * quote request with `fastTransfer: true`, and the selection rule below
   * decides whether the user ever sees it.
   *
   * Go Fast only routes from EVM chains today, so deposits from other chains
   * and withdrawals (which start on Osmosis) also need
   * `fastBridgeTransfersNonEvmSources`. Until it is on, those pairs send no
   * fast request on each refresh and their first quote is not held for one.
   * Turn it on once Skip offers fast routes from Cosmos chains or out of
   * Osmosis.
   */
  const isEvmSourceDeposit = !isWithdraw && fromChain?.chainType === "evm";
  const fastTransferBridges =
    featureFlags.fastBridgeTransfers === true &&
    (isEvmSourceDeposit ||
      featureFlags.fastBridgeTransfersNonEvmSources === true)
      ? bridges.filter((bridge) => FAST_TRANSFER_BRIDGES.includes(bridge))
      : [];
  const quoteRequests = [
    ...bridges.map((bridge) => ({ bridge, fastTransfer: false })),
    // After the standard requests, so the error shown when nothing quotes is
    // always a standard quote's, never "no fast route".
    ...fastTransferBridges.map((bridge) => ({ bridge, fastTransfer: true })),
  ];

  const quoteResults = api.useQueries((t) =>
    quoteRequests.map(({ bridge, fastTransfer }) =>
      t.bridgeTransfer.getQuoteByBridge(
        {
          ...(quoteParams as Required<typeof quoteParams>),
          bridge,
          fromAmount: inputAmount.toString(),
          // Left out of standard requests, so they stay identical to the
          // requests sent before fast transfers existed.
          ...(fastTransfer ? { fastTransfer: true } : {}),
        },
        {
          enabled:
            // ensure new quote queries are not sent in bg when tx is being approved
            !isTxPending &&
            // or while a multi-tx transfer is mid-flow
            !multiTxPhase &&
            inputAmount.isPositive() &&
            Object.values(quoteParams).every((param) => !isNil(param)) &&
            !isInsufficientBal &&
            // must have balance amount loaded, even if 0
            Boolean(availableBalance),
          staleTime: 5_000,
          gcTime: 5_000,
          // Disable retries, as useQueries
          // will block successful quotes from being returned
          // if failed quotes are being returned
          // until retry starts returning false.
          // This causes slow UX even though there's a
          // quote that the user can use.
          retry: false,

          refetchInterval, // 30 seconds

          select: ({ quote }) => {
            const {
              estimatedGasFee,
              intermediateGasFees,
              transferFee,
              estimatedTime,
              expectedOutput,
              transactionRequest,
              provider,
              fromChain,
              toChain,
              input,
              totalFeeFiatValue,
            } = quote;

            // The network fee shown must cover every transaction the user
            // signs, not just the first: fold the intermediate steps' fees
            // (e.g. uusdc on noble-1 for a multi-tx route) into the fiat
            // total and expose their coin amounts for the fee breakdown.
            let gasCostFiat = estimatedGasFee?.fiatValue;
            for (const fee of intermediateGasFees ?? []) {
              if (fee.fiatValue) {
                gasCostFiat = gasCostFiat?.add(fee.fiatValue) ?? fee.fiatValue;
              }
            }
            const intermediateGasCosts = (intermediateGasFees ?? []).map(
              (fee) => fee.amount.maxDecimals(8)
            );

            // Providers report a loss as a negative fraction. The high-impact
            // gate and the acknowledgement re-arm check assume larger = worse,
            // so read it as a loss; a favourable impact counts as none.
            const priceImpact = new RatePretty(
              priceImpactLoss(new Dec(expectedOutput.priceImpact))
            );

            // Handle cases where fiat values might be undefined
            const expectedOutputFiatDec = expectedOutput.fiatValue?.toDec();
            const inputFiatDec = input.fiatValue?.toDec();

            // Total end-to-end value loss of the transfer as a fraction of the
            // input (1 - output/input). This is the all-in figure — it bundles
            // provider/bridge fees, gas, any bundled swap's price impact, and
            // exchange-rate spread — not swap slippage in the AMM sense.
            let transferSlippage: Dec;
            if (!expectedOutputFiatDec || !inputFiatDec) {
              // If we don't have fiat values, use actual token amounts for slippage calculation
              const expectedOutputAmount = expectedOutput.amount.toDec();
              const inputAmount = input.amount.toDec();

              if (expectedOutputAmount.gt(inputAmount)) {
                // if expected output is greater than input, assume slippage is 0%
                transferSlippage = new Dec(0);
              } else if (expectedOutputAmount.lte(new Dec(0))) {
                // if expected output is zero or negative, assume slippage is 100%
                transferSlippage = new Dec(1);
              } else {
                transferSlippage = new Dec(1).sub(
                  expectedOutputAmount.quo(inputAmount)
                );
              }
            } else if (expectedOutputFiatDec.gt(inputFiatDec)) {
              // if expected output is greater than input, assume slippage is 0%
              transferSlippage = new Dec(0);
            } else if (expectedOutputFiatDec.lt(new Dec(0))) {
              // if expected output is negative, assume slippage is 100%
              transferSlippage = new Dec(1);
            } else {
              transferSlippage = new Dec(1).sub(
                expectedOutputFiatDec.quo(inputFiatDec)
              );
            }

            return {
              gasCost: estimatedGasFee?.amount.maxDecimals(8),
              intermediateGasCosts,
              transferFee: transferFee.amount.maxDecimals(8),
              // fee charged on top of the input amount, so max-amount
              // inputs must leave room for it in the user's balance
              isAdditiveFee: transferFee.isAdditive === true,
              // the provider charges a fee it could not quantify, so the zero
              // amount must not be displayed as "Free"
              isTransferFeeUnknown: transferFee.isUnknown === true,
              expectedOutput: expectedOutput.amount,
              expectedOutputFiat: expectedOutput.fiatValue,
              transferFeeFiat: transferFee.fiatValue,
              gasCostFiat,
              estimatedTime: dayjs.duration({
                seconds: estimatedTime,
              }),
              responseTime: dayjs(),
              quote,
              transactionRequest,
              priceImpact,
              provider,
              fromChain,
              toChain,
              totalFeeFiatValue,
              transferSlippage,
              isSlippageTooHigh: transferSlippage.gt(HighSlippageGate),
              isPriceImpactTooHigh: priceImpact
                .toDec()
                .gte(HighPriceImpactGate),
              // the quote bundles an Osmosis swap whose price impact could not
              // be determined — the loss is unknown, which must warn, not pass
              isSwapImpactUnknown: expectedOutput.priceImpactUnknown === true,
              // the provider's fast transfer route (e.g. Skip Go Fast), from
              // the extra fast quote request
              isFastTransfer: fastTransfer,
            };
          },

          // prevent batching so that fast routers can
          // return requests faster than the slowest router
          trpc: {
            context: {
              skipBatch: true,
            },
          },
        }
      )
    )
  );

  /** Standard and fast quotes alike. */
  const successfulQuoteResults = useMemo(() => {
    return quoteResults.filter(
      (
        quote
      ): quote is typeof quote & { data: NonNullable<typeof quote.data> } =>
        quote.isSuccess && !isNil(quote.data)
    );
  }, [quoteResults]);

  const erroredQuotes = useMemo(() => {
    return quoteResults.filter(({ isError }) => isError);
  }, [quoteResults]);

  const bestStandardQuote = useMemo(
    () =>
      [...quoteResults]
        // only those that have fetched
        .filter(
          (quoteResult) =>
            Boolean(quoteResult.isFetched) &&
            !quoteResult.isError &&
            // fast quotes are weighed separately, by the rule below
            !quoteResult.data?.isFastTransfer
        )
        // Sort by response time. The fastest and highest quality quote will be first.
        .sort((a, b) => {
          // This means the quote is for a basic IBC transfer:
          // Prefer IBC provider over others since its status source provider
          // offers a more real time UX compared to other bridge route provider's
          // status endpoints, which rely on indexing chains and come with a delay.
          if (a.data?.provider.id === "IBC") return -1;

          if (a.data?.responseTime.isBefore(b.data?.responseTime)) {
            return 1;
          }
          if (a.data?.responseTime.isAfter(b.data?.responseTime)) {
            return -1;
          }
          return 0;
        })
        // only those that have returned a result without error
        .map(({ data }) => data)
        // only the best quote data
        .reduce((bestAcc, cur) => {
          if (!bestAcc) return cur;
          if (
            !!cur &&
            bestAcc.expectedOutput.toDec().lt(cur.expectedOutput.toDec())
          ) {
            return cur;
          }
          return bestAcc;
        }, undefined),
    [quoteResults]
  );

  /** The fast quote paying out the most (only Skip quotes fast routes today). */
  const fastQuoteQuery = useMemo(
    () =>
      successfulQuoteResults
        .filter(({ data }) => data.isFastTransfer)
        .reduce<(typeof successfulQuoteResults)[number] | undefined>(
          (best, cur) =>
            !best ||
            best.data.expectedOutput.toDec().lt(cur.data.expectedOutput.toDec())
              ? cur
              : best,
          undefined
        ),
    [successfulQuoteResults]
  );

  /**
   * Fast vs standard (MTN-435): the quote that pays out more wins, and the
   * speed toggle appears only when there is a real trade-off. The default is
   * decided against the best standard quote from any provider:
   *
   * | Fast quote vs best standard quote | Result                                 |
   * | --------------------------------- | -------------------------------------- |
   * | No standard quote at all          | Fast is the default, no toggle         |
   * | Pays out more (faster or slower)  | Fast is the default, no toggle         |
   * | Faster, pays out the same or less | Standard stays default, toggle offered |
   * | Slower, pays out the same or less | Ignored, as if no fast quote existed   |
   *
   * - No standard quote: e.g. Base ETH into allETH, which only Go Fast routes.
   *   The fast quote is the only way to make the transfer.
   * - Pays out more: the standard quote is strictly worse on what the user
   *   receives, so making them opt in to the better route helps no one.
   * - Faster but pays out less: the trade-off the toggle exists for (e.g.
   *   Ethereum ETH into allETH: Axelar in ~16 min against Go Fast in ~10 s for
   *   a higher fee). Standard stays the default; the user opts in.
   * - Slower and pays out no more: no reason to pick it, so it is never shown.
   *
   * A fast quote always has a real fast leg: when Skip answers a go_fast
   * request with a standard route, the provider refuses it, so it never
   * reaches this rule.
   */
  const isFastQuoteDefault =
    fastQuoteQuery !== undefined &&
    (!bestStandardQuote ||
      fastQuoteQuery.data.expectedOutput
        .toDec()
        .gt(bestStandardQuote.expectedOutput.toDec()));
  const bestQuote = isFastQuoteDefault
    ? fastQuoteQuery.data
    : bestStandardQuote;

  /**
   * One quote per provider, for the provider dropdown and selection by
   * provider ID. A default fast quote takes its provider's place, so Skip is
   * never listed twice. A trade-off fast quote is not listed; it is reached
   * through the speed toggle only.
   */
  const successfulQuotes = useMemo(() => {
    const standardQuotes = successfulQuoteResults.filter(
      ({ data }) => !data.isFastTransfer
    );
    if (!isFastQuoteDefault || !fastQuoteQuery) return standardQuotes;
    return [
      ...standardQuotes.filter(
        ({ data }) => data.provider.id !== fastQuoteQuery.data.provider.id
      ),
      fastQuoteQuery,
    ];
  }, [successfulQuoteResults, isFastQuoteDefault, fastQuoteQuery]);

  /** The selected provider's quote: what is selected with the toggle off. */
  const selectedProviderQuoteQuery = useMemo(() => {
    return successfulQuotes.find(
      ({ data: quote }) => quote?.provider.id === selectedBridgeProvider
    );
  }, [selectedBridgeProvider, successfulQuotes]);

  /**
   * The fast quote the speed toggle offers. It is compared with the selected
   * quote rather than the best one, so the choice is still offered when the
   * user picked another provider. Turning the toggle on selects the fast quote
   * without changing `selectedBridgeProvider`, so turning it off returns to
   * that provider's quote. A default fast quote is never offered here: it is
   * already selected, with no opt-in needed.
   */
  const fastTransferOption =
    !isFastQuoteDefault &&
    fastQuoteQuery &&
    selectedProviderQuoteQuery &&
    fastQuoteQuery.data.estimatedTime.asMilliseconds() <
      selectedProviderQuoteQuery.data.estimatedTime.asMilliseconds()
      ? fastQuoteQuery
      : undefined;

  // The toggle's opt-in only counts while there is a fast option to opt in
  // to. If a refresh removes it (e.g. the amount went over Go Fast's cap),
  // the selection falls back to the standard quote, with no stale fast quote
  // left to sign.
  const optedInFastQuoteQuery = isFastTransferSelected
    ? fastTransferOption
    : undefined;
  const selectedQuoteQuery =
    optedInFastQuoteQuery ?? selectedProviderQuoteQuery;

  /**
   * `successfulQuotes` as the provider dropdown lists them: an opted-in fast
   * quote takes its provider's place, so the highlighted row shows the time,
   * output and fee of the quote that will be signed.
   */
  const dropdownQuotes = optedInFastQuoteQuery
    ? [
        ...successfulQuotes.filter(
          ({ data }) =>
            data.provider.id !== optedInFastQuoteQuery.data.provider.id
        ),
        optedInFastQuoteQuery,
      ]
    : successfulQuotes;

  const optedInFastProvider = optedInFastQuoteQuery?.data.provider.id;
  const onChangeBridgeProvider = useCallback(
    (bridge: Bridge) => {
      // That row is the selected quote already. Picking it must not drop the
      // opt-in and fall back to the provider's standard quote.
      if (bridge === optedInFastProvider) return;
      setSelectedBridgeProvider(bridge);
      setBridgeProviderControlledMode(true);
      // Picking a provider picks its standard quote.
      setFastTransferOptInKey(undefined);
    },
    [optedInFastProvider]
  );

  const numSucceeded = successfulQuotes.length;
  const isOneSuccessful = Boolean(numSucceeded);
  const isAllSuccessful = numSucceeded === bridges.length;
  const isOneErrored = Boolean(erroredQuotes.length);

  // Hold the first quote until the fast-capable bridges' standard and fast
  // quotes have both settled, up to SPEED_QUOTE_HOLD_MS, so the screen changes
  // once. Only first loads count: a refetch keeps its data, so it isn't
  // loading. With the flag off there are no fast requests, so nothing waits.
  const isSpeedQuotePending =
    fastTransferBridges.length > 0 &&
    isOneSuccessful &&
    quoteResults.some(
      (quoteResult, index) =>
        fastTransferBridges.some(
          (bridge) => bridge === quoteRequests[index].bridge
        ) &&
        quoteResult.isLoading &&
        quoteResult.fetchStatus !== "idle"
    );
  // Reset during render whenever pending flips, so each pending spell gets a
  // fresh hold; the timeout ends it.
  const [speedQuoteHold, setSpeedQuoteHold] = useState({
    isPending: false,
    isOver: false,
  });
  if (speedQuoteHold.isPending !== isSpeedQuotePending) {
    setSpeedQuoteHold({ isPending: isSpeedQuotePending, isOver: false });
  }
  useEffect(() => {
    if (!isSpeedQuotePending) return;
    const timeoutId = setTimeout(
      () => setSpeedQuoteHold({ isPending: true, isOver: true }),
      SPEED_QUOTE_HOLD_MS
    );
    return () => clearTimeout(timeoutId);
  }, [isSpeedQuotePending]);
  const isSpeedQuoteHeld = isSpeedQuotePending && !speedQuoteHold.isOver;

  // Nothing is selected during the hold. A fast quote that lands first is the
  // default only until the standard quote arrives, and its warnings (e.g. high
  // slippage from the fast fee) would flash on screen in the meantime.
  const selectedQuote = useMemo(() => {
    return isSpeedQuoteHeld ? undefined : selectedQuoteQuery?.data;
  }, [isSpeedQuoteHeld, selectedQuoteQuery]);

  /**
   * Live loss figures for the selected quote — the input to the frozen-basis
   * acknowledgement model. See `~/components/loss-acknowledgement`.
   *
   * The identity key is every field that makes this a different transfer rather
   * than a re-quote of the same one: change the provider, either chain, either
   * asset or the amount and the acknowledgement re-arms with no tolerance.
   * Speed counts too: a provider's fast and standard quotes are different
   * routes, and the fast one can pay out meaningfully less (about 1.8% less
   * for Ethereum ETH into allETH), so accepting one must not accept the other.
   */
  const currentLossFigures: LossFigures | undefined = useMemo(() => {
    if (!selectedQuote) return undefined;
    return {
      identityKey: [
        selectedQuote.provider.id,
        selectedQuote.isFastTransfer ? "fast" : "standard",
        fromChain?.chainId,
        toChain?.chainId,
        fromAsset?.address,
        toAsset?.address,
        inputAmount.toString(),
      ].join("|"),
      slippage: selectedQuote.transferSlippage,
      priceImpact: selectedQuote.priceImpact.toDec(),
      warnSlippage: selectedQuote.isSlippageTooHigh,
      warnPriceImpact: selectedQuote.isPriceImpactTooHigh,
      swapImpactUnknown: selectedQuote.isSwapImpactUnknown,
    };
  }, [
    selectedQuote,
    fromChain?.chainId,
    toChain?.chainId,
    fromAsset?.address,
    toAsset?.address,
    inputAmount,
  ]);

  const {
    acknowledgedBasis,
    hasAcknowledgedLoss,
    setLossAcknowledged,
    warningNeedsAcknowledgement,
  } = useLossAcknowledgement(currentLossFigures);

  // if none have returned a resulting quote, find some error
  const someError = useMemo(
    () =>
      !isOneSuccessful &&
      isOneErrored &&
      quoteResults.every(({ isLoading }) => !isLoading)
        ? quoteResults.find((quoteResult) => Boolean(quoteResult.error))?.error
        : undefined,
    [isOneSuccessful, isOneErrored, quoteResults]
  );

  // If the selected bridge provider is not found in the results, select the best quote provider
  const isBridgeProviderNotFound = !quoteResults.some(
    ({ data }) => data?.provider.id === selectedBridgeProvider
  );

  // Selected during render; converges because the next render sees the
  // selection equal to the best quote's provider, which is in the results.
  if (
    !!bestQuote &&
    !isTxPending &&
    ((bestQuote.provider.id !== selectedBridgeProvider &&
      !isBridgeProviderControlledMode) ||
      isBridgeProviderNotFound)
  ) {
    setSelectedBridgeProvider(bestQuote.provider.id);
  }

  // Check if value loss during transfer is too high (Skip bridge specific)
  // Skip returns InsufficientLiquidityError when the route's USD value
  // difference is too large (thin liquidity) or it cannot price the route
  const isValueLossTooHigh = useMemo(() => {
    if (!someError?.message) return false;

    return someError.message
      .toLowerCase()
      .includes("insufficientliquidityerror");
  }, [someError]);

  // Check if transfer amount is insufficient to cover bridge/network fees
  // This combines two checks:
  // 1. Bridge provider errors (server-side) - when bridge returns InsufficientAmountError
  // 2. Client-side calculation - when input amount minus fees is <= 0
  const isInsufficientFee = useMemo(() => {
    const errorMsg = someError?.message.toLowerCase() ?? "";

    // Check for bridge provider error responses
    // These errors come from the getQuoteByBridge edge function
    if (someError?.message.includes("InsufficientAmountError" as BridgeError))
      return true;

    // Check for specific error message patterns from various bridge providers
    if (
      errorMsg.includes("input amount is too low to cover") ||
      errorMsg.includes("amount is too low") ||
      errorMsg.includes("insufficient amount")
    ) {
      return true;
    }

    // Client-side calculation: check if user has enough to cover fees
    if (!inputCoin || !selectedQuote || !selectedQuote.gasCost) return false;

    const isGasSameAsset = isSameCoinDenom(inputCoin, selectedQuote.gasCost);
    const isFeeSameAsset = isSameCoinDenom(
      inputCoin,
      selectedQuote.transferFee
    );
    const inputAmount = inputCoin.toDec();

    // Additive fees (e.g. Skip EVM bridge fees) are charged on top of the input,
    // so the wallet must fund input + fee + gas. Compare that against the
    // balance rather than deducting from the input — otherwise a manual amount
    // (or a max on a dust balance) passes validation but fails at signing.
    // Cross-denom coverage (native fee/gas vs a token input) is tracked in
    // MTN-216.
    if (selectedQuote.isAdditiveFee && availableBalance) {
      let requiredAmount = inputAmount;
      if (isFeeSameAsset) {
        requiredAmount = requiredAmount.add(selectedQuote.transferFee.toDec());
      }
      if (isGasSameAsset) {
        requiredAmount = requiredAmount.add(selectedQuote.gasCost.toDec());
      }
      return requiredAmount.gt(availableBalance.toDec());
    }

    let totalFeeCoinAmount = new Dec(0);
    if (isGasSameAsset) {
      totalFeeCoinAmount = totalFeeCoinAmount.add(
        selectedQuote.gasCost.toDec()
      );
    }
    if (isFeeSameAsset) {
      totalFeeCoinAmount = totalFeeCoinAmount.add(
        selectedQuote.transferFee.toDec()
      );
    }

    if (isGasSameAsset || isFeeSameAsset) {
      const maxAmount = inputAmount.sub(totalFeeCoinAmount);

      if (maxAmount.isNegative() || maxAmount.isZero()) return true;
    }

    return false;
  }, [someError, inputCoin, selectedQuote, availableBalance]);

  // Extract fee details from error message if available (for bridge amount errors)
  const insufficientFeeDetails = useMemo(() => {
    if (!isInsufficientFee || !someError?.message) return null;
    return extractFeeDetailsFromError(someError.message);
  }, [isInsufficientFee, someError]);

  // Server (`getQuoteByBridge`) tags Osmosis-source withdrawals that fail
  // because the user's account holds no fee token with sufficient balance with
  // the `INSUFFICIENT_FEE_TOKENS_OSMOSIS_MARKER` marker so we can render the
  // dedicated shared warning instead of the generic "Something isn't working"
  // box.
  const hasInsufficientFeeTokensForOsmosis = useMemo(() => {
    return (
      someError?.message?.includes(INSUFFICIENT_FEE_TOKENS_OSMOSIS_MARKER) ??
      false
    );
  }, [someError]);

  const isInvalidAddress = useMemo(() => {
    return someError?.message.includes("taproot");
  }, [someError]);

  const bridgeTransaction =
    api.bridgeTransfer.getTransactionRequestByBridge.useQuery(
      {
        ...(quoteParams as Required<typeof quoteParams>),
        fromAmount: inputAmount.toString(),
        bridge: selectedBridgeProvider!,
      },
      {
        /**
         * If there is no transaction request data, fetch it.
         */
        enabled:
          Boolean(selectedQuote) &&
          Boolean(selectedBridgeProvider) &&
          !selectedQuote?.transactionRequest &&
          inputAmount.isPositive() &&
          !isInsufficientBal &&
          !isInsufficientFee &&
          !isValueLossTooHigh &&
          Object.values(quoteParams).every((param) => !isNil(param)),
        refetchInterval: 30 * 1000, // 30 seconds
      }
    );

  useUnmount(() => {
    setSelectedBridgeProvider(null);
    setBridgeProviderControlledMode(false);
  });

  const [transferInitiated, setTransferInitiated] = useState(false);
  const trackTransferStatus = useCallback(
    ({
      sendTxHash,
      quote,
      pendingStep,
      solanaRecentBlockhash,
    }: {
      sendTxHash: string;
      quote: NonNullable<typeof selectedQuote>["quote"];
      /** Set for multi-tx transfers still awaiting a later user-signed step. */
      pendingStep?: TxSnapshot["pendingStep"];
      /** Set when `sendTxHash` is a Solana signature. */
      solanaRecentBlockhash?: string;
    }): boolean => {
      if (
        inputAmountRaw !== "" &&
        availableBalance &&
        inputCoin &&
        fromAsset &&
        toAsset &&
        fromChain &&
        toChain &&
        fromAddress &&
        toAddress
      ) {
        transferHistoryStore.pushTxNow({
          createdAtUnix: dayjs().unix(),
          direction,
          fromAsset: {
            ...fromAsset,
            amount: inputCoin.trim(true).toCoin().amount,
          },
          fromAddress,
          toAddress,
          fromChain,
          toChain,
          toAsset,
          provider: quote.provider.id,
          osmoBech32Address: (isWithdraw ? fromAddress : toAddress) ?? "", // use osmosis account for account keys (vs any EVM account),
          sendTxHash,
          status: "pending",
          type: "bridge-transfer",
          estimatedArrivalUnix: dayjs().unix() + quote.estimatedTime,
          ...(quote.viaAxelar === false ? { viaAxelar: false } : {}),
          networkFee: quote.estimatedGasFee
            ? {
                address: quote.estimatedGasFee.amount.currency.coinMinimalDenom,
                denom: quote.estimatedGasFee.amount.currency.coinDenom,
                decimals: quote.estimatedGasFee.amount.currency.coinDecimals,
                amount: quote.estimatedGasFee.amount.toCoin().amount,
              }
            : undefined,
          providerFee: quote.transferFee
            ? {
                denom: quote.transferFee.amount.currency.coinDenom,
                address: quote.transferFee.amount.currency.coinMinimalDenom,
                decimals: quote.transferFee.amount.currency.coinDecimals,
                amount: quote.transferFee.amount.toCoin().amount,
                ...(quote.transferFee.isUnknown ? { isUnknown: true } : {}),
              }
            : undefined,
          quoteId: quote.quoteId,
          pendingStep,
          solanaRecentBlockhash,
        });
        return true;
      }
      // Reports whether the entry was actually recorded: the multi-tx flow
      // must know, since its final step refuses to sign without a persisted
      // record to guard against double-signing.
      return false;
    },
    [
      availableBalance,
      direction,
      fromAddress,
      fromAsset,
      fromChain,
      inputAmountRaw,
      inputCoin,
      isWithdraw,
      toAddress,
      toAsset,
      toChain,
      transferHistoryStore,
    ]
  );

  // close modal when initial transaction is committed
  useEffect(() => {
    if (transferInitiated && !isTxPending) {
      onRequestClose();
    }
  }, [isTxPending, onRequestClose, transferInitiated]);

  const [isApprovingToken, setIsApprovingToken] = useState(false);
  const { getIntermediateAccount, signFinalStep } = useMultiTxFinalStep();

  /** Signs and broadcasts an EVM bridge tx — including any required ERC20
   *  approval — resolving with the tx hash once it's included in a block. */
  const sendEvmBridgeTx = async (
    transactionRequest: EvmBridgeTransactionRequest,
    /** Called with the tx hash as soon as the wallet broadcasts, before the
     *  receipt is awaited. */
    onBroadcast?: (txHash: Address) => void
  ): Promise<Address> => {
    if (!isEvmWalletConnected || !evmAddress || !evmConnector)
      throw new Error("No ETH wallet account is connected");
    if (!currentEvmChain)
      throw new Error("No EVM chain selected or chain is unsupported");

    const publicClient = createPublicClient({
      transport: getClientEvmRpcTransport(currentEvmChain),
      chain: currentEvmChain,
    });
    const chainId = currentEvmChain.id;

    // viem RETURNS (not throws) for a tx that reverted onchain, and rejects
    // the whole wait on a single RPC error or its 3 minute timeout. Only the
    // revert proves a failure; a rejected wait means the tx's status is
    // unknown.
    const waitForEvmReceipt = async (hash: Address) => {
      const receipt = await waitForTransactionReceipt(publicClient, {
        hash,
      }).catch(() => {
        throw new EvmTxStatusUnknownError(hash, chainId);
      });
      if (receipt.status === "reverted") {
        throw new EvmTxRevertedError(hash);
      }
    };

    /**
     * This occurs when users haven't given permission to the bridge smart contract to use their tokens.
     */
    if (transactionRequest.approvalTransactionRequest) {
      setIsApprovingToken(true);

      const approveTxHash = await sendTransactionAsync(
        {
          to: transactionRequest.approvalTransactionRequest.to as Address,
          account: evmAddress,
          data: transactionRequest.approvalTransactionRequest.data as Address,
        },
        {
          onError: () => {
            setIsApprovingToken(false);
          },
        }
      );

      await waitForEvmReceipt(approveTxHash).catch((e) => {
        // the approval may still land: refresh the quotes so a second
        // Confirm doesn't ask for another approval once it has
        if (e instanceof EvmTxStatusUnknownError) {
          void Promise.all(quoteResults.map((q) => q.refetch()));
        }
        throw e;
      });

      for (const quoteResult of quoteResults) {
        await quoteResult.refetch();
      }
      setIsApprovingToken(false);
    }

    // wagmi 3 types the fee fields as a union (legacy `gasPrice` xor EIP-1559
    // fields). The provider's request carries any of them, so the type is
    // asserted to keep the request passed through exactly as before.
    const sendTxHash = await sendTransactionAsync({
      to: transactionRequest.to,
      account: evmAddress,
      value: transactionRequest?.value
        ? BigInt(transactionRequest.value)
        : undefined,
      data: transactionRequest.data,
      gas: transactionRequest.gas ? BigInt(transactionRequest.gas) : undefined,
      gasPrice: transactionRequest.gasPrice
        ? BigInt(transactionRequest.gasPrice)
        : undefined,
      maxFeePerGas: transactionRequest.maxFeePerGas
        ? BigInt(transactionRequest.maxFeePerGas)
        : undefined,
      maxPriorityFeePerGas: transactionRequest.maxPriorityFeePerGas
        ? BigInt(transactionRequest.maxPriorityFeePerGas)
        : undefined,
    } as Parameters<typeof sendTransactionAsync>[0]);

    // The tx is on its way the moment the wallet returns a hash: give the
    // caller the chance to persist it BEFORE waiting on the receipt, so
    // closing the app during confirmation can't lose the record.
    onBroadcast?.(sendTxHash);

    setIsBroadcastingTx(true);

    // A reverted first step must surface as a failure: for multi-tx
    // transfers the entry was already persisted at broadcast, and without
    // this it would sit "pending" forever with a Continue that can never
    // work.
    await waitForEvmReceipt(sendTxHash);

    return sendTxHash;
  };

  /**
   * EVM transactions carry no auth-memo field (`EvmBridgeTransactionRequest`
   * is only to/data/value/gas), so the warn-accept memo stamp (MTN-137)
   * cannot be recorded on this path. The acknowledgement gate itself still
   * applies — only the on-chain forensic proof is unavailable.
   */
  const signAndBroadcastEvmTx = async (
    quote: NonNullable<typeof selectedQuote>["quote"]
  ) => {
    const transactionRequest =
      quote.transactionRequest as EvmBridgeTransactionRequest;
    let broadcastHash: Address | undefined;
    try {
      const sendTxHash = await sendEvmBridgeTx(
        transactionRequest,
        (txHash) => (broadcastHash = txHash)
      );

      trackTransferStatus({
        quote,
        sendTxHash,
      });

      // TODO: Investigate if this is still needed
      //   setLastDepositAccountEvmAddress(ethWalletClient.accountAddress!);

      onTransferProp?.();
      setTransferInitiated(true);
    } catch (e) {
      if (e instanceof EvmTxStatusUnknownError) {
        // The transfer was broadcast but its receipt couldn't be fetched: it
        // may still land, so record it and let the provider's status
        // tracking settle it instead of reporting a failure the user might
        // answer by sending again.
        if (e.txHash === broadcastHash) {
          trackTransferStatus({ quote, sendTxHash: e.txHash });
          onTransferProp?.();
          setTransferInitiated(true);
        }
        displayToast(getEvmTxStatusUnknownToastContent(e), ToastType.ERROR);
        return;
      }
      const error = e as BaseError;
      const toastContent = getWagmiToastErrorMessage({
        error,
        t,
        walletName: evmConnector?.name ?? "",
      });
      displayToast(toastContent, ToastType.ERROR);
    } finally {
      setIsApprovingToken(false);
      setIsBroadcastingTx(false);
    }
  };

  /**
   * Executes a multi-transaction route. The intermediate signer is
   * preflighted BEFORE the irreversible first transaction: the wallet must
   * connect on the intermediate chain, its account there must match the
   * address the quote's transactions were built against, and the final
   * step's fee token must be funded when it isn't paid from the arriving
   * funds. Then: sign the first tx (EVM, or Solana via Phantom), wait for
   * the funds to reach the
   * intermediate chain, and rebuild + sign the final step there. Closing
   * the modal mid-flow is safe: the transfer persists with its pending step
   * and can be resumed from history.
   */
  const signAndBroadcastMultiTx = async (
    quote: NonNullable<typeof selectedQuote>["quote"],
    transactionSteps: NonNullable<
      NonNullable<typeof selectedQuote>["quote"]["transactionSteps"]
    >
  ) => {
    const [firstStep, ...laterSteps] = transactionSteps;
    const finalStep = laterSteps[0];
    // Multi-tx routes Skip returns today have one first step signed on the
    // source chain (an EVM burn, or a Solana burn signed with Phantom) and
    // one final cosmos step; refuse anything else rather than executing a
    // partial route.
    if (
      (firstStep.type !== "evm" && firstStep.type !== "solana") ||
      laterSteps.length !== 1 ||
      finalStep.type !== "cosmos" ||
      typeof finalStep.chainId !== "string"
    ) {
      displayToast(
        {
          titleTranslationKey: "transfer.somethingIsntWorking",
          captionTranslationKey: "transfer.sorryForTheInconvenience",
        },
        ToastType.ERROR
      );
      return;
    }
    const finalStepChainId = finalStep.chainId;
    const finalStepPrettyName =
      ChainList.find((c) => c.chain_id === finalStepChainId)?.prettyName ??
      finalStepChainId;
    // set the moment the first tx leaves the wallet: the error handling
    // below must know whether an entry keyed on it was already persisted
    let firstStepBroadcastHash: string | undefined;
    let entryRecorded = false;

    try {
      // ---- Preflight the intermediate signer; nothing irreversible yet ----
      // Enter the flow state immediately: the preflight can pop wallet
      // prompts (chain connect), and the review screen hides its exit and
      // disables Confirm while a phase is set.
      setMultiTxPhase("preflight");
      const senderAddress = await getIntermediateAccount(finalStepChainId);
      // The quote's transactions were built against a derived intermediate
      // address. If the wallet can't provide an account there, or provides a
      // DIFFERENT one, the first tx would route funds through an account the
      // user doesn't control — abort before anything is sent.
      const draftSender = (
        finalStep.msgs[0]?.value as { sender?: string } | undefined
      )?.sender;
      if (!senderAddress || !draftSender || draftSender !== senderAddress) {
        displayToast(
          {
            titleTranslationKey: "transfer.multiTxWrongAccountTitle",
            captionTranslationKey: [
              "transfer.multiTxWrongAccount",
              { chain: finalStepPrettyName },
            ],
          },
          ToastType.ERROR
        );
        return;
      }
      // The funds this step will move on the intermediate chain: the token
      // of the drafted final msg (same chain and minimal denom as the fee).
      const draftToken = (
        finalStep.msgs[0]?.value as
          | { token?: { denom?: string; amount?: string } }
          | undefined
      )?.token;

      // When the final step's fee isn't paid from the arriving funds (fee
      // denom differs from the token the step moves, e.g. INJ on
      // Injective), the account there must already hold the fee token. When
      // they match, no balance to check yet: the fee is sized to the
      // route's fee reserve when the step is built for signing.
      const stepGasFee = finalStep.gasFee;
      if (stepGasFee && stepGasFee.denom !== draftToken?.denom) {
        const balance = await getChainBalance({
          chainId: finalStepChainId,
          address: senderAddress,
          denom: stepGasFee.denom,
        });
        // Fail closed on an unreadable balance: this runs BEFORE anything
        // irreversible and is cheap to retry, so not knowing whether the
        // fee token is funded must block, not proceed.
        if (balance === undefined) {
          displayToast(
            {
              titleTranslationKey: "transfer.somethingIsntWorking",
              captionTranslationKey: "transfer.sorryForTheInconvenience",
            },
            ToastType.ERROR
          );
          return;
        }
        if (balance < BigInt(stepGasFee.amount)) {
          displayToast(
            {
              titleTranslationKey: "transfer.insufficientFundsForFees",
              captionTranslationKey: [
                "transfer.multiTxGasWarning",
                {
                  denom: displayFeeDenom(finalStepChainId, stepGasFee.denom),
                  chain: finalStepPrettyName,
                },
              ],
            },
            ToastType.ERROR
          );
          return;
        }
      }

      // draftToken also feeds the resume-time sanity check. Replay
      // protection does NOT come from balances (shared state that changes
      // for unrelated reasons): it comes from the persisted history store,
      // which the signing session updates at final-step broadcast and any
      // stale session re-reads before signing (syncPendingStepFromStorage).

      // ---- Step 1: the source-chain transaction (EVM or Solana) ----
      // Persist the resumable entry (with the quoted route, so the final
      // step can be rebuilt after a reload) the moment the wallet returns a
      // hash: the funds are en route from broadcast, so waiting for the
      // receipt to record it would lose the resume record if the app
      // closes during confirmation.
      const onFirstStepBroadcast = (
        broadcastHash: string,
        solanaRecentBlockhash?: string
      ) => {
        firstStepBroadcastHash = broadcastHash;
        entryRecorded = trackTransferStatus({
          quote,
          sendTxHash: broadcastHash,
          solanaRecentBlockhash,
          pendingStep: {
            chainId: finalStepChainId,
            prettyName: finalStepPrettyName,
            stepIndex: 2,
            totalSteps: transactionSteps.length,
            priorStepTxHash: broadcastHash,
            routeData: quote.multiTxRouteData,
            intermediateAddress: senderAddress,
            expectedArrival:
              draftToken?.denom && draftToken?.amount
                ? { denom: draftToken.denom, amount: draftToken.amount }
                : undefined,
          },
        });
      };
      const sendTxHash =
        firstStep.type === "evm"
          ? await sendEvmBridgeTx(firstStep, onFirstStepBroadcast)
          : await sendSolanaBridgeTx(firstStep, onFirstStepBroadcast);
      setIsBroadcastingTx(false);

      // The persisted entry is the replay guard the final step refuses to
      // sign without, and the only recovery surface if this session ends:
      // if it wasn't recorded, say so loudly instead of dead-ending later.
      if (!entryRecorded) {
        console.error("Multi-tx transfer entry was not recorded at broadcast");
        displayToast(
          {
            titleTranslationKey: "transfer.somethingIsntWorking",
            captionTranslationKey: [
              "transfer.multiTxRecordFailed",
              { chain: finalStepPrettyName },
            ],
          },
          ToastType.ERROR
        );
        return;
      }
      // ...and durable, not just in memory: the final step's signing guard
      // reads PERSISTED storage, and storage is the only recovery surface
      // if this session ends. The autorun persist is fire-and-forget, so
      // await an explicit write before relying on it.
      try {
        await transferHistoryStore.persistNow();
      } catch (e) {
        console.error("Multi-tx transfer entry could not be persisted", e);
        displayToast(
          {
            titleTranslationKey: "transfer.somethingIsntWorking",
            captionTranslationKey: [
              "transfer.multiTxRecordFailed",
              { chain: finalStepPrettyName },
            ],
          },
          ToastType.ERROR
        );
        return;
      }

      setMultiTxPhase("waiting-arrival");
      const arrival = await waitForSkipStepArrival({
        chainId: String(fromChain?.chainId ?? firstStep.chainId),
        txHash: sendTxHash,
        isActive: () => isMountedRef.current,
        // Skip abandoning a landed Solana burn is a tracking timeout, not
        // proof the funds are gone: keep the entry resumable (matches the
        // resume flow in use-multi-tx-step).
        abandonedIsFailed: firstStep.type !== "solana",
      });
      // the user closed the modal: leave the resumable entry in history
      if (arrival === "aborted" || arrival === "pending") return;
      if (arrival === "failed") {
        transferHistoryStore.receiveNewTxStatus(
          sendTxHash,
          "failed",
          undefined
        );
        return;
      }

      // ---- Step 2: the intermediate-chain transaction ----
      setMultiTxPhase("step2-signing");
      await signFinalStep({
        bridge: quote.provider.id,
        quoteParams: {
          ...(quoteParams as Required<typeof quoteParams>),
          fromAmount: quote.input.amount.toCoin().amount,
        },
        stepChainId: finalStepChainId,
        senderAddress,
        routeData: quote.multiTxRouteData,
        priorStepTxHash: sendTxHash,
        onBroadcasted: () => setIsBroadcastingTx(true),
        onBroadcastFailed: () => setIsBroadcastingTx(false),
        onFulfilled: () => {
          onTransferProp?.();
          setTransferInitiated(true);
        },
      });
    } catch (e) {
      // The final step was accepted, and its entry advanced at broadcast, but
      // its result couldn't be confirmed. The tx client already showed the
      // status-unknown toast, and the entry's tracker settles it.
      if (e instanceof TxStatusUnknownError) {
        onTransferProp?.();
        setTransferInitiated(true);
        return;
      }
      // The first step was broadcast but its receipt couldn't be fetched.
      // Close the flow so Confirm can't sign a second burn while this one
      // may still land; the entry recorded at broadcast stays resumable
      // from history. If it wasn't recorded, there is no Continue to offer:
      // say so, as the confirmed path does.
      if (
        e instanceof EvmTxStatusUnknownError &&
        e.txHash === firstStepBroadcastHash
      ) {
        displayToast(getEvmTxStatusUnknownToastContent(e), ToastType.ERROR);
        if (!entryRecorded) {
          console.error(
            "Multi-tx transfer entry was not recorded at broadcast"
          );
          displayToast(
            {
              titleTranslationKey: "transfer.somethingIsntWorking",
              captionTranslationKey: [
                "transfer.multiTxRecordFailed",
                { chain: finalStepPrettyName },
              ],
            },
            ToastType.ERROR
          );
        }
        onTransferProp?.();
        setTransferInitiated(true);
        return;
      }
      // A first tx that definitively failed (an EVM revert, or a Solana tx
      // that errored or expired before landing) moved nothing: the entry
      // persisted at broadcast must not stay "pending" with a Continue that
      // can never work.
      if (
        (e instanceof EvmTxRevertedError || e instanceof SolanaTxFailedError) &&
        e.txHash === firstStepBroadcastHash
      ) {
        transferHistoryStore.receiveNewTxStatus(e.txHash, "failed", undefined);
      }
      // Named multi-tx failures (route expired, fee shortfall) carry
      // specific recovery copy shared with the resume flow; the funds are
      // on the intermediate chain and the entry stays resumable from
      // history. An approval whose receipt couldn't be fetched is not a
      // failure either: nothing was recorded, so point to the explorer.
      // Everything else gets the wallet-error mapping for the wallet that
      // was signing (Phantom errors are not wagmi errors).
      const multiTxToast = getMultiTxErrorToastContent(e, finalStepPrettyName);
      displayToast(
        multiTxToast ??
          (e instanceof EvmTxStatusUnknownError
            ? getEvmTxStatusUnknownToastContent(e)
            : firstStep.type === "solana"
              ? getSolanaErrorToastContent(e)
              : getWagmiToastErrorMessage({
                  error: e as BaseError,
                  t,
                  walletName: evmConnector?.name ?? "",
                })),
        ToastType.ERROR
      );
      if (e instanceof SolanaPreflightError && e.reason === "expired") {
        for (const quoteResult of quoteResults) void quoteResult.refetch();
      }
    } finally {
      setIsApprovingToken(false);
      setIsBroadcastingTx(false);
      setMultiTxPhase(undefined);
    }
  };

  /**
   * Signs and sends a Skip-built Solana transaction with Phantom, resolving
   * with its signature once it has landed. The Solana counterpart of
   * `sendEvmBridgeTx`: `onBroadcast` fires the moment the wallet submits it,
   * before confirmation, so callers can persist it.
   *
   * Throws `SolanaTxFailedError` only when the outcome is definite (failed
   * on-chain, or dropped with an expired blockhash). An outcome it cannot
   * prove within the watch resolves normally, and the caller's own status
   * tracking takes over: treating "can't tell yet" as a failure would mark
   * a transfer failed that may still land.
   */
  const sendSolanaBridgeTx = async (
    transactionRequest: SolanaBridgeTransactionRequest,
    onBroadcast?: (signature: string, recentBlockhash?: string) => void
  ): Promise<string> => {
    const phantom = getPhantomProvider();
    if (!phantom || !phantomAddress) {
      throw new Error("No Phantom wallet connected");
    }
    // The Skip-built transaction is bound to a specific signer. If the user
    // switched Phantom accounts after this quote was built, the refreshed
    // quote (keyed on fromAddress) replaces it momentarily; never ask the
    // wrong account to sign.
    if (transactionRequest.signerAddress !== phantomAddress) {
      throw new Error(
        "Connected Phantom account does not match the quoted signer"
      );
    }

    const { Connection, Transaction, VersionedTransaction } =
      await import("@solana/web3.js");
    // A plain Uint8Array: since TypeScript 5.9, Buffer (Uint8Array<ArrayBufferLike>)
    // no longer satisfies web3.js's Uint8Array<ArrayBuffer> parameters.
    const txBytes = new Uint8Array(
      Buffer.from(transactionRequest.txBase64, "base64")
    );
    let solanaTx: Transaction | VersionedTransaction;
    let recentBlockhash: string | undefined;
    try {
      const versioned = VersionedTransaction.deserialize(txBytes);
      solanaTx = versioned;
      recentBlockhash = versioned.message.recentBlockhash;
    } catch {
      const legacy = Transaction.from(txBytes);
      solanaTx = legacy;
      recentBlockhash = legacy.recentBlockhash ?? undefined;
    }

    // Preflight by simulation BEFORE opening the wallet: a payer without SOL
    // (the burn also funds rent for the account it creates, which the quoted
    // fee excludes) or an expired blockhash can only fail, and opening
    // Phantom for it wastes the user's time. Signature checks are skipped
    // since the user has not signed yet. An unanswerable simulation is not a
    // reason to block: Phantom simulates again before signing.
    const simulation = await clientSolanaRpc<{
      value?: { err?: unknown; logs?: string[] | null };
    }>("simulateTransaction", [
      transactionRequest.txBase64,
      {
        encoding: "base64",
        sigVerify: false,
        replaceRecentBlockhash: false,
        commitment: "processed",
      },
    ]).catch(() => undefined);
    if (simulation?.value) {
      const preflight = classifySolanaSimulation(
        simulation.value.err,
        simulation.value.logs
      );
      if (preflight !== "ok") throw new SolanaPreflightError(preflight);
    }

    // Sending (when Phantom lacks signAndSendTransaction) and watching go
    // through the app's RPC route, which holds the provider key.
    const connection = new Connection(getSolanaRpcProxyUrl(), "confirmed");
    let signature: string;
    if (phantom.signAndSendTransaction) {
      ({ signature } = await phantom.signAndSendTransaction(solanaTx));
    } else if (phantom.signTransaction) {
      const signed = await phantom.signTransaction(solanaTx);
      signature = await connection.sendRawTransaction(signed.serialize());
    } else {
      throw new Error("Phantom provider cannot sign transactions");
    }

    onBroadcast?.(signature, recentBlockhash);
    setIsBroadcastingTx(true);

    const outcome = await waitForSolanaSignature({
      getStatus: async (searchHistory) =>
        (
          await connection.getSignatureStatuses([signature], {
            searchTransactionHistory: searchHistory,
          })
        ).value[0],
      isBlockhashValid: recentBlockhash
        ? async () =>
            (
              await connection.isBlockhashValid(recentBlockhash!, {
                commitment: "confirmed",
              })
            ).value
        : undefined,
    });
    if (outcome === "failed" || outcome === "dropped") {
      throw new SolanaTxFailedError(signature, outcome);
    }
    return signature;
  };

  const signAndBroadcastSolanaTx = async (
    quote: NonNullable<typeof selectedQuote>["quote"]
  ) => {
    const transactionRequest =
      quote.transactionRequest as SolanaBridgeTransactionRequest;
    if (solanaTxInFlightRef.current) return; // already signing
    solanaTxInFlightRef.current = true;
    setIsAwaitingSolanaSignature(true);
    let broadcastSignature: string | undefined;
    try {
      // Record the transfer the moment it is submitted, as the EVM and
      // multi-tx paths do: the funds are en route from broadcast, and
      // waiting for confirmation to record it would lose the history entry
      // if the app closes meanwhile.
      await sendSolanaBridgeTx(
        transactionRequest,
        (signature, solanaRecentBlockhash) => {
          broadcastSignature = signature;
          trackTransferStatus({
            quote,
            sendTxHash: signature,
            solanaRecentBlockhash,
          });
        }
      );

      onTransferProp?.();
      setTransferInitiated(true);
    } catch (e) {
      console.error("Solana transaction failed", e);
      // Definitely failed after being recorded: resolve the entry instead
      // of leaving it pending on a transaction that can no longer land.
      if (e instanceof SolanaTxFailedError && e.txHash === broadcastSignature) {
        transferHistoryStore.receiveNewTxStatus(e.txHash, "failed", undefined);
      }
      displayToast(getSolanaErrorToastContent(e), ToastType.ERROR);
      // An expired transaction can only be replaced by a fresh quote.
      if (e instanceof SolanaPreflightError && e.reason === "expired") {
        for (const quoteResult of quoteResults) void quoteResult.refetch();
      }
    } finally {
      solanaTxInFlightRef.current = false;
      setIsAwaitingSolanaSignature(false);
      setIsBroadcastingTx(false);
    }
  };

  const signAndBroadcastCosmosTx = async (
    quote: NonNullable<typeof selectedQuote>["quote"]
  ) => {
    if (!fromChain || fromChain?.chainType !== "cosmos") {
      throw new Error("Initiating chain is not cosmos");
    }
    const transactionRequest =
      quote.transactionRequest as CosmosBridgeTransactionRequest;
    const gasFee = transactionRequest.gasFee;

    // Warn-accept flags for the tx auth memo (MTN-137), stamped from the
    // frozen acknowledged basis — the sign-time guard in `onTransfer` has
    // already ensured the basis is fresh for the quote being signed.
    const memoFlags = deriveBridgeMemoFlags(acknowledgedBasis);

    return getChainWallet(fromChain.chainId).signAndBroadcast(
      `${fromChain.chainId}:${fromAsset?.denom} -> ${toChain?.chainId}:${toAsset?.denom}`,
      transactionRequest.msgs,
      "",
      // Setting the fee from the transaction request
      // ensures the user is using the same fee token & amount as seen in the quote.
      // If not present, it will be estimated & the token will be chosen by our logic.
      gasFee
        ? {
            gas: gasFee.gas,
            amount: [
              {
                denom: gasFee.denom,
                amount: gasFee.amount,
              },
            ],
          }
        : undefined,
      {
        preferNoSetFee: Boolean(gasFee),
        // On the amino path the wallet-returned memo is what gets encoded —
        // don't let wallets offer to edit/drop the warn-accept proof.
        ...(memoFlags && { preferNoSetMemo: true }),
      },
      {
        onBroadcastFailed: (e?: Error) => {
          // Accepted, but its result couldn't be confirmed: the funds may be
          // en route, so record the transfer as onFulfill would and let its
          // status tracker settle it.
          if (e instanceof TxStatusUnknownError) {
            trackTransferStatus({
              // onFulfill's hashes are lowercase too.
              sendTxHash: e.txHash.toLowerCase(),
              quote,
            });
            onTransferProp?.();
            setTransferInitiated(true);
            return;
          }
          setIsBroadcastingTx(false);
        },
        onBroadcasted: () => setIsBroadcastingTx(true),

        onFulfill: (tx: DeliverTxResponse) => {
          if (tx.code == null || tx.code === 0) {
            trackTransferStatus({
              sendTxHash: tx.transactionHash,
              quote,
            });

            onTransferProp?.();
            setTransferInitiated(true);
          } else {
            setIsBroadcastingTx(false);
          }
        },
      },
      memoFlags
    );
  };

  const onTransfer = async () => {
    // Last-line guard: a warned transfer must hold a fresh acknowledgement at
    // the moment of signing. The disabled state of the confirm button is
    // advisory rendering — a 30s refetch or provider auto-switch can land
    // between the last render and the click, so the acknowledgement is
    // re-validated synchronously here against the figures that will be signed.
    if (needsAcknowledgement(acknowledgedBasis, currentLossFigures)) {
      setLossAcknowledged(false);
      displayToast(
        {
          titleTranslationKey: "transfer.quoteUpdatedTitle",
          captionTranslationKey: "transfer.quoteUpdatedCaption",
        },
        ToastType.ERROR
      );
      return;
    }

    const transactionRequest =
      selectedQuote?.transactionRequest ??
      bridgeTransaction.data?.transactionRequest;
    const quote = selectedQuote?.quote;

    if (!transactionRequest || !quote) {
      console.error("No quote or transaction to use for transfer");
      return;
    }

    // multi-transaction route: step-through flow with its own error handling
    const transactionSteps = quote.transactionSteps;
    if (transactionSteps && transactionSteps.length > 1) {
      if (multiTxPhase || multiTxInFlightRef.current) return; // already mid-flow
      multiTxInFlightRef.current = true;
      try {
        await signAndBroadcastMultiTx(quote, transactionSteps).catch((e) => {
          console.error("multi-tx transfer failed", e);
          throw e;
        });
      } finally {
        multiTxInFlightRef.current = false;
      }
      return;
    }

    const tx =
      transactionRequest.type === "evm"
        ? signAndBroadcastEvmTx({ ...quote, transactionRequest })
        : transactionRequest.type === "solana"
          ? signAndBroadcastSolanaTx({ ...quote, transactionRequest })
          : signAndBroadcastCosmosTx({ ...quote, transactionRequest });

    await tx.catch((e) => {
      console.error(transactionRequest.type, "transaction failed", e);
      throw e;
    });
  };

  const hasNoQuotes = someError?.message.includes(
    "NoQuotesError" as BridgeError
  );
  const noAccountFound = someError?.message.includes(
    "AccountNotFoundError" as BridgeError
  );
  const warnUserOfSlippage = selectedQuote?.isSlippageTooHigh;
  const warnUserOfPriceImpact = selectedQuote?.isPriceImpactTooHigh;
  const warnUserOfUnknownSwapImpact = selectedQuote?.isSwapImpactUnknown;
  const isCorrectEvmChainSelected =
    fromChain?.chainType === "evm"
      ? currentEvmChainId === fromChain?.chainId
      : true;

  const isWrongEvmChainSelected =
    isDeposit && !isCorrectEvmChainSelected && fromChain?.chainType === "evm";

  /** Info about the selected quote's multi-tx route, when it needs more than
   *  one user-signed transaction. */
  const multiTxSteps = selectedQuote?.quote.transactionSteps;
  const multiTx = useMemo(() => {
    if (!multiTxSteps || multiTxSteps.length <= 1) return undefined;
    const finalStep = multiTxSteps[multiTxSteps.length - 1];
    const chainId =
      typeof finalStep.chainId === "string" ? finalStep.chainId : undefined;
    const gasFee = finalStep.type === "cosmos" ? finalStep.gasFee : undefined;
    // the token the final step's drafted msg moves, in the intermediate
    // chain's own minimal denom (same denom space as the fee)
    const draftDenom =
      finalStep.type === "cosmos"
        ? (
            finalStep.msgs[0]?.value as
              | { token?: { denom?: string } }
              | undefined
          )?.token?.denom
        : undefined;
    return {
      totalSteps: multiTxSteps.length,
      intermediateChainId: chainId,
      intermediatePrettyName:
        ChainList.find((c) => c.chain_id === chainId)?.prettyName ??
        chainId ??
        "",
      /** DISPLAY denom of the final step's network fee (e.g. USDC.n on
       *  noble-1, INJ on injective-1), so surfaces can warn when the
       *  account there must hold a different asset than the one being
       *  transferred. */
      finalStepGasFeeDenom:
        gasFee && chainId
          ? displayFeeDenom(chainId, gasFee.denom)
          : gasFee?.denom,
      /**
       * True when the final step's fee token differs from the token the
       * step itself moves — the arriving funds then can't pay the step's
       * own gas, so the user's account on the intermediate chain must hold
       * the fee token.
       */
      finalStepGasWarning: Boolean(gasFee && gasFee.denom !== draftDenom),
    };
  }, [multiTxSteps]);

  let errorBoxMessage: { heading: string; description: string } | undefined;
  /**
   * True only when a high-loss warning owns `errorBoxMessage` — i.e. no
   * higher-precedence error (insufficient fee, value loss, invalid address,
   * transaction-request failure, …) is active. This is the flag surfaces use
   * to decide whether to render the acknowledgement checkbox and unlock the
   * confirm button through it; using the raw warn flags instead would pair
   * the checkbox with the wrong copy and unlock past blocking errors.
   */
  let highLossWarningActive = false;
  if (hasInsufficientFeeTokensForOsmosis) {
    // Surface this case via the dedicated warning component rendered by the
    // consumer (amount-screen). We still set a fallback text-only errorBox to
    // keep `userCanAdvance` gating consistent for surfaces that don't render
    // the dedicated component.
    errorBoxMessage = {
      heading: t("errors.insufficientFeeTokens.title"),
      description: t("errors.insufficientFeeTokens.body"),
    };
  } else if (isValueLossTooHigh) {
    errorBoxMessage = {
      heading: t("transfer.routeLiquidityTooLow"),
      description: t("transfer.routeLiquidityTooLowBody"),
    };
  } else if (isInsufficientFee) {
    errorBoxMessage = {
      heading: t("transfer.insufficientFundsForFees"),
      description: insufficientFeeDetails
        ? t("transfer.youNeedFundsToPayWithFee", {
            chain:
              (isWithdraw ? toChain?.prettyName : fromChain?.prettyName) ?? "",
            feeAmount: insufficientFeeDetails.amount,
            feeCurrency: insufficientFeeDetails.currency,
          })
        : t("transfer.youNeedFundsToPay", {
            chain:
              (isWithdraw ? toChain?.prettyName : fromChain?.prettyName) ?? "",
          }),
    };
  } else if (hasNoQuotes) {
    errorBoxMessage = {
      heading: isWithdraw
        ? t("transfer.assetWithdrawalsToChainUnavailable", {
            asset: fromAsset?.denom ?? "",
            chain: toChain?.prettyName ?? "",
          })
        : t("transfer.assetsDepositsUnavailable", {
            asset: toAsset?.denom ?? "",
          }),
      description: isWithdraw
        ? t("transfer.noAvailableWithdrawals")
        : t("transfer.noAvailableDeposits"),
    };
  } else if (noAccountFound) {
    errorBoxMessage = {
      heading: t("transfer.accountNotFound"),
      description: t("transfer.sendFundsToAccount", {
        chain: (isWithdraw ? toChain?.prettyName : fromChain?.prettyName) ?? "",
        asset: (isWithdraw ? toAsset?.denom : fromAsset?.denom) ?? "",
      }),
    };
  } else if (isInvalidAddress) {
    errorBoxMessage = {
      heading: t("transfer.invalidAddress", {
        chain: toChain?.prettyName ?? "",
      }),
      description: t("taprootAddressNotSupported"),
    };
  } else if (someError) {
    // A quote request errored and no provider returned a usable quote. Surfaced
    // on both the amount (preview) and review screens via this shared message
    // (MTN-351) — friendlier and more actionable than the old generic
    // "something isn't working".
    errorBoxMessage = {
      heading: t("transfer.noQuotesAvailableTitle"),
      description: t("transfer.noQuotesAvailableDescription"),
    };
  } else if (bridgeTransaction.error) {
    errorBoxMessage = {
      heading: t("transfer.somethingIsntWorking"),
      description: t("transfer.sorryForTheInconvenience"),
    };
  } else if (
    !selectedQuote &&
    isBridgeProviderControlledMode &&
    dropdownQuotes.length > 0 &&
    !isSpeedQuoteHeld
  ) {
    // The user pinned a specific provider in the quote dropdown that now has no
    // quote for this amount, while other providers still do. Point them at the
    // other options rather than only the amount (MTN-351). Surfaced on both the
    // amount (preview) and review screens.
    errorBoxMessage = {
      heading: t("transfer.quoteProviderUnavailableTitle"),
      description: t("transfer.quoteProviderUnavailableDescription"),
    };
  } else if (warnUserOfSlippage) {
    highLossWarningActive = true;
    errorBoxMessage = {
      heading: t("transfer.slippageTooHighTitle"),
      description: t("transfer.slippageTooHighDescription"),
    };
  } else if (warnUserOfPriceImpact) {
    highLossWarningActive = true;
    errorBoxMessage = {
      heading: t("transfer.priceImpactTooHighTitle"),
      description: t("transfer.priceImpactTooHighDescription"),
    };
  } else if (warnUserOfUnknownSwapImpact) {
    highLossWarningActive = true;
    errorBoxMessage = {
      heading: t("transfer.unknownSwapImpactTitle"),
      description: t("transfer.unknownSwapImpactDescription"),
    };
  }
  // Insufficient balance is not part of the errorBox chain (it renders its
  // own inline error), so exclude it here explicitly: quote queries disable
  // while the balance is insufficient, and a stale warned quote must not let
  // the acknowledgement checkbox unlock a transfer the user cannot fund.
  if (isInsufficientBal) highLossWarningActive = false;

  let warningBoxMessage: { heading: string; description: string } | undefined;
  if (toAsset?.isUnstable) {
    warningBoxMessage = {
      heading: t("transfer.assetIsCurrentlyUnstable", { asset: toAsset.denom }),
      description: t("transfer.transferWillLikelyTakeLonger"),
    };
  }

  /** User can interact with any of the controls on the modal. */
  const isLoadingBridgeQuote =
    ((!isOneSuccessful ||
      quoteResults.every((quoteResult) => quoteResult.isLoading)) &&
      quoteResults.some((quoteResult) => quoteResult.fetchStatus !== "idle")) ||
    isSpeedQuoteHeld;
  const isLoadingAnyBridgeQuote = quoteResults.some(
    (quoteResult) => quoteResult.isLoading && quoteResult.fetchStatus !== "idle"
  );
  const isLoadingBridgeTransaction =
    bridgeTransaction.isLoading && bridgeTransaction.fetchStatus !== "idle";
  const isFromWalletConnected = isSourceWalletConnected({
    chainType: fromChain?.chainType,
    isEvmWalletConnected,
    isCosmosWalletConnected:
      fromChain?.chainType === "cosmos" ? isFromCosmosWalletConnected : false,
    phantomAddress,
  });
  const isDepositReady = isDeposit && isFromWalletConnected;
  const isWithdrawReady = direction === "withdraw";
  const userCanAdvance =
    (isDepositReady || isWithdrawReady) &&
    !isInsufficientFee &&
    !isValueLossTooHigh &&
    !isInsufficientBal &&
    !isLoadingBridgeQuote &&
    !isLoadingBridgeTransaction &&
    !isTxPending &&
    !multiTxPhase &&
    !errorBoxMessage &&
    Boolean(selectedQuote);

  let buttonText: string;
  if (highLossWarningActive) {
    buttonText = t("assets.transfer.transferAnyway");
  } else {
    buttonText =
      direction === "deposit"
        ? t("transfer.reviewDeposit")
        : t("transfer.reviewWithdraw");
  }

  let txButtonText: string | undefined;
  if (isApprovingToken) {
    txButtonText = t("assets.transfer.approving");
  } else if (multiTxPhase === "waiting-arrival") {
    txButtonText = t("transfer.multiTxWaitingForFunds", {
      chain: multiTx?.intermediatePrettyName ?? "",
    });
  } else if (multiTxPhase === "step2-signing" || multiTxPhase === "preflight") {
    txButtonText = t("assets.transfer.approveInWallet");
  } else if (isBroadcastingTx) {
    txButtonText = t("assets.transfer.sending");
  } else if (isTxPending) {
    txButtonText = t("assets.transfer.approveInWallet");
  }

  if (selectedQuote && !selectedQuote.expectedOutput) {
    throw new Error("Expected output is not defined.");
  }

  return {
    enabled: Boolean(bridges.length),

    txButtonText,
    buttonText,
    errorBoxMessage,
    warningBoxMessage,

    userCanAdvance,
    isTxPending,
    isApprovingToken,
    onTransfer,
    isWrongEvmChainSelected,

    /** Set when the selected quote needs more than one signed transaction. */
    multiTx,
    /** Phase of an in-flight multi-tx transfer, undefined otherwise. */
    multiTxPhase,

    isInsufficientFee,
    isInsufficientBal,
    warnUserOfSlippage,
    warnUserOfPriceImpact,
    warnUserOfUnknownSwapImpact,
    highLossWarningActive,

    acknowledgedBasis,
    hasAcknowledgedLoss,
    setLossAcknowledged,
    warningNeedsAcknowledgement,

    /** Per-provider quotes for the dropdown (see `dropdownQuotes`). */
    successfulQuotes: dropdownQuotes,
    isAllQuotesSuccessful: isAllSuccessful,
    selectedBridgeProvider,
    setSelectedBridgeProvider: onChangeBridgeProvider,

    /**
     * Set only when the user has a real speed choice: a fast quote that is
     * faster than the selected provider's quote and is not already the
     * default (see the selection rule). Drives the speed toggle.
     * `standardQuote` is what the toggle switches back to.
     */
    fastTransfer:
      fastTransferOption && selectedProviderQuoteQuery
        ? {
            standardQuote: selectedProviderQuoteQuery.data,
            fastQuote: fastTransferOption.data,
            isFastSelected: isFastTransferSelected,
            setFastSelected: setFastTransferSelected,
          }
        : undefined,

    selectedQuote,
    selectedQuoteUpdatedAt: selectedQuoteQuery?.dataUpdatedAt,
    refetchInterval,
    isLoadingBridgeQuote,
    isLoadingAnyBridgeQuote,
    isRefetchingQuote: selectedQuoteQuery?.isRefetching ?? false,
  };
};
