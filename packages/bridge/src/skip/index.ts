import type { Registry } from "@cosmjs/proto-signing";
import { cached } from "@osmosis-labs/server";
import {
  estimateGasFee,
  getDefaultGasPrice,
  makeExecuteCosmwasmContractMsg,
  makeIBCTransferMsg,
  simulateCosmosTxBody,
} from "@osmosis-labs/tx";
import { CosmosCounterparty, EVMCounterparty } from "@osmosis-labs/types";
import { Dec, DecUtils } from "@osmosis-labs/unit";
import {
  apiClient,
  EthereumChainInfo,
  getServerEvmRpcTransport,
  isNil,
  NativeEVMTokenConstantAddress,
  redactConfiguredEvmRpcUrls,
} from "@osmosis-labs/utils";
import {
  Address,
  createPublicClient,
  encodeFunctionData,
  encodePacked,
  erc20Abi,
  keccak256,
  maxUint256,
  numberToHex,
} from "viem";

import {
  BridgeFeeExceedsBudgetMessage,
  BridgeQuoteError,
  BridgeRouteExpiredMessage,
} from "../errors";
import {
  BridgeAsset,
  BridgeChain,
  BridgeExternalUrl,
  BridgeProvider,
  BridgeProviderContext,
  BridgeQuote,
  BridgeSupportedAsset,
  BridgeTransactionRequest,
  BridgeTransactionStep,
  CosmosBridgeTransactionRequest,
  EvmBridgeTransactionRequest,
  GetBridgeExternalUrlParams,
  GetBridgeQuoteParams,
  GetBridgeSupportedAssetsParams,
  GetBridgeTransactionStepParams,
  SolanaBridgeTransactionRequest,
} from "../interface";
import { BridgeAssetMap } from "../utils/asset";
import { getSolanaTxFeeLamports, SOLANA_NATIVE_DENOM } from "../utils/solana";
import {
  getAlloyDepositIntermediate,
  getAlloyTransferEndpoints,
} from "./alloy-endpoints";
import { SkipApiClient } from "./client";
import { SkipProviderId } from "./constants";
import {
  findUnroutableCandidates,
  isDefinitiveNoRouteError,
  ROUTE_PROBE_REQUEST_TIMEOUT_MS,
  ROUTE_PROBE_USD,
  RouteProbeCandidate,
  withTimeout,
} from "./route-probe";
import {
  SkipAsset,
  SkipEstimatedFee,
  SkipEvmTx,
  SkipMsg,
  SkipMultiChainMsg,
  SkipMultiTxRouteData,
  SkipOperation,
  SkipPostRouteHandler,
  SkipRouteResponse,
  SkipSvmTx,
  SkipSwap,
} from "./types";

/**
 * Percent, per `getBridgeQuoteSchema`. No caller supplies `slippage` today, so
 * this is what every real request uses. Skip splits the tolerance across the
 * route's swap legs rather than applying it to each, so end-to-end exposure
 * equals this number. 0.5% clears the 0.02%-0.14% quote-time margins measured
 * on Osmosis to EVM stable routes. The app's loss gates do not bound it:
 * `HighSlippageGate` (6%) compares the quote's input-to-output fiat loss and
 * `HighPriceImpactGate` (5%) the quote's price impact, neither of which is the
 * tolerance we sign, so they catch a bad route rather than a generous
 * tolerance. Tighter than Squid's 1%: Skip has no recommended value to defer
 * to, and its tolerance reaches a swap on Osmosis rather than only the vendor's
 * own route.
 */
const DEFAULT_SLIPPAGE_PERCENT = 0.5;

/**
 * Whether a route moves funds through a fast transfer leg. Only Go Fast
 * today. CCTP v2 Fast Transfer legs belong here once Skip routes them, and
 * the rest of the fast-transfer logic needs no change.
 */
const hasFastTransferLeg = (route: SkipRouteResponse) =>
  route.operations.some((operation) => "go_fast_transfer" in operation);

const isAxelarRoute = (route: SkipRouteResponse) =>
  route.operations.some((operation) => "axelar_transfer" in operation);

/**
 * Rethrows a Skip `/route` or `/msgs` failure as a typed quote error where
 * the message is one Skip is known to send; anything else is rethrown as is.
 */
const throwAsQuoteError = (e: unknown): never => {
  if (e instanceof Error) {
    const msg = e.message;
    const typed = (errorType: BridgeQuoteError["errorType"]) =>
      new BridgeQuoteError({
        bridgeId: SkipBridgeProvider.ID,
        errorType,
        message: msg,
      });
    // Could be Axelar or CCTP
    if (msg.includes("Input amount is too low to cover")) {
      throw typed("InsufficientAmountError");
    }
    // Thin liquidity (or a route Skip cannot price), not a small amount: a
    // larger amount does not help.
    if (
      msg.includes(
        "Difference in USD value of route input and output is too large"
      ) ||
      msg.includes("Unable to determine if the estimated output is favorable")
    ) {
      throw typed("InsufficientLiquidityError");
    }
    if (
      msg.includes("cannot transfer across cctp after route demands swap") ||
      msg.includes(
        "no single-tx routes found, to enable multi-tx routes set allow_multi_tx to true"
      ) ||
      msg.includes("no routes found")
    ) {
      throw typed("NoQuotesError");
    }
  }
  throw e;
};

/**
 * Compounds the swap impact of two route legs, each a percentage positive
 * for a loss as Skip reports it. Undefined when neither leg swaps.
 */
const compoundSwapImpactPercent = (a?: string, b?: string) => {
  if (!a && !b) return undefined;
  const kept = (percent?: string) =>
    new Dec(1).sub(new Dec(percent ?? "0").quo(new Dec(100)));
  return new Dec(1)
    .sub(kept(a).mul(kept(b)))
    .mul(new Dec(100))
    .toString();
};

/**
 * A deposit into an alloy composed from two Skip routes, signed as one
 * transaction: the bridge leg into a member of the alloy, carrying the swap
 * from that member into the alloy as its post-route action.
 */
interface AlloyDepositRoute {
  bridgeRoute: SkipRouteResponse;
  swapRoute: SkipRouteResponse;
  postRouteHandler: SkipPostRouteHandler;
}

/**
 * USDC in any variant (USDC.noble, allUSDC, USDC.inj, USDC.axl and so on).
 * Skip lists allUSDC with no CoinGecko ID, so the symbol is checked too, as
 * the web app's `isUsdcAsset` does.
 *
 * Fast transfers are not offered into USDC. Go Fast into Osmosis pays out
 * USDC.noble, the variant being wound down as Noble leaves CCTP, and Go Fast
 * into allUSDC errors today. The intended fast path for USDC is CCTP v2 Fast
 * Transfer into USDC.inj, which needs its own rule once Skip supports it.
 */
const isUsdcAsset = (asset: SkipAsset) =>
  asset.coingecko_id === "usd-coin" ||
  [asset.symbol, asset.recommended_symbol].some((symbol) =>
    symbol?.toUpperCase().includes("USDC")
  );

/**
 * Restore the invariant that the Osmosis leg must produce at least what the
 * destination swap is going to spend.
 *
 * Skip scales the Osmosis leg's `min_asset` down by the slippage tolerance, but
 * pins the destination swap's `amount_in` to the untoleranced quote — it does
 * not move with `slippage_tolerance_percent` at all. So a pool output anywhere
 * in the gap between the two clears the Osmosis leg and still leaves the
 * executor holding less than its calldata spends. The destination swap then
 * cannot run, and the bridged token is refunded on the far chain in a wrapped
 * denom most wallets do not display: the invisible refund MTN-252 exists to
 * remove. Verified on chain 2026-09-14 — a 13-unit shortfall on the Osmosis leg
 * was enough, against a destination bound with 0.34% to spare.
 *
 * Raising `min_asset` to `amount_in + fee_amount` is exactly the value Skip
 * itself returns at zero tolerance, so the tolerance now reaches the
 * destination bound only. An Osmosis leg that cannot cover the destination
 * fails on Osmosis, visibly and with nothing bridged, instead of stranding a
 * wrapped token the user has to be told how to find.
 */
type SkipSwapAndAction = {
  min_asset?: { native?: { denom?: string; amount?: string } };
};

/**
 * Locate the `swap_and_action` carrying the floor, wherever Skip put it.
 *
 * A swap on the first chain comes back as a `MsgExecuteContract` holding it at
 * `msg.swap_and_action`. A swap further along the route comes back as a
 * `MsgTransfer` with it packed into the packet-forward memo, under any number
 * of `forward.next` hops. Both shapes occur on live Osmosis withdrawals, so
 * reading only the first left the second signing an unraised floor.
 */
function findSwapAndAction(node: unknown): SkipSwapAndAction | undefined {
  if (!node || typeof node !== "object") return undefined;

  const record = node as Record<string, unknown>;

  // Only an action that actually carries a floor ends the search: returning a
  // floorless one would short-circuit past a nested action that has one.
  const action = record.swap_and_action as SkipSwapAndAction | undefined;
  if (action?.min_asset?.native?.amount) return action;

  return (
    findSwapAndAction(record.wasm) ??
    findSwapAndAction(record.msg) ??
    findSwapAndAction(record.forward) ??
    findSwapAndAction(record.next)
  );
}

/** Memos are free-form strings; only a JSON one can carry a `swap_and_action`. */
function parseMemo(memo: unknown): Record<string, unknown> | undefined {
  if (typeof memo !== "string") return undefined;

  try {
    const parsed = JSON.parse(memo);
    return typeof parsed === "object" && parsed !== null ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function getSwapDenomOut(swap: SkipSwap | undefined): string | undefined {
  if (!swap) return undefined;
  const swapOperations =
    "swap_in" in swap
      ? swap.swap_in.swap_operations
      : swap.swap_out.swap_operations;
  return swapOperations[swapOperations.length - 1]?.denom_out;
}

export function raiseMinAssetToDestinationInput(
  msgs: SkipMsg[],
  operations: SkipOperation[]
): SkipMsg[] {
  const evmSwap = operations.find(
    (operation): operation is Extract<SkipOperation, { evm_swap: unknown }> =>
      "evm_swap" in operation
  )?.evm_swap;
  const axelarIndex = operations.findIndex(
    (operation) => "axelar_transfer" in operation
  );
  const axelarOperation = operations[axelarIndex];
  const axelarTransfer =
    axelarOperation && "axelar_transfer" in axelarOperation
      ? axelarOperation.axelar_transfer
      : undefined;

  if (!evmSwap || !axelarTransfer) return msgs;

  // The two are summed, so they have to be denominated in the same asset.
  // Both are EVM contract addresses, which Skip does not case-normalize.
  if (
    evmSwap.denom_in.toLowerCase() !==
    axelarTransfer.fee_asset?.denom?.toLowerCase()
  ) {
    console.warn(
      "Skip: leaving min_asset alone, the destination swap input and the Axelar fee are different assets:",
      evmSwap.denom_in,
      axelarTransfer.fee_asset?.denom
    );
    return msgs;
  }

  // The floor has to be on the asset handed to Axelar, which is what the last
  // Cosmos swap before the Axelar hop produces. Axelar's own `denom_in` cannot
  // be compared: it is Axelar's denom (`uusdt`), not the one on the swap chain.
  // On a route with two Cosmos swaps the first floor is on an intermediate
  // asset, and raising it by an amount in the bridged asset would be wrong.
  const bridgedDenom = getSwapDenomOut(
    operations
      .slice(0, axelarIndex)
      .reverse()
      .find(
        (operation): operation is Extract<SkipOperation, { swap: unknown }> =>
          "swap" in operation
      )?.swap
  );

  const required =
    BigInt(evmSwap.amount_in) + BigInt(axelarTransfer.fee_amount);

  let foundFloor = false;
  let raised = false;

  const nextMsgs = msgs.map((message) => {
    if (!("multi_chain_msg" in message)) return message;

    const parsed = JSON.parse(message.multi_chain_msg.msg);
    const memo = parseMemo(parsed?.memo);
    const minAsset = (findSwapAndAction(parsed) ?? findSwapAndAction(memo))
      ?.min_asset?.native;

    if (!minAsset?.amount) return message;

    foundFloor = true;

    if (!bridgedDenom || minAsset.denom !== bridgedDenom) {
      console.warn(
        "Skip: leaving min_asset alone, the floor is not on the asset handed to Axelar:",
        minAsset.denom,
        bridgedDenom
      );
      return message;
    }

    if (BigInt(minAsset.amount) >= required) return message;

    minAsset.amount = required.toString();
    raised = true;

    // The memo travels as a string, so an edit inside it survives only if it
    // is serialized back. Without this the raise is silently dropped.
    if (memo) parsed.memo = JSON.stringify(memo);

    return {
      multi_chain_msg: {
        ...message.multi_chain_msg,
        msg: JSON.stringify(parsed),
      },
    };
  });

  // A route that swaps before bridging always carries a floor. Not finding one
  // means the shape changed under us, which is how this gap went unnoticed the
  // first time — so say so rather than returning a quiet no-op.
  if (!foundFloor && operations.some((operation) => "swap" in operation)) {
    console.warn(
      "Skip: no min_asset found on a route that swaps before bridging; the signed floor carries no tolerance headroom."
    );
  }

  return raised ? nextMsgs : msgs;
}

/** Native SOL, as the fee asset of Solana-signed steps. Solana has no
 *  native-mint address in the SPL sense; this is the conventional
 *  wrapped-SOL mint, used only as a stable identifier for pricing. */

export class SkipBridgeProvider implements BridgeProvider {
  static readonly ID = SkipProviderId;
  readonly providerName = SkipBridgeProvider.ID;

  readonly skipClient: SkipApiClient;
  protected protoRegistry: Registry | null = null;

  constructor(protected readonly ctx: BridgeProviderContext) {
    this.skipClient = new SkipApiClient(ctx.env);
  }

  async getQuote(params: GetBridgeQuoteParams): Promise<BridgeQuote> {
    const {
      fromAmount,
      fromAsset,
      fromChain,
      toAsset,
      toChain,
      fromAddress,
      toAddress,
      allowMultiTx,
      allowSolana,
      fastTransfer,
      slippage = DEFAULT_SLIPPAGE_PERCENT,
    } = params;

    // Kill switch: supported assets hide Solana without `allowSolana`, and a
    // quote requested directly must not bypass that.
    if (
      !allowSolana &&
      (fromChain.chainType === "solana" || toChain.chainType === "solana")
    ) {
      throw new BridgeQuoteError({
        bridgeId: SkipBridgeProvider.ID,
        errorType: "UnsupportedQuoteError",
        message: "Solana routes are disabled",
      });
    }

    return cached({
      cache: this.ctx.cache,
      key: JSON.stringify({
        id: SkipBridgeProvider.ID,
        fromAmount,
        fromAsset,
        fromChain,
        fromAddress,
        toAddress,
        toAsset,
        toChain,
        slippage,
        allowMultiTx,
        // Part of the key even though the kill switch above runs first, so a
        // cached Solana quote can never be served to a caller without it.
        allowSolana,
        // The fast and standard quotes for the same pair are different
        // routes, so each needs its own cache entry.
        fastTransfer,
      }),
      ttl: process.env.NODE_ENV === "test" ? -1 : 20 * 1000, // 20 seconds
      getFreshValue: async (): Promise<BridgeQuote> => {
        const sourceAsset = await this.getAsset(fromChain, fromAsset);

        if (!sourceAsset) {
          throw new BridgeQuoteError({
            bridgeId: SkipBridgeProvider.ID,
            errorType: "UnsupportedQuoteError",
            message: `Unsupported asset ${fromAsset.denom} on ${fromChain.chainName}`,
          });
        }

        const destinationAsset = await this.getAsset(toChain, toAsset);

        if (!destinationAsset) {
          throw new BridgeQuoteError({
            bridgeId: SkipBridgeProvider.ID,
            errorType: "UnsupportedQuoteError",
            message: `Unsupported asset ${toAsset.denom} on ${toChain.chainName}`,
          });
        }

        // Refused before any route request, so the fast quote for a USDC
        // transfer costs no Skip call. See `isUsdcAsset` for why.
        if (fastTransfer && isUsdcAsset(destinationAsset)) {
          throw new BridgeQuoteError({
            bridgeId: SkipBridgeProvider.ID,
            errorType: "UnsupportedQuoteError",
            message: "Fast transfers into USDC are not offered",
          });
        }

        const fetchRoute = (
          allowMulti: boolean,
          destDenom: string = destinationAsset.denom
        ) =>
          this.skipClient
            .route({
              source_asset_denom: sourceAsset.denom,
              source_asset_chain_id: fromChain.chainId.toString(),
              dest_asset_denom: destDenom,
              dest_asset_chain_id: toChain.chainId.toString(),
              amount_in: fromAmount,
              // Omit the key entirely when off so the request matches the
              // pre-multi-tx shape byte for byte.
              ...(allowMulti ? { allow_multi_tx: true } : {}),
              // Sent only on the fast quote. The flag alone changes Skip's
              // route choice even where no Go Fast leg is used: live,
              // allETH -> Ethereum switched from swap > axelar to
              // swap > axelar > evm_swap and paid about 0.75% less. Sending it
              // on the standard quote would silently worsen that route.
              ...(fastTransfer ? { go_fast: true } : {}),
            })
            .catch(throwAsQuoteError);

        // Single-tx routes are preferred for UX (one signature), but not at
        // any price: a lossy single-tx path (observed live: Avalanche USDC
        // via axelar + swap paying ~21% less than the multi-tx CCTP route)
        // must not win against a multi-tx route that pays meaningfully
        // more. When multi-tx is allowed, both routes are quoted in
        // parallel and the single-tx route is kept unless the multi-tx
        // route's output beats it by more than this threshold.
        const MULTI_TX_MIN_IMPROVEMENT_BPS = BigInt(50); // 0.5%

        const selectRoute = async (): Promise<SkipRouteResponse> => {
          if (fastTransfer) {
            // One request, with the same multi-tx permission the standard
            // quote has (how the fast routes were measured live). Go Fast
            // routes are single-tx, so there is no single vs multi-tx choice
            // to make here.
            const route = await fetchRoute(allowMultiTx === true);
            // With go_fast set, Skip still returns a standard route when it
            // has no Go Fast one (see the comment in fetchRoute). That route
            // is never faster, often worse, and the standard quote already
            // covers it, so it must not be offered as the fast option.
            if (!hasFastTransferLeg(route)) {
              throw new BridgeQuoteError({
                bridgeId: SkipBridgeProvider.ID,
                errorType: "NoQuotesError",
                message: "No fast transfer route found",
              });
            }
            return route;
          }
          if (!allowMultiTx) return fetchRoute(false);

          const [singleResult, multiResult] = await Promise.allSettled([
            fetchRoute(false),
            fetchRoute(true),
          ]);
          const single =
            singleResult.status === "fulfilled"
              ? singleResult.value
              : undefined;
          const multi =
            multiResult.status === "fulfilled" ? multiResult.value : undefined;

          if (single && multi) {
            const singleOut = BigInt(single.amount_out);
            const multiOut = BigInt(multi.amount_out);
            // allow_multi_tx is permission, not preference: the
            // multi-permitted route can itself be single-tx, in which case
            // the better output simply wins with no threshold.
            return multi.txs_required <= 1
              ? multiOut > singleOut
                ? multi
                : single
              : multiOut * BigInt(10_000) >
                  singleOut * (BigInt(10_000) + MULTI_TX_MIN_IMPROVEMENT_BPS)
                ? multi
                : single;
          }
          if (single || multi) return (single ?? multi)!;

          // Both failed. The single-tx "no single-tx routes found" refusal
          // is less informative than whatever stopped the multi-tx attempt,
          // so prefer the multi-tx error in that case.
          const singleReason = (singleResult as PromiseRejectedResult).reason;
          throw singleReason instanceof BridgeQuoteError &&
            singleReason.message.includes("no single-tx routes found")
            ? (multiResult as PromiseRejectedResult).reason
            : singleReason;
        };

        // An EVM deposit into an alloy Skip cannot reach directly (or only
        // over Axelar) may go through one of its members instead. Fast
        // quotes never qualify: none are offered into USDC.
        const depositIntermediate =
          !fastTransfer &&
          fromChain.chainType === "evm" &&
          toChain.chainType === "cosmos"
            ? getAlloyDepositIntermediate(destinationAsset.denom)
            : undefined;

        let route: SkipRouteResponse;
        let alloyDeposit: AlloyDepositRoute | undefined;
        if (!depositIntermediate) {
          route = await selectRoute();
        } else {
          // Any typed refusal of the direct route (none, too small, too
          // thin) leaves the route through the member to try.
          const directResult = await selectRoute().then(
            (route) => ({ route, error: undefined }),
            (e) => {
              if (e instanceof BridgeQuoteError)
                return { route: undefined, error: e };
              throw e;
            }
          );
          const direct = directResult.route;
          if (direct && direct.txs_required <= 1 && !isAxelarRoute(direct)) {
            // Skip routes it natively in one transaction: nothing to compose.
            route = direct;
          } else {
            // No route, an Axelar one, or one needing a second signature
            // (Skip's two-transaction fallback hops through Injective, which
            // `assertControlledIntermediates` refuses anyway).
            alloyDeposit = await this.assertSenderHoldsKey(
              fromChain.chainId.toString(),
              fromAddress
            )
              .then(() =>
                this.getAlloyDepositRoute({
                  fetchBridgeRoute: () =>
                    fetchRoute(false, depositIntermediate),
                  intermediateDenom: depositIntermediate,
                  alloyedDenom: destinationAsset.denom,
                  osmosisChainId: toChain.chainId.toString(),
                  toAddress,
                  slippage,
                })
              )
              .catch((e) => {
                // Skip's own route still delivers the alloy, so keep it rather
                // than fail the quote.
                if (direct) {
                  console.warn(
                    `Skip: keeping Skip's route into ${destinationAsset.denom}, the route through ${depositIntermediate} failed:`,
                    e instanceof Error ? e.message : e
                  );
                  return undefined;
                }
                // With neither route, the direct refusal (e.g. too small for
                // Axelar's fee) says more, unless it was only "no route".
                throw directResult.error &&
                  directResult.error.errorType !== "NoQuotesError"
                  ? directResult.error
                  : e;
              });
            route = alloyDeposit?.bridgeRoute ?? direct!;
          }
        }

        const addressList = await this.getAddressList(
          // required_chain_addresses is the authoritative list for /msgs: it
          // can repeat a chain (multi-tx routes), so chain_ids would misalign.
          route.required_chain_addresses ?? route.chain_ids,
          fromAddress,
          toAddress,
          fromChain,
          toChain
        );
        if (alloyDeposit) {
          // Skip requires the post-route contract as the last address: it
          // receives the transfer and pays the swapped alloy to `toAddress`.
          addressList[addressList.length - 1] =
            alloyDeposit.postRouteHandler.wasm_msg.contract_address;
        }

        let transferFee: BridgeQuote["transferFee"] = {
          ...fromAsset,
          coinGeckoId: sourceAsset.coingecko_id,
          amount: "0",
          chainId: fromChain.chainId,
        };

        // Per Skip's fee docs, EVM-source bridge fees are charged on top of
        // amount_in (the built tx's value is amount + fee) while Cosmos-source
        // fees are deducted in transit. Prefer the API's explicit fee_behavior
        // on the BRIDGE fee entries (the ones transferFee represents — other
        // fee types like SMART_RELAY say nothing about the bridge fee);
        // otherwise assume additive for EVM sources so max-amount inputs
        // reserve the fee (over-reserving strands fee-sized dust,
        // under-reserving fails the wallet signature).
        // Unknown/unspecified behaviors fall through to the EVM default so
        // they fail toward over-reserving; only an explicit DEDUCTED opts out.
        const isAdditive = (fees: SkipEstimatedFee[]) => {
          const behaviors = fees.map((fee) => fee.fee_behavior);
          return (
            behaviors.includes("FEE_BEHAVIOR_ADDITIONAL") ||
            (!behaviors.includes("FEE_BEHAVIOR_DEDUCTED") &&
              fromChain.chainType === "evm")
          );
        };
        const isAdditiveFee = isAdditive(
          route.estimated_fees?.filter((fee) => fee.fee_type === "BRIDGE") ?? []
        );

        for (const operation of route.operations) {
          if ("axelar_transfer" in operation) {
            const feeAsset = operation.axelar_transfer.fee_asset;

            // Never guess decimals for money: a guessed exponent misstates
            // an 18-decimal fee by orders of magnitude, and an additive fee
            // has to be reserved from the balance at its real size. Fill
            // them from Skip's asset registry, or fail the quote.
            const decimals =
              feeAsset.decimals ??
              (
                await this.getAssets(feeAsset.chain_id).catch(() => undefined)
              )?.[feeAsset.chain_id]?.assets.find(
                (asset) =>
                  asset.denom.toLowerCase() === feeAsset.denom.toLowerCase()
              )?.decimals;
            if (decimals == null) {
              throw new BridgeQuoteError({
                bridgeId: SkipBridgeProvider.ID,
                errorType: "UnsupportedQuoteError",
                message: `Cannot resolve decimals for Axelar fee asset ${feeAsset.denom} on ${feeAsset.chain_id}`,
              });
            }

            transferFee = {
              amount: operation.axelar_transfer.fee_amount,
              denom: feeAsset.symbol ?? feeAsset.denom,
              chainId: feeAsset.is_evm
                ? Number(feeAsset.chain_id)
                : feeAsset.chain_id,
              address:
                feeAsset.is_evm && !Boolean(feeAsset.token_contract)
                  ? NativeEVMTokenConstantAddress
                  : feeAsset.token_contract!,
              decimals,
              coinGeckoId: feeAsset.coingecko_id,
              isAdditive: isAdditiveFee,
            };
          }
        }

        const isSameAsset = (
          fee: SkipEstimatedFee,
          chainId: string,
          denom: string
        ) =>
          fee.chain_id === chainId &&
          fee.origin_asset?.denom.toLowerCase() === denom.toLowerCase();
        const sumAmounts = (fees: SkipEstimatedFee[]) =>
          fees
            .reduce((sum, fee) => sum + BigInt(fee.amount), BigInt(0))
            .toString();

        if (hasFastTransferLeg(route)) {
          // A fast route has no Axelar leg and no SMART_RELAY estimate: its
          // whole fee is the BRIDGE entry in estimated_fees (Go Fast: the
          // 10 bps fee plus fixed source and destination chain fees). It is
          // charged in the USDC the fast leg moves, not the source asset
          // (Base ETH is swapped to Base USDC first), so it is reported in
          // that asset. Decimals and denom come from the fee asset, never
          // assumed, as for the Noble relayer fee below.
          const bridgeFees =
            route.estimated_fees?.filter(
              (fee) => fee.fee_type === "BRIDGE" && fee.amount
            ) ?? [];
          const feeAsset = bridgeFees[0]?.origin_asset;
          // Another fee type (e.g. a relay fee on a later leg) cannot be
          // added to this coin, so the amount would not be the whole fee.
          const hasOtherFees = (route.estimated_fees ?? []).some(
            (fee) =>
              fee.fee_type !== "BRIDGE" && BigInt(fee.amount || "0") > BigInt(0)
          );

          if (
            feeAsset?.decimals !== undefined &&
            bridgeFees.every((fee) =>
              isSameAsset(fee, bridgeFees[0].chain_id, feeAsset.denom)
            )
          ) {
            transferFee = {
              amount: sumAmounts(bridgeFees),
              denom: feeAsset.symbol ?? feeAsset.denom,
              chainId: feeAsset.is_evm
                ? Number(feeAsset.chain_id)
                : feeAsset.chain_id,
              address: feeAsset.is_evm
                ? (feeAsset.token_contract ?? NativeEVMTokenConstantAddress)
                : feeAsset.denom,
              decimals: feeAsset.decimals,
              coinGeckoId: feeAsset.coingecko_id,
              // Go Fast reports FEE_BEHAVIOR_DEDUCTED: the fee comes out of
              // the USDC in transit (the signed tx sends exactly amount_in),
              // so a Max input must not reserve it from the source balance.
              // Only an explicit ADDITIONAL counts, because a fee in another
              // asset cannot be reserved from the source balance anyway.
              isAdditive: bridgeFees.some(
                (fee) => fee.fee_behavior === "FEE_BEHAVIOR_ADDITIONAL"
              ),
              ...(hasOtherFees ? { isUnknown: true } : {}),
            };
          } else {
            // No BRIDGE entry, no decimals, or several assets: the fee
            // cannot be one scaled coin. Leaving the zero amount would tell
            // the user the fast transfer is free.
            transferFee = { ...transferFee, isUnknown: true };
          }
        } else if (!route.operations.some((op) => "axelar_transfer" in op)) {
          // Routes without an Axelar leg (e.g. CCTP) pay Skip's relayer
          // instead, and that fee only appears as a SMART_RELAY estimate.
          // Only fees in the source asset fit the single-coin transferFee.
          const allRelayFees =
            route.estimated_fees?.filter(
              (fee) => fee.fee_type === "SMART_RELAY" && fee.amount
            ) ?? [];
          const relayFees = allRelayFees.filter((fee) =>
            isSameAsset(
              fee,
              route.source_asset_chain_id,
              route.source_asset_denom
            )
          );
          const otherAsset = allRelayFees[0]?.origin_asset;

          if (relayFees.length > 0) {
            // Keep the source-asset part: it is what a Max input must leave
            // room for. If other fees are charged in assets this single coin
            // can't carry, the amount is not the whole fee, so flag it rather
            // than let a total that omits them rank this quote cheapest.
            const omitsOtherAssets = relayFees.length < allRelayFees.length;
            transferFee = {
              ...transferFee,
              amount: sumAmounts(relayFees),
              isAdditive: isAdditive(relayFees),
              ...(omitsOtherAssets ? { isUnknown: true } : {}),
            };
          } else if (
            // Withdrawals through Noble CCTP pay the relayer on noble-1 in
            // uusdc, so report the fee in that asset when it is the only one.
            otherAsset?.decimals !== undefined &&
            allRelayFees.every((fee) =>
              isSameAsset(fee, allRelayFees[0].chain_id, otherAsset.denom)
            )
          ) {
            transferFee = {
              amount: sumAmounts(allRelayFees),
              denom: otherAsset.symbol ?? otherAsset.denom,
              chainId: otherAsset.is_evm
                ? Number(otherAsset.chain_id)
                : otherAsset.chain_id,
              address: otherAsset.is_evm
                ? (otherAsset.token_contract ?? NativeEVMTokenConstantAddress)
                : otherAsset.denom,
              decimals: otherAsset.decimals,
              coinGeckoId: otherAsset.coingecko_id,
              // A fee paid off the source chain can't be reserved from the
              // source balance, so only an explicit ADDITIONAL counts.
              isAdditive: allRelayFees.some(
                (fee) => fee.fee_behavior === "FEE_BEHAVIOR_ADDITIONAL"
              ),
            };
          } else if (allRelayFees.length > 0) {
            // A relayer fee exists but can't be expressed as one scaled coin
            // (no decimals, or several assets). Leaving the zero amount would
            // tell the user the transfer is free.
            transferFee = { ...transferFee, isUnknown: true };
          }
        }

        const { msgs } = await this.skipClient.messages({
          address_list: addressList,
          source_asset_denom: route.source_asset_denom,
          source_asset_chain_id: route.source_asset_chain_id,
          dest_asset_denom: route.dest_asset_denom,
          dest_asset_chain_id: route.dest_asset_chain_id,
          amount_in: route.amount_in,
          amount_out: route.amount_out,
          operations: route.operations,
          slippage_tolerance_percent: slippage.toString(),
          ...(alloyDeposit
            ? { post_route_handler: alloyDeposit.postRouteHandler }
            : {}),
        });

        const raisedMsgs = raiseMinAssetToDestinationInput(
          msgs,
          route.operations
        );

        const isMultiTx = route.txs_required > 1 || msgs.length > 1;

        let transactionRequest:
          | (BridgeTransactionRequest & { fallbackGasLimit?: number })
          | undefined;
        let transactionSteps: BridgeTransactionStep[] | undefined;
        let multiTxRouteData: SkipMultiTxRouteData | undefined;
        let intermediateGasFees: BridgeQuote["intermediateGasFees"];
        if (isMultiTx) {
          // Quote-time messages derive intermediate-chain addresses by
          // bech32-converting the destination address. That's only the
          // user's own account on chains with standard 118 key derivation —
          // on e.g. Injective (ethsecp256k1, coin type 60) the converted
          // address is one the user does NOT control, and the first tx
          // would route funds through it. Refuse rather than build one.
          // Gated on isMultiTx (not just txs_required) so a route that
          // reports one tx but returns multiple messages is checked too.
          this.assertControlledIntermediates(route, fromChain, toChain);

          transactionSteps = await this.createTransactionSteps(
            fromAddress as Address,
            raisedMsgs,
            route.operations
          );
          // The first step is signed first on the from chain; expose it as
          // the plain transactionRequest so gas estimation and single-tx
          // consumers keep working unchanged.
          transactionRequest = transactionSteps[0];
          // Snapshot the quoted route so later steps are rebuilt for THIS
          // route (getTransactionStep), never re-routed mid-transfer.
          multiTxRouteData = {
            source_asset_denom: route.source_asset_denom,
            source_asset_chain_id: route.source_asset_chain_id,
            dest_asset_denom: route.dest_asset_denom,
            dest_asset_chain_id: route.dest_asset_chain_id,
            amount_in: route.amount_in,
            amount_out: route.amount_out,
            operations: route.operations,
            required_chain_addresses:
              route.required_chain_addresses ?? route.chain_ids,
            slippage_tolerance_percent: slippage.toString(),
          };
          intermediateGasFees = await this.getIntermediateGasFees(
            transactionSteps.slice(1)
          );
        } else {
          transactionRequest = await this.createTransaction(
            fromChain.chainId.toString(),
            fromAddress as Address,
            raisedMsgs
          );
        }

        if (!transactionRequest) {
          throw new Error("Failed to create transaction");
        }

        const estimatedGasFee = await this.estimateGasFee(
          params,
          transactionRequest
        );

        // A composed deposit delivers what its swap leg pays out; the bridge
        // leg's own output is the intermediate member. Its impact is both
        // legs': the bridge leg can swap too (e.g. USDC.e to USDC on EVM).
        const outputRoute = alloyDeposit?.swapRoute ?? route;
        const swapImpactPercent = alloyDeposit
          ? compoundSwapImpactPercent(
              alloyDeposit.bridgeRoute.swap_price_impact_percent,
              alloyDeposit.swapRoute.swap_price_impact_percent
            )
          : route.swap_price_impact_percent;

        return {
          input: {
            coinGeckoId: sourceAsset.coingecko_id,
            ...fromAsset,
            amount: fromAmount,
          },
          expectedOutput: {
            amount: outputRoute.amount_out,
            coinGeckoId: destinationAsset.coingecko_id,
            ...toAsset,
            // Skip reports the impact of every swap in the route (Osmosis
            // and EVM legs) as a percentage, positive for a loss; the
            // interface wants a fraction, negative for a loss. Absent when
            // the route does not swap.
            priceImpact: swapImpactPercent
              ? new Dec(swapImpactPercent).quo(new Dec(100)).neg().toString()
              : "0",
          },
          fromChain,
          toChain,
          transferFee,
          estimatedTime: route.estimated_route_duration_seconds,
          viaAxelar: isAxelarRoute(route),
          transactionRequest:
            transactionRequest.type === "cosmos" && estimatedGasFee?.gas
              ? {
                  ...transactionRequest,
                  gasFee: {
                    gas: estimatedGasFee.gas,
                    denom: estimatedGasFee.address,
                    amount: estimatedGasFee.amount,
                  },
                }
              : transactionRequest,
          transactionSteps,
          multiTxRouteData,
          intermediateGasFees,
          estimatedGasFee,
        };
      },
    });
  }

  /**
   * Rejects multi-tx routes whose intermediate chains cannot safely receive
   * funds at a bech32-converted address. Quote-time messages derive
   * intermediate addresses from the destination address, which is only the
   * user's own account on chains with standard secp256k1 / coin type 118
   * derivation (e.g. Noble). On Injective (ethsecp256k1, coin type 60) the
   * converted address belongs to no one the user controls, and the FIRST
   * transaction would already route funds through it.
   */
  protected assertControlledIntermediates(
    route: SkipRouteResponse,
    fromChain: BridgeChain,
    toChain: BridgeChain
  ) {
    const intermediateChainIds = new Set(
      (route.required_chain_addresses ?? route.chain_ids).filter(
        (chainId) =>
          chainId !== String(fromChain.chainId) &&
          chainId !== String(toChain.chainId)
      )
    );

    for (const chainId of intermediateChainIds) {
      const chain = this.ctx.chainList.find((c) => c.chain_id === chainId);
      if (!chain || chain.slip44 !== 118) {
        throw new BridgeQuoteError({
          bridgeId: SkipBridgeProvider.ID,
          errorType: "NoQuotesError",
          message: `Multi-tx route requires an account on ${chainId}, whose key derivation differs from the destination address; refusing to derive an address the user may not control`,
        });
      }
    }
  }

  /**
   * Composes a deposit into an alloy from two routes Skip builds itself: the
   * bridge leg into a member of the alloy (`intermediateDenom`), and Skip's
   * own swap from that member into the alloy on Osmosis. The swap rides on
   * the bridge leg as its post-route action, so the user still signs once.
   *
   * The swap is sent as `swap_and_action_with_recover`, which the entry
   * point contract also accepts: if the swap fails on arrival (e.g. below
   * its minimum output), the contract sends the member it received to
   * `toAddress` instead of failing the transfer back across the bridge.
   */
  protected async getAlloyDepositRoute({
    fetchBridgeRoute,
    intermediateDenom,
    alloyedDenom,
    osmosisChainId,
    toAddress,
    slippage,
  }: {
    fetchBridgeRoute: () => Promise<SkipRouteResponse>;
    intermediateDenom: string;
    alloyedDenom: string;
    osmosisChainId: string;
    toAddress: string;
    slippage: number;
  }): Promise<AlloyDepositRoute> {
    const noRoute = (message: string) =>
      new BridgeQuoteError({
        bridgeId: SkipBridgeProvider.ID,
        errorType: "NoQuotesError",
        message,
      });

    const bridgeRoute = await fetchBridgeRoute();
    // The point is one signature without Axelar.
    if (bridgeRoute.txs_required !== 1 || isAxelarRoute(bridgeRoute)) {
      throw noRoute(
        `No single-tx route without Axelar into ${intermediateDenom}`
      );
    }

    // Priced at exactly what the bridge leg delivers, so the swap's minimum
    // output is the tolerance applied to the amount that will arrive.
    const swapRoute = await this.skipClient
      .route({
        source_asset_denom: intermediateDenom,
        source_asset_chain_id: osmosisChainId,
        dest_asset_denom: alloyedDenom,
        dest_asset_chain_id: osmosisChainId,
        amount_in: bridgeRoute.amount_out,
      })
      .catch(throwAsQuoteError);
    if (
      swapRoute.txs_required !== 1 ||
      !swapRoute.operations.every((operation) => "swap" in operation)
    ) {
      throw noRoute(
        `No same-chain swap from ${intermediateDenom} into ${alloyedDenom}`
      );
    }

    const { msgs } = await this.skipClient
      .messages({
        address_list: (
          swapRoute.required_chain_addresses ?? swapRoute.chain_ids
        ).map(() => toAddress),
        source_asset_denom: swapRoute.source_asset_denom,
        source_asset_chain_id: swapRoute.source_asset_chain_id,
        dest_asset_denom: swapRoute.dest_asset_denom,
        dest_asset_chain_id: swapRoute.dest_asset_chain_id,
        amount_in: swapRoute.amount_in,
        amount_out: swapRoute.amount_out,
        operations: swapRoute.operations,
        slippage_tolerance_percent: slippage.toString(),
      })
      .catch(throwAsQuoteError);

    // Skip returns the swap as one entry point execution. Anything else, or
    // one that does not floor the alloy and pay it to `toAddress`, is a shape
    // this was not built for, so refuse rather than sign it.
    const [swapMsg, ...otherMsgs] = msgs;
    const execute =
      swapMsg &&
      "multi_chain_msg" in swapMsg &&
      swapMsg.multi_chain_msg.msg_type_url ===
        "/cosmwasm.wasm.v1.MsgExecuteContract"
        ? (JSON.parse(swapMsg.multi_chain_msg.msg) as {
            contract?: string;
            msg?: {
              swap_and_action?: Record<string, unknown> & {
                min_asset?: { native?: { denom?: string; amount?: string } };
                post_swap_action?: { transfer?: { to_address?: string } };
              };
            };
          })
        : undefined;
    const swapAndAction = execute?.msg?.swap_and_action;
    if (
      otherMsgs.length > 0 ||
      !execute?.contract ||
      !swapAndAction ||
      swapAndAction.min_asset?.native?.denom !== alloyedDenom ||
      !swapAndAction.min_asset.native.amount ||
      swapAndAction.post_swap_action?.transfer?.to_address !== toAddress
    ) {
      throw new BridgeQuoteError({
        bridgeId: SkipBridgeProvider.ID,
        errorType: "UnsupportedQuoteError",
        message: `Unexpected swap message from ${intermediateDenom} into ${alloyedDenom}`,
      });
    }

    return {
      bridgeRoute,
      swapRoute,
      postRouteHandler: {
        wasm_msg: {
          contract_address: execute.contract,
          msg: JSON.stringify({
            swap_and_action_with_recover: {
              ...swapAndAction,
              recovery_addr: toAddress,
            },
          }),
        },
      },
    };
  }

  /**
   * Network fees of the later steps of a multi-tx route as displayable
   * coins, resolved against Skip's asset registry for decimals/symbol.
   */
  async getIntermediateGasFees(
    laterSteps: BridgeTransactionStep[]
  ): Promise<NonNullable<BridgeQuote["intermediateGasFees"]>> {
    const fees: NonNullable<BridgeQuote["intermediateGasFees"]> = [];
    for (const step of laterSteps) {
      if (step.type !== "cosmos" || !step.gasFee) continue;
      const chainId = String(step.chainId);
      const chainAssets = await this.getAssets(chainId).catch(() => undefined);
      const asset = chainAssets?.[chainId]?.assets.find(
        (a) => a.denom === step.gasFee!.denom
      );
      // Never guess decimals for money: valuing a minimal-denom fee with
      // made-up precision misprices it by orders of magnitude (a 20000
      // uusdc fee read with 0 decimals displays as 20,000 USDC). If the
      // fee asset can't be resolved, fail the quote rather than mislead.
      if (!asset || asset.decimals == null) {
        throw new BridgeQuoteError({
          bridgeId: SkipBridgeProvider.ID,
          errorType: "CreateCosmosTxError",
          message: `Cannot resolve metadata for intermediate fee asset ${step.gasFee.denom} on ${chainId}`,
        });
      }
      fees.push({
        amount: step.gasFee.amount,
        denom: asset.symbol ?? step.gasFee.denom,
        address: step.gasFee.denom,
        decimals: asset.decimals,
        coinGeckoId: asset.coingecko_id,
      });
    }
    return fees;
  }

  /**
   * Returns the source/origin asset variants that can be used to reach a given chain and asset.
   *
   * Currently, just supports IBC shared origin assets. But can be expanded to support EVM-swappable assets
   * and CCTP variants.
   */
  async getSupportedAssets({
    chain,
    asset,
    direction,
    allowMultiTx,
    allowSolana,
    allowFastTransfer,
  }: GetBridgeSupportedAssetsParams): Promise<
    (BridgeChain & BridgeSupportedAsset)[]
  > {
    // Registry fetches live OUTSIDE the try/catch: their failures (registry
    // down, rate limited) must reject so the client's query retries and
    // re-polls. Everything below is pure lookup over the fetched data, where
    // a miss legitimately means "no route for this asset".
    const chainAsset = await this.getAsset(chain, asset);
    // Asset not in Skip's registry: unsupported by this provider, not an
    // outage. Resolve empty so other transfer options can render. This is a
    // normal condition (every provider is asked about every asset), so it is
    // deliberately not logged.
    if (!chainAsset) return [];

    // find variants
    const [assets, skipChains] = await Promise.all([
      this.getAssets(),
      this.getChains(),
    ]);

    try {
      // Use of toLowerCase is advised due to registry (Skip + others) differences
      // in casing of asset addresses. May be somewhat unsafe.
      // See original usage in `getAsset` method.
      const foundVariants = new BridgeAssetMap<
        BridgeChain & BridgeSupportedAsset
      >();

      // asset list counterparties
      const assetListAsset = this.ctx.assetLists
        .flatMap(({ assets }) => assets)
        .find(
          (a) =>
            a.coinMinimalDenom.toLowerCase() === asset.address.toLowerCase()
        );

      // Copy, never alias: assetLists is module-static and shared across
      // requests, and variantAssets below includes assetListAsset itself, so
      // pushing into the original array doubles it on every request until
      // the spread blows the argument limit ("Maximum call stack size
      // exceeded") and this provider returns empty until instance recycle.
      const counterparties = [...(assetListAsset?.counterparty ?? [])];
      // Counterparties that only come from other variants in the family
      // (appended below) are route-checked before they are offered. The
      // asset's own counterparties, listed first, are not, except Solana
      // deposits into a non-Noble variant (see the Solana branch below).
      const ownCount = counterparties.length;
      const mergeCandidates = new Map<string, RouteProbeCandidate>();
      const noteMergeCandidate = (
        index: number,
        chainId: string,
        address: string,
        candidate: Omit<RouteProbeCandidate, "key">,
        alwaysCheck = false
      ) => {
        const key = BridgeAssetMap.makeKey(chainId, address);
        if ((alwaysCheck || index >= ownCount) && !foundVariants.has(key))
          mergeCandidates.set(key, { key, ...candidate });
      };
      // since skip supports cosmos swap, we can include other asset list
      // counterparties of the same variant
      if (assetListAsset) {
        // For an alloy, only the variants its transmuter holds: the variant
        // family also keeps assets the pool dropped long ago, and their
        // counterparties are mostly dead routes Skip is slow to refuse.
        const memberDenoms = assetListAsset.isAlloyed
          ? await this.getAlloyMemberDenoms(assetListAsset.coinMinimalDenom)
          : undefined;
        const variantAssets = this.ctx.assetLists.flatMap(({ assets }) =>
          assets.filter((asset) =>
            memberDenoms
              ? memberDenoms.has(asset.coinMinimalDenom)
              : asset.variantGroupKey === assetListAsset.variantGroupKey
          )
        );
        counterparties.push(
          ...variantAssets.flatMap((asset) => asset.counterparty),
          ...(assetListAsset.isAlloyed
            ? getAlloyTransferEndpoints(
                assetListAsset.coinMinimalDenom,
                direction
              )
            : [])
        );
      }

      for (const [index, counterparty] of counterparties.entries()) {
        // check if supported by skip
        // Solana counterparties carry no chainId (NonCosmosCounterparty).
        // Skip routes SPL assets natively (e.g. allUSDC -> Solana USDC as a
        // single-tx CCTP route through Noble).
        // - Withdrawals: always in-app (one Osmosis signature; destination
        //   is a Solana address).
        // - Deposits into Noble-native USDC: single-tx, since CCTP
        //   auto-forwards to Osmosis from one Solana transaction (signed by
        //   the user's SVM wallet).
        // - Deposits into any other variant (e.g. an alloy, which needs an
        //   Osmosis swap Noble forwarding cannot carry): offered only when
        //   the caller can execute multi-tx routes, and always route-checked,
        //   even as the asset's own counterparty. Skip may have no route at
        //   all (Solana into allUSDC since Noble left CCTP), and the alloy
        //   deposit composed in getQuote cannot help: with its swap attached,
        //   the Solana transaction exceeds Solana's size limit. The check
        //   lets the source return by itself once Skip routes it.
        // All of it sits behind `allowSolana`, the kill switch for the
        // Phantom-signed Solana flow.
        if (!("chainId" in counterparty)) {
          if (
            allowSolana === true &&
            counterparty.chainName === "solana" &&
            "sourceDenom" in counterparty &&
            (direction === "withdraw" ||
              chainAsset.origin_chain_id === "noble-1" ||
              allowMultiTx === true)
          ) {
            const skipSplAsset = assets["solana"]?.assets.find(
              (a) => a.denom === counterparty.sourceDenom
            );
            if (skipSplAsset) {
              noteMergeCandidate(
                index,
                "solana",
                counterparty.sourceDenom,
                {
                  chainId: "solana",
                  denom: skipSplAsset.denom,
                  decimals: counterparty.decimals,
                },
                direction === "deposit" &&
                  chainAsset.origin_chain_id !== "noble-1"
              );
              foundVariants.setAsset("solana", counterparty.sourceDenom, {
                transferTypes: ["quote"],
                chainId: "solana",
                chainType: "solana",
                address: counterparty.sourceDenom,
                denom: counterparty.symbol,
                decimals: counterparty.decimals,
                coinGeckoId: skipSplAsset.coingecko_id,
              });
            }
          }
          continue;
        }
        const address =
          "address" in counterparty
            ? counterparty.address
            : counterparty.sourceDenom;
        const skipCounterparty = assets[counterparty.chainId]?.assets.find(
          (a) =>
            counterparty.chainType === "evm" &&
            address === NativeEVMTokenConstantAddress
              ? /**
                 * Skip labels native tokens as "native" and uses the symbol of the counterparty
                 */
                a.denom.toLowerCase() === address.toLowerCase() ||
                (a.denom.includes("native") &&
                  a.symbol?.toLowerCase() === counterparty.symbol.toLowerCase())
              : a.denom.toLowerCase() === address.toLowerCase()
        );

        if (!skipCounterparty) continue;

        noteMergeCandidate(index, counterparty.chainId.toString(), address, {
          chainId: counterparty.chainId.toString(),
          denom: skipCounterparty.denom,
          decimals: counterparty.decimals,
        });

        if (counterparty.chainType === "cosmos") {
          const c = counterparty as CosmosCounterparty;

          foundVariants.setAsset(c.chainId, address, {
            transferTypes: ["quote"],
            chainId: c.chainId,
            chainType: "cosmos",
            address: address,
            denom: c.symbol,
            decimals: c.decimals,
            coinGeckoId: skipCounterparty.coingecko_id,
          });
        }

        if (counterparty.chainType === "evm") {
          const c = counterparty as EVMCounterparty;

          foundVariants.setAsset(c.chainId.toString(), address, {
            transferTypes: ["quote"],
            chainId: c.chainId,
            chainType: "evm",
            address: address,
            denom: c.symbol,
            decimals: c.decimals,
            coinGeckoId: skipCounterparty.coingecko_id,
          });
        }
      }

      // IBC shared origin assets
      // Every match has the same origin, which must support forwarding.
      const originChain = skipChains.find(
        (c) => c.chain_id === chainAsset.origin_chain_id
      );
      const sharedOriginAssets = originChain?.pfm_enabled
        ? Object.values(assets).flatMap(({ assets }) =>
            assets.filter(
              (asset) =>
                asset.origin_chain_id === chainAsset.origin_chain_id &&
                asset.origin_denom.toLowerCase() ===
                  chainAsset.origin_denom.toLowerCase() &&
                asset.denom.toLowerCase() !== chainAsset.denom.toLowerCase()
            )
          )
        : [];

      for (const sharedOriginAsset of sharedOriginAssets) {
        // Shared-origin assets are never route-checked.
        mergeCandidates.delete(
          BridgeAssetMap.makeKey(
            sharedOriginAsset.chain_id,
            sharedOriginAsset.denom
          )
        );
        const chainInfo = sharedOriginAsset.is_evm
          ? {
              chainId: Number(sharedOriginAsset.chain_id),
              chainType: "evm" as const,
            }
          : !sharedOriginAsset.is_svm
            ? {
                chainId: sharedOriginAsset.chain_id as string,
                chainType: "cosmos" as const,
              }
            : undefined;

        if (!chainInfo) continue;

        foundVariants.setAsset(
          sharedOriginAsset.chain_id,
          sharedOriginAsset.denom,
          {
            ...chainInfo,
            transferTypes: ["quote"],
            address: sharedOriginAsset.denom,
            denom:
              sharedOriginAsset.recommended_symbol ??
              sharedOriginAsset.symbol ??
              sharedOriginAsset.name ??
              sharedOriginAsset.denom,
            decimals: sharedOriginAsset.decimals ?? asset.decimals,
            coinGeckoId: sharedOriginAsset.coingecko_id,
          }
        );
      }

      // Drop family-merge destinations (withdraw) or sources (deposit) Skip
      // cannot route.
      const unroutable = await this.findUnroutableTransferCandidates({
        direction,
        chain,
        asset,
        chainAsset,
        allowMultiTx,
        allowFastTransfer,
        candidates: [...mergeCandidates.values()],
      });
      for (const key of unroutable) foundVariants.delete(key);

      // TODO: when Skip supports new features
      // * CCTP variants
      // * EVM swappable variants

      return foundVariants.assets;
    } catch (e) {
      // Only pure lookup over already-fetched registry data can land here
      // (infra failures reject above, before the try), so a throw is always
      // a bug or malformed registry data, never a normal condition. Log it
      // in production too: a silent catch here hid the counterparty
      // mutation bug as unexplainable empty results for months.
      // Uses the already-resolved assets/skipChains from above: re-awaiting
      // the cached getters here could itself throw (evicted entry plus a
      // failed refresh), which would escape this catch and turn the
      // intended empty-result degradation into a rejection.
      console.warn(
        `[Skip] supported-assets lookup threw for ${asset.address} on ${
          chain.chainId
        }: ${
          e instanceof Error ? e.message : String(e)
        }; unscoped registry chains=${
          Object.keys(assets ?? {}).length
        }, chain list=${skipChains?.length ?? 0}`
      );
      return [];
    }
  }

  /**
   * The alloy's transmuter members, or undefined when unknown (no lookup in
   * the context, a failure or a timeout), in which case route discovery falls
   * back to the variant family as before.
   */
  protected async getAlloyMemberDenoms(
    alloyedDenom: string
  ): Promise<Set<string> | undefined> {
    if (!this.ctx.getAlloyMemberDenoms) return undefined;
    const members = await withTimeout(
      this.ctx.getAlloyMemberDenoms(alloyedDenom),
      ROUTE_PROBE_REQUEST_TIMEOUT_MS
    ).catch(() => undefined);
    return members?.length ? new Set(members) : undefined;
  }

  /**
   * Keys of family-merge candidates (withdraw destinations, deposit sources)
   * Skip definitively cannot route, checked with a real `/route` request (the
   * quote request body) at a probe amount worth about $ROUTE_PROBE_USD.
   * Answers are cached per direction, Osmosis asset and candidate for 30
   * minutes. Fail-open: with no price for the asset, or any answer that is
   * not a definitive no-route (timeout, 5xx, rate limit), candidates are kept
   * and left to the quote error.
   *
   * With `allowFastTransfer`, a candidate with no standard route gets a second
   * check with `go_fast` and is kept if Skip has a fast route for it. Without
   * this, a pair only Go Fast can route (Base or Arbitrum ETH into allETH) is
   * dropped here, and its fast quote is never requested.
   */
  protected async findUnroutableTransferCandidates({
    direction,
    chain,
    asset,
    chainAsset,
    allowMultiTx,
    allowFastTransfer,
    candidates,
  }: {
    direction: "deposit" | "withdraw";
    chain: BridgeChain;
    asset: BridgeAsset;
    chainAsset: SkipAsset;
    allowMultiTx?: boolean;
    allowFastTransfer?: boolean;
    candidates: RouteProbeCandidate[];
  }): Promise<string[]> {
    if (candidates.length === 0 || !this.ctx.getAssetUsdPrice) return [];
    const price = await withTimeout(
      this.ctx.getAssetUsdPrice(asset.address),
      ROUTE_PROBE_REQUEST_TIMEOUT_MS
    ).catch(() => undefined);
    if (!price || !price.isPositive()) return [];

    const isWithdraw = direction === "withdraw";
    // Deposits offered only for multi-tx callers need it to route.
    const multiTx = !isWithdraw && allowMultiTx === true;
    // Every candidate shares the Osmosis asset's family, so a USDC Osmosis
    // asset means a USDC transfer either way, and no fast quote is ever
    // offered for it (see `isUsdcAsset`).
    const checkFastRoutes =
      allowFastTransfer === true && !isUsdcAsset(chainAsset);
    const osmosis = {
      denom: chainAsset.denom,
      chainId: chain.chainId.toString(),
      decimals: chainAsset.decimals ?? asset.decimals,
    };
    return findUnroutableCandidates(candidates, async (candidate) => {
      const [from, to] = isWithdraw
        ? [osmosis, candidate]
        : [candidate, osmosis];
      // The input amount is in the source token's own decimals.
      const probeAmount = new Dec(ROUTE_PROBE_USD)
        .quo(price)
        .mul(DecUtils.getTenExponentN(from.decimals))
        .truncate()
        .toString();

      const isRoutable = (fast: boolean) =>
        cached({
          cache: this.ctx.cache,
          key: `${SkipBridgeProvider.ID}_route_probe_${direction}${
            multiTx ? "_multi" : ""
          }${fast ? "_fast" : ""}_${osmosis.denom}_${candidate.chainId}_${
            candidate.denom
          }`,
          ttl: process.env.NODE_ENV === "test" ? -1 : 1000 * 60 * 30,
          // A timeout rejects, so it is neither cached nor treated as a drop.
          getFreshValue: () =>
            withTimeout(
              this.skipClient
                .route({
                  source_asset_denom: from.denom,
                  source_asset_chain_id: from.chainId,
                  dest_asset_denom: to.denom,
                  dest_asset_chain_id: to.chainId,
                  amount_in: probeAmount,
                  ...(multiTx ? { allow_multi_tx: true } : {}),
                  ...(fast ? { go_fast: true } : {}),
                })
                // A go_fast request can still return a standard route, which
                // the standard check already ruled out. Only a real fast leg
                // makes the candidate routable, as in getQuote.
                .then((route) => !fast || hasFastTransferLeg(route))
                .catch((e) => {
                  if (isDefinitiveNoRouteError(e)) return false;
                  throw e;
                }),
              ROUTE_PROBE_REQUEST_TIMEOUT_MS
            ),
        });

      // The fast check only runs for candidates with no standard route, so
      // it adds no request for pairs that already route.
      return (
        (await isRoutable(false)) ||
        (checkFastRoutes && (await isRoutable(true)))
      );
    });
  }

  async getTransactionData(
    params: GetBridgeQuoteParams
  ): Promise<BridgeTransactionRequest> {
    const quote = await this.getQuote(params);
    const transactionRequest = quote.transactionRequest!;
    const estimatedGasFee = await this.estimateGasFee(
      params,
      transactionRequest
    );
    return transactionRequest.type === "cosmos" && estimatedGasFee?.gas
      ? {
          ...transactionRequest,
          gasFee: {
            gas: estimatedGasFee.gas,
            denom: estimatedGasFee.address,
            amount: estimatedGasFee.amount,
          },
        }
      : transactionRequest;
  }

  async createTransaction(
    fromChainId: string,
    address: Address,
    messages: SkipMsg[]
  ) {
    for (const message of messages) {
      if ("evm_tx" in message) {
        return await this.createEvmTransaction(
          fromChainId,
          address,
          message.evm_tx
        );
      }

      if ("multi_chain_msg" in message) {
        return await this.createCosmosTransaction(message.multi_chain_msg);
      }

      if ("svm_tx" in message) {
        return this.createSolanaTransaction(message.svm_tx);
      }
    }
  }

  /**
   * Builds the ordered user-signed steps of a multi-tx route, one per msg.
   * Later cosmos steps are quote-time drafts: their sender is the address
   * Skip derived from the quote's address list, so before signing they must
   * be rebuilt via `getTransactionStep` with the wallet's real address on
   * that chain.
   */
  async createTransactionSteps(
    evmSenderAddress: Address,
    messages: SkipMsg[],
    operations?: unknown[]
  ): Promise<BridgeTransactionStep[]> {
    const steps: BridgeTransactionStep[] = [];
    for (const [index, message] of messages.entries()) {
      if ("evm_tx" in message) {
        steps.push({
          ...(await this.createEvmTransaction(
            message.evm_tx.chain_id,
            evmSenderAddress,
            message.evm_tx
          )),
          chainId: Number(message.evm_tx.chain_id),
        });
      } else if ("svm_tx" in message) {
        steps.push(this.createSolanaTransaction(message.svm_tx));
      } else if ("multi_chain_msg" in message) {
        const chainId = message.multi_chain_msg.chain_id;
        const cosmosTx = await this.createCosmosTransaction(
          message.multi_chain_msg
        );
        const messageData = JSON.parse(message.multi_chain_msg.msg);
        // When the step pays fees in the asset the route delivers, the fee
        // must fit what the route reserves for it (msgs are one per tx, so
        // the msg's index is its tx_index in the operations).
        const feeDenom = this.ctx.chainList.find((c) => c.chain_id === chainId)
          ?.feeCurrencies?.[0]?.coinMinimalDenom;
        const feeBudget =
          operations && feeDenom
            ? this.getStepFeeBudget(
                operations,
                index,
                this.getMsgSpend(messageData, feeDenom),
                feeDenom
              )
            : undefined;
        // Estimate gas only for steps after the first: the first step's gas
        // is estimated by the caller through the regular quote path.
        const gasFee =
          index > 0
            ? await this.estimateCosmosStepGasFee(
                chainId,
                cosmosTx,
                messageData.sender,
                feeBudget
              )
            : undefined;
        steps.push({
          type: "cosmos",
          msgs: cosmosTx.msgs,
          gasFee,
          chainId,
        });
      } else {
        // Every msg is a transaction the user must sign, in order. Skipping
        // one would present the remaining steps as the whole route (a
        // dropped first-leg burn would leave the later step to sign against
        // funds that never moved), so refuse rather than build a partial
        // route.
        throw new BridgeQuoteError({
          bridgeId: SkipBridgeProvider.ID,
          errorType: "UnsupportedQuoteError",
          message: `Unsupported message type in multi-tx route: ${Object.keys(
            message
          ).join(", ")}`,
        });
      }
    }
    return steps;
  }

  /**
   * Gas fee for an intermediate-chain cosmos step, sized to fit the funds
   * available to pay it when a `feeBudget` is known.
   *
   * The account may not exist or be funded yet (funds arrive with the prior
   * step), so simulation failures fall back to the msg's fallback gas limit.
   * The fee is first priced at the chain's default (safe-side high) gas
   * price; when the step's fee is paid from the arriving funds, the amount
   * available for it is fixed (the route reserves a flat amount on the
   * intermediate chain), and the safe-side price can exceed that reserve
   * even though the chain's minimum price fits. So when the safe-priced fee
   * exceeds the budget, it is repriced at the chain's minimum gas price and,
   * if still over, the gas limit is capped into the budget. A capped limit
   * without margin over what a real simulation measured cannot reliably
   * succeed, so that case
   * throws (`BridgeFeeExceedsBudgetMessage`) instead of building a
   * transaction doomed to fail; a fallback-derived limit is a deliberate
   * overestimate and may be capped freely. Returns undefined only when the
   * chain's fee token can't be resolved; signing then falls back to
   * wallet-side estimation.
   */
  async estimateCosmosStepGasFee(
    chainId: string,
    tx: CosmosBridgeTransactionRequest & { fallbackGasLimit?: number },
    senderAddress: string,
    feeBudget?: { denom: string; amount: string }
  ): Promise<CosmosBridgeTransactionRequest["gasFee"] | undefined> {
    const gasMultiplier = 1.5;

    let simulatedGas: number | undefined;
    try {
      const { gasUsed } = await simulateCosmosTxBody({
        chainId,
        chainList: this.ctx.chainList,
        body: {
          messages: await Promise.all(
            tx.msgs.map(async (msg) =>
              (await this.getProtoRegistry()).encodeAsAny(msg)
            )
          ),
        },
        bech32Address: senderAddress,
      });
      simulatedGas = gasUsed;
    } catch {
      // account not funded yet, LCD lagging the arrival, or simulation
      // unavailable: fall back to the msg's conservative gas limit below
    }
    const baseGas = simulatedGas ?? tx.fallbackGasLimit;
    if (!baseGas) return undefined;
    const gasLimit = Math.round(baseGas * gasMultiplier);

    // Price at the chain's default fee token without checking the account's
    // balances, which don't hold the funds yet at quote time.
    let feeDenom: string;
    let safePrice: Dec;
    try {
      ({ feeDenom, gasPrice: safePrice } = await getDefaultGasPrice({
        chainId,
        chainList: this.ctx.chainList,
      }));
    } catch {
      return undefined;
    }

    const priceGas = (gas: number, price: Dec) =>
      price.mul(new Dec(gas)).roundUp().toString();

    const safeFee = {
      gas: String(gasLimit),
      denom: feeDenom,
      amount: priceGas(gasLimit, safePrice),
    };
    if (!feeBudget || feeBudget.denom !== feeDenom) return safeFee;

    const budget = BigInt(feeBudget.amount);
    if (BigInt(safeFee.amount) <= budget) return safeFee;

    // The chain's minimum viable gas price: the registry's low step, except
    // on fee-market chains where the current dynamic price is the floor.
    const chain = this.ctx.chainList.find((c) => c.chain_id === chainId);
    const hasFeeMarket = Boolean(chain?.features?.includes("osmosis-txfees"));
    const lowStep = chain?.feeCurrencies?.find(
      (fc) => fc.coinMinimalDenom === feeDenom
    )?.gasPriceStep?.low;
    const minPrice =
      !hasFeeMarket && lowStep != null ? new Dec(String(lowStep)) : safePrice;

    const minPricedAmount = priceGas(gasLimit, minPrice);
    if (BigInt(minPricedAmount) <= budget) {
      return {
        gas: String(gasLimit),
        denom: feeDenom,
        amount: minPricedAmount,
      };
    }

    // Past here the budget cannot buy the full gas limit even at the floor
    // price, so the only remaining option is to cap the limit into it.
    //
    // A SIMULATED limit must never be capped. Simulation under-reports what
    // execution actually uses (measured 27% low on a live Noble step:
    // 94,028 simulated against 119,829 used), which is exactly why the
    // normal path applies `gasMultiplier`. Any cap below the full multiplied
    // limit re-enters the range where the transaction can run out of gas,
    // and an out-of-gas failure charges the fee, consumes the whole reserve,
    // and strands the funds with nothing left to fund a retry. Refuse
    // instead, with copy telling the user to top up the fee token.
    //
    // A FALLBACK limit has no simulation to under-report and is a
    // deliberate overestimate of a known message shape, so capping it is
    // safe and keeps quotes working when the account is not funded yet.
    const cappedGas = Number(
      new Dec(feeBudget.amount).quo(minPrice).truncate().toString()
    );
    if (simulatedGas === undefined && cappedGas > 0) {
      return {
        gas: String(cappedGas),
        denom: feeDenom,
        amount: priceGas(cappedGas, minPrice),
      };
    }

    throw new BridgeQuoteError({
      bridgeId: SkipBridgeProvider.ID,
      errorType: "CreateCosmosTxError",
      message: BridgeFeeExceedsBudgetMessage,
    });
  }

  /**
   * Funds available to pay an intermediate step's fee out of the assets the
   * route itself delivers: the amount arriving on the step's chain (the
   * previous transaction's final `amount_out`) minus what the step's built
   * msg spends. Positive only when the route reserves something for fees
   * (e.g. Skip holds back a flat amount on CCTP legs). Returns undefined
   * when the step doesn't spend the fee token (fees then come from the
   * account's own balance, checked elsewhere) or the route data doesn't
   * carry the amounts — callers then leave the fee uncapped.
   */
  protected getStepFeeBudget(
    operations: unknown[],
    txIndex: number,
    spend: { denom: string; amount: string } | undefined,
    feeDenom: string
  ): { denom: string; amount: string } | undefined {
    if (!spend || spend.denom !== feeDenom || txIndex <= 0) return undefined;
    let arrival: bigint | undefined;
    for (const operation of operations) {
      if (
        operation &&
        typeof operation === "object" &&
        (operation as { tx_index?: number }).tx_index === txIndex - 1
      ) {
        const amountOut = (operation as { amount_out?: string }).amount_out;
        if (typeof amountOut !== "string") continue;
        try {
          arrival = BigInt(amountOut);
        } catch {
          return undefined;
        }
      }
    }
    if (arrival === undefined) return undefined;
    let budget: bigint;
    try {
      budget = arrival - BigInt(spend.amount);
    } catch {
      return undefined;
    }
    if (budget <= BigInt(0)) return undefined;
    return { denom: spend.denom, amount: budget.toString() };
  }

  /** The amount a step's parsed msg spends in `feeDenom`, if any: the IBC
   *  transfer token or the matching cosmwasm funds entry. */
  protected getMsgSpend(
    messageData: unknown,
    feeDenom: string
  ): { denom: string; amount: string } | undefined {
    const data = messageData as {
      token?: { denom?: string; amount?: string };
      funds?: { denom?: string; amount?: string }[];
    };
    const candidates = data?.token ? [data.token] : (data?.funds ?? []);
    const spend = candidates.find((coin) => coin?.denom === feeDenom);
    return spend?.denom && spend.amount
      ? { denom: spend.denom, amount: spend.amount }
      : undefined;
  }

  /** Balance of `denom` held by `address`, via the chain's registry LCD.
   *  Returns undefined when it can't be determined. */
  protected async getCosmosBalance(
    chainId: string,
    address: string,
    denom: string
  ): Promise<bigint | undefined> {
    const rest = this.ctx.chainList.find((c) => c.chain_id === chainId)?.apis
      ?.rest?.[0]?.address;
    if (!rest) return undefined;
    try {
      const { balance } = await apiClient<{ balance?: { amount?: string } }>(
        `${rest.replace(
          /\/$/,
          ""
        )}/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=${encodeURIComponent(
          denom
        )}`
      );
      return BigInt(balance?.amount ?? "0");
    } catch {
      return undefined;
    }
  }

  /**
   * Rebuilds one intermediate-chain step of a multi-tx route for signing:
   * the ORIGINALLY QUOTED route's msgs refreshed (never a new route — after
   * the first tx has moved the funds, re-routing could select different
   * operations entirely), the wallet's real account on that chain as sender
   * (a bech32-converted address is invalid on chains with non-118 key
   * derivation, e.g. Injective), fresh timeout, fresh gas estimate.
   */
  async getTransactionStep(
    params: GetBridgeTransactionStepParams
  ): Promise<CosmosBridgeTransactionRequest> {
    const { step, fromChain, toChain } = params;

    const routeData = params.route as Partial<SkipMultiTxRouteData> | null;
    if (
      !routeData ||
      typeof routeData.source_asset_denom !== "string" ||
      typeof routeData.source_asset_chain_id !== "string" ||
      typeof routeData.dest_asset_denom !== "string" ||
      typeof routeData.dest_asset_chain_id !== "string" ||
      typeof routeData.amount_in !== "string" ||
      typeof routeData.amount_out !== "string" ||
      !Array.isArray(routeData.operations) ||
      !Array.isArray(routeData.required_chain_addresses)
    ) {
      throw new BridgeQuoteError({
        bridgeId: SkipBridgeProvider.ID,
        errorType: "CreateCosmosTxError",
        message: "Missing or invalid multi-tx route data for step rebuild",
      });
    }

    const addressList = await this.getAddressList(
      routeData.required_chain_addresses,
      params.fromAddress,
      params.toAddress,
      fromChain,
      toChain,
      { [step.chainId]: step.senderAddress }
    );

    const { msgs } = await this.skipClient
      .messages({
        address_list: addressList,
        source_asset_denom: routeData.source_asset_denom,
        source_asset_chain_id: routeData.source_asset_chain_id,
        dest_asset_denom: routeData.dest_asset_denom,
        dest_asset_chain_id: routeData.dest_asset_chain_id,
        amount_in: routeData.amount_in,
        amount_out: routeData.amount_out,
        // The quote's own tolerance, so every step signs the same one. Routes
        // persisted before it was stored fall back to the default.
        slippage_tolerance_percent:
          typeof routeData.slippage_tolerance_percent === "string"
            ? routeData.slippage_tolerance_percent
            : DEFAULT_SLIPPAGE_PERCENT.toString(),
        // Stored routes embed relay fee quotes that expire ~30 minutes
        // after quoting, and Skip rejects a msgs build whose submitted
        // operations carry an expired one. Strip them so the rebuild works
        // however long the funds took to arrive (see helper doc below).
        operations: removeSmartRelayFeeQuotes(routeData.operations),
      })
      .catch((error) => {
        // Backstop should Skip still deem the stored route expired: name
        // the failure so the UI can show recovery copy instead of a
        // generic error.
        if (
          error instanceof Error &&
          /quote has expired/i.test(error.message)
        ) {
          throw new BridgeQuoteError({
            bridgeId: SkipBridgeProvider.ID,
            errorType: "CreateCosmosTxError",
            message: BridgeRouteExpiredMessage,
          });
        }
        throw error;
      });

    const stepMsg = msgs.find(
      (msg): msg is { multi_chain_msg: SkipMultiChainMsg } =>
        "multi_chain_msg" in msg &&
        msg.multi_chain_msg.chain_id === step.chainId
    );
    if (!stepMsg) {
      throw new BridgeQuoteError({
        bridgeId: SkipBridgeProvider.ID,
        errorType: "CreateCosmosTxError",
        message: `Route no longer includes a transaction on ${step.chainId}`,
      });
    }

    // The step must be signed by the wallet's own account: reject a build
    // whose sender is not the provided address rather than hand back a tx
    // the wallet cannot sign (or worse, one routing funds via an account
    // the user does not control).
    const messageData = JSON.parse(stepMsg.multi_chain_msg.msg);
    if (messageData.sender !== step.senderAddress) {
      throw new BridgeQuoteError({
        bridgeId: SkipBridgeProvider.ID,
        errorType: "CreateCosmosTxError",
        message: `Built step sender ${messageData.sender} does not match wallet address ${step.senderAddress} on ${step.chainId}`,
      });
    }

    const cosmosTx = await this.createCosmosTransaction(
      stepMsg.multi_chain_msg
    );

    // Fee budget for this step: the route's reserved amount is the floor,
    // improved by the account's live balance when that reads higher — the
    // balance includes the arrived funds plus any top-ups the user made, so
    // topping up the fee token genuinely raises what can be spent on fees.
    // A short or failed balance read never shrinks the budget below the
    // route's reserve (the read can lag the arrival).
    const feeDenom = this.ctx.chainList.find((c) => c.chain_id === step.chainId)
      ?.feeCurrencies?.[0]?.coinMinimalDenom;
    const spend = feeDenom
      ? this.getMsgSpend(messageData, feeDenom)
      : undefined;
    let feeBudget =
      feeDenom && spend
        ? this.getStepFeeBudget(
            routeData.operations,
            msgs.indexOf(stepMsg),
            spend,
            feeDenom
          )
        : undefined;
    if (feeDenom && spend) {
      const balance = await this.getCosmosBalance(
        step.chainId,
        step.senderAddress,
        feeDenom
      );
      if (balance !== undefined) {
        const liveBudget = balance - BigInt(spend.amount);
        if (liveBudget > BigInt(feeBudget?.amount ?? "0")) {
          feeBudget = { denom: feeDenom, amount: liveBudget.toString() };
        }
      }
    }

    const gasFee = await this.estimateCosmosStepGasFee(
      step.chainId,
      cosmosTx,
      step.senderAddress,
      feeBudget
    );

    return {
      type: "cosmos",
      msgs: cosmosTx.msgs,
      gasFee,
    };
  }

  async createCosmosTransaction(
    message: SkipMultiChainMsg
  ): Promise<CosmosBridgeTransactionRequest & { fallbackGasLimit?: number }> {
    const messageData = JSON.parse(message.msg);

    if ("contract" in messageData) {
      // is a cosmwasm contract call

      const cosmwasmData = messageData as {
        sender: string;
        contract: string;
        msg: object;
        funds: {
          denom: string;
          amount: string;
        }[];
      };

      const { typeUrl, value: msg } = await makeExecuteCosmwasmContractMsg({
        sender: cosmwasmData.sender,
        contract: cosmwasmData.contract,
        msg: cosmwasmData.msg,
        funds: cosmwasmData.funds,
      });

      return {
        type: "cosmos",
        msgs: [{ typeUrl, value: msg }],
        fallbackGasLimit: makeExecuteCosmwasmContractMsg.gas,
      };
    } else {
      // is an ibc transfer

      /**
       * Always use the receiver address to get the timeout height.
       * For chains with PFM enabled, the destination chain is not the same as
       * the toChain. Therefore, we need to derive the immediate next hop height.
       */
      const timeoutHeight = await this.ctx.getTimeoutHeight({
        destinationAddress: messageData.receiver,
      });

      const { typeUrl, value } = await makeIBCTransferMsg({
        sourcePort: messageData.source_port,
        sourceChannel: messageData.source_channel,
        token: {
          denom: messageData.token.denom,
          amount: messageData.token.amount,
        },
        sender: messageData.sender,
        receiver: messageData.receiver,
        // @ts-ignore
        timeoutHeight,
        timeoutTimestamp: messageData?.timeout_timestamp ?? BigInt(0),
        memo: messageData.memo,
      });

      return {
        type: "cosmos",
        msgs: [{ typeUrl, value }],
        fallbackGasLimit: makeIBCTransferMsg.gas,
      };
    }
  }

  /** Skip builds the complete Solana transaction; the user's SVM wallet
   *  (e.g. Phantom) signs and sends it as-is. */
  createSolanaTransaction(
    svmTx: SkipSvmTx
  ): SolanaBridgeTransactionRequest & { chainId: string } {
    return {
      type: "solana",
      chainId: svmTx.chain_id,
      txBase64: svmTx.tx,
      signerAddress: svmTx.signer_address,
    };
  }

  async createEvmTransaction(
    chainID: string,
    sender: Address,
    message: SkipEvmTx
  ): Promise<EvmBridgeTransactionRequest> {
    let approvalTransactionRequest;
    if (message.required_erc20_approvals.length > 0) {
      approvalTransactionRequest = await this.getApprovalTransactionRequest(
        chainID,
        message.required_erc20_approvals[0].token_contract,
        sender,
        message.required_erc20_approvals[0].spender,
        message.required_erc20_approvals[0].amount
      );
    }

    return {
      type: "evm",
      to: message.to as Address,
      data: `0x${message.data}`,
      value: numberToHex(BigInt(message.value)),
      approvalTransactionRequest,
    };
  }

  private getViemProvider(chainID: string) {
    const evmChain = EthereumChainInfo.find(
      (chain) => chain.id.toString() === chainID
    );

    if (!evmChain) {
      throw new Error("Could not find EVM chain");
    }

    const provider = createPublicClient({
      chain: evmChain,
      transport: getServerEvmRpcTransport(evmChain, {
        timeout: 3_000,
        retryCount: 0,
      }),
    });

    return provider;
  }

  /**
   * The route through an alloy member hops through an intermediate chain,
   * where a failed transfer refunds to the sender's own key on that chain. A
   * contract wallet (e.g. a passkey smart wallet) has no key there, so the
   * route is refused for one. An RPC failure also refuses it. An EIP-7702
   * delegated account's code is only its delegation designator
   * (`0xef0100` followed by the delegate address); it keeps its own key.
   */
  private async assertSenderHoldsKey(chainId: string, address: string) {
    const code = await this.getViemProvider(chainId).getCode({
      address: address as Address,
    });
    if (code && code !== "0x" && !/^0xef0100[0-9a-f]{40}$/i.test(code)) {
      throw new BridgeQuoteError({
        bridgeId: SkipBridgeProvider.ID,
        errorType: "UnsupportedQuoteError",
        message: "Contract wallets cannot deposit through an alloy member",
      });
    }
  }

  async getApprovalTransactionRequest(
    chainID: string,
    tokenAddress: Address,
    owner: Address,
    spender: Address,
    amount: string
  ): Promise<
    | {
        to: string;
        data: string;
      }
    | undefined
  > {
    const provider = this.getViemProvider(chainID);

    const allowance = await provider.readContract({
      abi: erc20Abi,
      address: tokenAddress,
      functionName: "allowance",
      args: [owner, spender],
    });

    if (BigInt(allowance.toString()) >= BigInt(amount)) {
      return;
    }

    const approveTxData = encodeFunctionData({
      abi: erc20Abi,
      functionName: "approve",
      args: [spender, BigInt(amount)],
    });

    return {
      to: tokenAddress,
      data: approveTxData,
    };
  }

  async getAsset(chain: BridgeChain, asset: BridgeAsset) {
    const chainID = chain.chainId.toString();

    const chainAssets = await this.getAssets(chainID);

    // A registry response that omits the requested chain is a lookup miss
    // ("no assets on this chain"), not an outage: guard it so callers see
    // "asset not found" rather than a TypeError rejection that clients
    // would classify as a provider failure and retry forever.
    for (const skipAsset of chainAssets[chainID]?.assets ?? []) {
      if (chain.chainType === "evm") {
        // For the chain's native EVM token, only match assets without token_contract.
        // For Ethereum specifically, Skip may have two ETH entries: one with token_contract
        // (not routable) and one without (native, which is routable).
        if (
          asset.address.toLowerCase() ===
          NativeEVMTokenConstantAddress.toLowerCase()
        ) {
          if (!skipAsset.token_contract) return skipAsset;
          continue;
        }

        // For ERC20 tokens, match by token_contract
        if (
          asset.address.toLowerCase() ===
          skipAsset.token_contract?.toLowerCase()
        ) {
          return skipAsset;
        }
      }

      if (chain.chainType === "cosmos") {
        if (asset.address.toLowerCase() === skipAsset.denom.toLowerCase()) {
          return skipAsset;
        }
      }

      // Other chain types (e.g. Solana): match by denom exactly. Base58
      // addresses are case-sensitive, so no case folding here.
      if (chain.chainType !== "cosmos" && chain.chainType !== "evm") {
        if (asset.address === skipAsset.denom) {
          return skipAsset;
        }
      }
    }
  }

  getAssets(chainID?: string) {
    return cached({
      cache: this.ctx.cache,
      key: SkipBridgeProvider.ID + `_assets_${chainID}`,
      ttl: 1000 * 60 * 30, // 30 minutes
      // A degraded registry response (e.g. a rate-limited 200 with an empty
      // body) must not be cached as 30 minutes of truth: an empty registry
      // reads as "asset unsupported" downstream, which silently bypasses the
      // client's retry and re-poll machinery (observed in QA as a Skip-only
      // asset intermittently rendering external-only). Failing the check
      // makes `cached` throw instead, so it propagates as a provider
      // failure the client retries.
      getFreshValue: () =>
        this.skipClient.assets({
          chainID,
        }),
      checkValue: (value) => {
        // `cached` types the checked value as unknown; it is the fresh/cached
        // return of skipClient.assets. A scoped request must return the
        // requested chain with a POPULATED asset list: a genuinely
        // unsupported asset is a denom absent from a populated registry,
        // while a missing or empty chain entry is the degraded shape
        // (observed cached from a rate-limited upstream, reproducing the
        // success-with-empty bug). Unscoped requests must be non-empty.
        const registry = value as Awaited<ReturnType<SkipApiClient["assets"]>>;
        return (
          (chainID
            ? Boolean(registry?.[chainID]?.assets?.length)
            : Object.keys(registry ?? {}).length > 0) ||
          "degraded or empty Skip asset registry response"
        );
      },
    });
  }

  getChains() {
    return cached({
      cache: this.ctx.cache,
      key: SkipBridgeProvider.ID + "_chains",
      ttl: 1000 * 60 * 30, // 30 minutes
      getFreshValue: () => this.skipClient.chains(),
      // see getAssets: never cache a degraded/empty registry response
      checkValue: (value) => {
        const chains = value as Awaited<ReturnType<SkipApiClient["chains"]>>;
        return (chains?.length ?? 0) > 0 || "empty Skip chains response";
      },
    });
  }

  async getAddressList(
    chainIDs: string[],
    fromAddress: string,
    toAddress: string,
    fromChain: BridgeChain,
    toChain: BridgeChain,
    /**
     * Wallet-provided addresses by chain id, taking precedence over the
     * bech32-derived fallback. Required for signing steps on chains whose
     * key derivation differs from the source address (e.g. Injective).
     */
    addressOverrides?: Record<string, string>
  ) {
    const [{ fromBech32, fromHex, toBech32 }, allSkipChains] =
      await Promise.all([import("@cosmjs/encoding"), this.getChains()]);

    const sourceChain = allSkipChains.find((c) => c.chain_id === chainIDs[0]);
    if (!sourceChain) {
      throw new Error(`Failed to find chain ${chainIDs[0]}`);
    }

    const destinationChain = allSkipChains.find(
      (c) => c.chain_id === chainIDs[chainIDs.length - 1]
    );
    if (!destinationChain) {
      throw new Error(`Failed to find chain ${chainIDs[chainIDs.length - 1]}`);
    }

    const addressList = [];

    for (const chainID of chainIDs) {
      const chain = allSkipChains.find((c) => c.chain_id === chainID);
      if (!chain) {
        throw new Error(`Failed to find chain ${chainID}`);
      }

      const override = addressOverrides?.[chainID];
      if (override) {
        addressList.push(override);
        continue;
      }

      if (
        chain.chain_type === "evm" &&
        chain.chain_id === String(fromChain.chainId) &&
        fromChain.chainType === "evm"
      ) {
        addressList.push(fromAddress);
      }

      if (
        chain.chain_type === "evm" &&
        chain.chain_id === String(toChain.chainId) &&
        toChain.chainType === "evm"
      ) {
        addressList.push(toAddress);
      }

      // Endpoint chains that are neither cosmos nor EVM (e.g. Solana,
      // chain_type "svm"): their addresses cannot be derived from anything,
      // so the given endpoint address is used verbatim.
      if (
        chain.chain_type !== "cosmos" &&
        chain.chain_type !== "evm" &&
        chain.chain_id === String(fromChain.chainId) &&
        fromChain.chainType !== "cosmos" &&
        fromChain.chainType !== "evm"
      ) {
        addressList.push(fromAddress);
        continue;
      }
      if (
        chain.chain_type !== "cosmos" &&
        chain.chain_type !== "evm" &&
        chain.chain_id === String(toChain.chainId) &&
        toChain.chainType !== "cosmos" &&
        toChain.chainType !== "evm"
      ) {
        addressList.push(toAddress);
        continue;
      }

      if (
        chain.chain_type === "cosmos" &&
        chain.chain_id === String(fromChain.chainId) &&
        fromChain.chainType === "cosmos"
      ) {
        if (!chain.bech32_prefix) {
          throw new Error(`Chain ${chain.chain_id} is missing bech32_prefix`);
        }

        try {
          const decodedAddress = fromBech32(fromAddress);
          if (!decodedAddress?.data) {
            throw new Error(`Invalid bech32 address: ${fromAddress}`);
          }
          addressList.push(toBech32(chain.bech32_prefix, decodedAddress.data));
        } catch (error) {
          throw new Error(
            `Failed to convert address ${fromAddress} for chain ${
              chain.chain_id
            }: ${error instanceof Error ? error.message : String(error)}`
          );
        }
        continue;
      }

      if (
        chain.chain_type === "cosmos" &&
        chain.chain_id === String(toChain.chainId) &&
        toChain.chainType === "cosmos"
      ) {
        if (!chain.bech32_prefix) {
          throw new Error(`Chain ${chain.chain_id} is missing bech32_prefix`);
        }

        try {
          const decodedAddress = fromBech32(toAddress);
          if (!decodedAddress?.data) {
            throw new Error(`Invalid bech32 address: ${toAddress}`);
          }
          addressList.push(toBech32(chain.bech32_prefix, decodedAddress.data));
        } catch (error) {
          throw new Error(
            `Failed to convert address ${toAddress} for chain ${
              chain.chain_id
            }: ${error instanceof Error ? error.message : String(error)}`
          );
        }
        continue;
      }

      // This is likely a multi hop IBC, which means either
      // to or from chain & respective addresses can include a cosmos
      // bech32 address that can be used to derive the middle hop cosmos
      // chain address.
      if (chain.chain_type === "cosmos") {
        // On a chain with Ethereum-style keys (coin type 60, e.g. Injective)
        // an address converted from a cosmos address belongs to no key the
        // user holds, yet Skip mints or refunds there if a later hop fails.
        // From an EVM source, the sender's own key is that chain's address.
        if (
          fromChain.chainType === "evm" &&
          chain.bech32_prefix &&
          this.ctx.chainList.find((c) => c.chain_id === chain.chain_id)
            ?.slip44 === 60
        ) {
          addressList.push(
            toBech32(chain.bech32_prefix, fromHex(fromAddress.slice(2)))
          );
          continue;
        }

        let bech32Address: string | null = null;
        if (fromChain.chainType === "cosmos") bech32Address = fromAddress;
        if (toChain.chainType === "cosmos") bech32Address = toAddress;
        if (!bech32Address) continue;

        if (!chain.bech32_prefix) {
          throw new Error(`Chain ${chain.chain_id} is missing bech32_prefix`);
        }

        try {
          const decodedAddress = fromBech32(bech32Address);
          if (!decodedAddress?.data) {
            throw new Error(`Invalid bech32 address: ${bech32Address}`);
          }
          addressList.push(toBech32(chain.bech32_prefix, decodedAddress.data));
        } catch (error) {
          throw new Error(
            `Failed to convert address ${bech32Address} for chain ${
              chain.chain_id
            }: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      }
    }

    return addressList;
  }

  async estimateGasFee(
    params: GetBridgeQuoteParams,
    txData: BridgeTransactionRequest & { fallbackGasLimit?: number }
  ) {
    if (txData.type === "solana") {
      // The cluster prices the exact Skip-built transaction (signature fees
      // plus its compute-budget priority fee). This excludes the rent
      // deposit for accounts the burn creates, so signing still preflights
      // the SOL balance by simulating the transaction. An unpriceable
      // message (e.g. an expired blockhash) or an unreachable RPC leaves the
      // fee unknown, which the quote renders as such, never as zero.
      const lamports = await getSolanaTxFeeLamports(txData.txBase64).catch(
        () => undefined
      );
      if (lamports === undefined) return undefined;
      return {
        amount: lamports.toString(),
        denom: "SOL",
        decimals: 9,
        address: SOLANA_NATIVE_DENOM,
        coinGeckoId: "solana",
      };
    }

    if (txData.type === "evm") {
      const evmChain = EthereumChainInfo.find(
        ({ id: chainId }) => chainId === params.fromChain.chainId
      );

      if (!evmChain)
        throw new Error(
          "Could not find EVM chain: " + params.fromChain.chainId
        );

      const provider = createPublicClient({
        chain: evmChain,
        transport: getServerEvmRpcTransport(evmChain, {
          timeout: 3_000,
          retryCount: 0,
        }),
      });

      const estimatedGas = await this.estimateEvmGasWithStateOverrides(
        provider,
        params,
        txData
      );
      if (estimatedGas === BigInt(0)) {
        return;
      }

      // Price gas at the wallet's worst case: wallets sign EIP-1559 txs
      // budgeting maxFeePerGas (~2x base fee + tip), so a max-amount input
      // clamped by a legacy eth_gasPrice estimate (~base + tip) still
      // overshoots the sender's balance at signing time.
      const gasPrice = await provider
        .estimateFeesPerGas()
        .then((fees) => fees.maxFeePerGas)
        .catch(() => provider.getGasPrice());

      if (!gasPrice) {
        throw new Error("Failed to get gas price");
      }

      const gasCost = estimatedGas * gasPrice;

      return {
        amount: gasCost.toString(),
        denom: evmChain.nativeCurrency.symbol,
        decimals: evmChain.nativeCurrency.decimals,
        address: NativeEVMTokenConstantAddress,
      };
    }

    if (txData.type === "cosmos") {
      const txSimulation = await estimateGasFee({
        chainId: params.fromChain.chainId.toString(),
        chainList: this.ctx.chainList,
        body: {
          messages: await Promise.all(
            txData.msgs.map(async (msg) =>
              (await this.getProtoRegistry()).encodeAsAny(msg)
            )
          ),
        },
        bech32Address: params.fromAddress,
        fallbackGasLimit: txData.fallbackGasLimit,
      }).catch((e) => {
        if (
          e instanceof Error &&
          e.message.includes(
            "No fee tokens found with sufficient balance on account"
          )
        ) {
          throw new BridgeQuoteError({
            bridgeId: SkipBridgeProvider.ID,
            errorType: "InsufficientAmountError",
            message: e.message,
          });
        } else if (
          e instanceof Error &&
          e.message.includes("account") &&
          e.message.includes("not found")
        ) {
          throw new BridgeQuoteError({
            bridgeId: SkipBridgeProvider.ID,
            errorType: "AccountNotFoundError",
            message: e.message,
          });
        }

        throw e;
      });

      const gasFee = txSimulation.amount[0];
      const chainAssets = await this.getAssets();
      const { assets } = chainAssets[params.fromChain.chainId.toString()];

      const gasAsset = assets?.find((asset) => asset.denom === gasFee.denom);

      return {
        gas: txSimulation.gas,
        amount: gasFee.amount,
        denom: gasAsset?.symbol ?? gasFee.denom,
        decimals: gasAsset?.decimals ?? 0,
        address: gasAsset?.denom ?? gasFee.denom,
        coinGeckoId: gasAsset?.coingecko_id,
      };
    }
  }

  /** @returns 0 gas if state overrides fail. */
  async estimateEvmGasWithStateOverrides(
    provider: ReturnType<typeof createPublicClient>,
    params: GetBridgeQuoteParams,
    txData: EvmBridgeTransactionRequest
  ) {
    try {
      // Override the sender's balance to cover the tx value plus gas so the
      // estimate prices the tx even when the wallet can't currently fund it.
      // Skip charges additive bridge fees inside the tx value, so a max-amount
      // input always exceeds the balance and the node would otherwise reject
      // the estimate with "insufficient funds". Affordability is checked
      // client-side against this estimate, not here.
      const balanceOverride = {
        address: params.fromAddress as Address,
        balance:
          (!isNil(txData.value) ? BigInt(txData.value) : BigInt(0)) +
          // 1 native token (18 decimals) of headroom for the gas cost itself
          BigInt("1000000000000000000"),
      };

      if (!txData.approvalTransactionRequest) {
        return await provider
          .estimateGas({
            account: params.fromAddress as Address,
            to: txData.to,
            data: txData.data,
            value: !isNil(txData.value) ? BigInt(txData.value) : undefined,
            stateOverride: [balanceOverride],
          })
          .then((gas) => BigInt(gas));
      }

      // Adding a stateDiff override allows us to estimate the gas without the user having first approved the ERC20 transfer
      // Otherwise, the estimate call would fail with an error indicating the user has not approved the transfer

      /* Allowance slot (differs from contract to contract but is usually 10) */
      const slot = 10;

      const erc20Balance = keccak256(
        encodePacked(
          ["uint256", "uint256"],
          [BigInt(params.fromAddress), BigInt(slot)]
        )
      );
      const index = keccak256(
        encodePacked(
          ["uint256", "uint256"],
          [BigInt(txData.to), BigInt(erc20Balance)]
        )
      );

      return await provider
        .estimateGas({
          account: params.fromAddress as Address,
          to: txData.to,
          data: txData.data,
          value: !isNil(txData.value) ? BigInt(txData.value) : undefined,
          stateOverride: [
            balanceOverride,
            {
              address: txData.approvalTransactionRequest.to as Address,
              stateDiff: [
                {
                  slot: index,
                  value: `0x${maxUint256.toString(16)}`,
                },
              ],
            },
          ],
        })
        .then((gas) => BigInt(gas));
    } catch (err) {
      // Log text, not the error object: viem errors carry the request URL
      // (message and nested cause), which for a keyed provider holds the key.
      console.error(
        "failed to estimate gas:",
        redactConfiguredEvmRpcUrls(
          err instanceof Error ? (err.stack ?? err.message) : String(err)
        )
      );
      return BigInt(0);
    }
  }

  async getProtoRegistry() {
    if (!this.protoRegistry) {
      const [{ ibcProtoRegistry, cosmwasmProtoRegistry }, { Registry }] =
        await Promise.all([
          import("@osmosis-labs/proto-codecs"),
          import("@cosmjs/proto-signing"),
        ]);
      this.protoRegistry = new Registry([
        ...ibcProtoRegistry,
        ...cosmwasmProtoRegistry,
      ]);
    }

    return this.protoRegistry;
  }

  async getExternalUrl({
    fromChain,
    toChain,
    fromAsset,
    toAsset,
  }: GetBridgeExternalUrlParams): Promise<BridgeExternalUrl | undefined> {
    if (this.ctx.env === "testnet") return undefined;

    const url = new URL("https://go.skip.build/");
    if (fromChain?.chainId) {
      url.searchParams.set("src_chain", String(fromChain.chainId));
    }
    if (fromAsset?.address) {
      url.searchParams.set("src_asset", fromAsset.address.toLowerCase());
    }
    if (toChain?.chainId) {
      url.searchParams.set("dest_chain", String(toChain.chainId));
    }
    if (toAsset?.address) {
      url.searchParams.set("dest_asset", toAsset.address.toLowerCase());
    }

    return { urlProviderName: "Skip:Go", url };
  }
}

/**
 * Removes every `smart_relay_fee_quote` field, at any depth, from a stored
 * route's operations before they are replayed against the msgs endpoint.
 *
 * Skip attaches the quote (with an `expiration` roughly 30 minutes out) to
 * operations its smart relay carries, and rejects any msgs request whose
 * submitted operations hold an expired quote — even though the relay fee
 * was already collected by the transaction that started the route.
 * Submitting the same operations without the quote is accepted and yields
 * identical msgs (verified against the live API), so rebuilt steps stay
 * signable no matter how long the intermediate funds took to arrive.
 */
function removeSmartRelayFeeQuotes<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(removeSmartRelayFeeQuotes) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => key !== "smart_relay_fee_quote")
        .map(([key, entry]) => [key, removeSmartRelayFeeQuotes(entry)])
    ) as T;
  }
  return value;
}

export * from "./client";
export * from "./transfer-status";
