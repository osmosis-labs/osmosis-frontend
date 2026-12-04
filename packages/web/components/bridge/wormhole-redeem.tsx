import { DEFAULT_VS_CURRENCY } from "@osmosis-labs/server";
import { Dec, PricePretty } from "@osmosis-labs/unit";
import {
  apiClient,
  EthereumChainInfo,
  type EvmRpcTransportOptions,
  getSolanaExplorerUrl,
  shorten,
} from "@osmosis-labs/utils";
import type {
  Keypair,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  FunctionComponent,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import {
  createPublicClient,
  encodeFunctionData,
  keccak256,
  parseAbi,
  type ReplacementReason,
} from "viem";
import { mainnet } from "viem/chains";

import { Spinner } from "~/components/loaders";
import {
  useDisconnectEvmWallet,
  useEvmWalletAccount,
  useSendEvmTransaction,
  useSwitchEvmChain,
} from "~/hooks/evm-wallet";
import { type MultiLanguageT, t, useTranslation } from "~/hooks/language";
import { getPhantomProvider } from "~/hooks/use-phantom-wallet";
import { useWalletSelect } from "~/hooks/use-wallet-select";
import { getClientEvmRpcTransport } from "~/utils/evm-rpc";
import { formatPretty } from "~/utils/formatter";

import {
  type AvailableSuiWallet,
  connectSuiWallet,
  executeSuiRedeem,
  getCoinTypeForSuiVAA,
  listAvailableSuiWallets,
  subscribeToAvailableSuiWallets,
  SUI_WALLET_REGISTRY,
  SuiRedeemError,
  type SuiWalletConnection,
  type SuiWalletId,
} from "./wormhole-sui";

const WORMHOLESCAN_API = "https://api.wormholescan.io/api/v1";
// The chain-governor `is_vaa_enqueued` lookup lives under the legacy
// guardian-compatible namespace (`/v1`), not the wormholescan namespace.
const WORMHOLESCAN_LEGACY_API = "https://api.wormholescan.io/v1";
const WORMHOLESCAN_UI = "https://wormholescan.io";
const SOLANA_RPC = "https://solana-rpc.publicnode.com";

// Hard-coded by the Wormhole protocol: the chain governor enforces a sliding
// 24-hour notional limit per chain. Used for the "up to 24 hours" copy in
// the delay badge.
const GOVERNOR_DELAY_HOURS = 24;
// Learn-more link surfaced in the delay badge. Points at the protocol
// blog post rather than the whitepaper because it's much shorter and
// reader-friendly.
const GOVERNOR_LEARN_MORE_URL =
  "https://wormhole.com/blog/understanding-the-flow-canceling-governor-in-wormhole";

// Wormhole gateway channel from Osmosis -> Wormchain (the IBC translator).
// MsgTransfer's source_channel on Osmosis is `channel-2186`; on Wormchain
// the corresponding `dst_channel` is `channel-3`.
const OSMOSIS_WORMHOLE_GATEWAY_CHANNEL = "channel-2186";

// LCD fallbacks for Osmosis tx lookup. Individual providers flake (503/404
// for txs older than their pruning window); we try them in order on
// non-200 responses.
const OSMOSIS_LCDS = [
  "https://rest.cosmos.directory/osmosis",
  "https://osmosis-rest.publicnode.com",
  "https://lcd.osmosis.zone",
];

// Wormchain RPC fallbacks. Same rationale as `OSMOSIS_LCDS`: a single
// provider going down would otherwise break recovery for every user.
//
// `wormchain-rpc.publicnode.com` was verified down on 2026-08-12 (404 on
// every path, including `/status`), leaving polkachu as the only working
// provider. It is kept deliberately in case it returns: `findWormchainRecvTx`
// skips non-200 responses, so a dead entry costs nothing.
const WORMCHAIN_RPCS = [
  "https://wormchain-rpc.polkachu.com",
  "https://wormchain-rpc.publicnode.com",
];

const FETCH_TIMEOUT_MS = 5000;

/**
 * `fetch` with a hard timeout. A hung LCD/RPC would otherwise block the
 * whole resolution path and leave the widget stuck in `looking_up`.
 */
async function fetchWithTimeout(
  url: string,
  {
    timeoutMs = FETCH_TIMEOUT_MS,
    ...init
  }: RequestInit & {
    timeoutMs?: number;
  } = {}
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

const TOKEN_BRIDGE_PROGRAM_ID = "wormDTUJ6AWPNvk59vGQbDvGJmqbDTdgWgAqcLBCgUb";
const CORE_BRIDGE_PROGRAM_ID = "worm2ZoG2kUd4vFXhvjh93UUH596ayRfgQ2MgjNMTth";

// Wormhole chain IDs we render explicitly. See
// https://docs.wormhole.com/wormhole/reference/constants
const CHAIN_ID = {
  solana: 1,
  ethereum: 2,
  sui: 21,
} as const;

// Wormhole Token Bridge on Ethereum. Anyone can submit a plain transfer
// (payload type 1) VAA here, and the contract always pays the recipient
// encoded in the VAA, so the connected wallet only pays the gas.
const ETHEREUM_TOKEN_BRIDGE = "0x3ee18B2214AFF97000D974cf647E7C347E8fa585";
const TOKEN_BRIDGE_ABI = parseAbi([
  "function completeTransfer(bytes encodedVm)",
  "function isTransferCompleted(bytes32 hash) view returns (bool)",
]);
const ETHERSCAN_TX_URL = "https://etherscan.io/tx/";

const CHAIN_LABEL: Record<number, string> = {
  1: "Solana",
  2: "Ethereum",
  4: "BSC",
  5: "Polygon",
  6: "Avalanche",
  10: "Fantom",
  14: "Celo",
  16: "Moonbeam",
  19: "Injective",
  20: "Osmosis",
  21: "Sui",
  22: "Aptos",
  23: "Arbitrum",
  24: "Optimism",
  30: "Base",
  32: "Sei",
  3104: "Wormchain",
};

function getChainLabel(chainId: number): string {
  return CHAIN_LABEL[chainId] ?? `chain ${chainId}`;
}

interface OperationData {
  id: string;
  emitterChain: number;
  emitterAddress: { hex: string; native: string };
  sequence: string;
  vaa: { raw: string; guardianSetIndex: number };
  content: {
    payload: {
      payloadType: number;
      amount: string;
      tokenAddress: string;
      tokenChain: number;
      toAddress: string;
      toChain: number;
      fee: string;
    };
    standarizedProperties: {
      appIds: string[];
      fromChain: number;
      fromAddress: string;
      toChain: number;
      toAddress: string;
      tokenChain: number;
      tokenAddress: string;
      amount: string;
      fee: string;
    };
  };
  sourceChain: {
    chainId: number;
    timestamp: string;
    transaction: { txHash: string; secondTxHash?: string };
    from: string;
    status: string;
    attribute?: {
      type: string;
      value?: {
        originAddress?: string;
        originChainId?: number;
        originTxHash?: string;
      };
    };
  };
  targetChain?: {
    chainId: number;
    timestamp: string;
    transaction: { txHash: string };
    status: string;
  };
  data: {
    symbol: string;
    tokenAmount: string;
    usdAmount: string;
  };
}

type RedeemStatus =
  | "idle"
  | "looking_up"
  | "already_redeemed"
  | "checking_solana"
  | "checking_guardians"
  | "guardian_set_expired"
  | "ready"
  | "governor_delayed"
  | "signing"
  | "submitting"
  | "success"
  | "error";

/**
 * Outcome of inspecting the Wormhole chain governor for a given operation.
 *
 * `enqueued` means a `is_vaa_enqueued` response confirmed this specific
 * VAA is being held; `releaseTime` is populated when we could also find
 * the row in the chain's enqueued list.
 *
 * `likely-enqueued` is the heuristic fallback used during the propagation
 * window where the operation is observable but the guardians have not yet
 * marked the VAA as enqueued. We compare its USD value to the best
 * available guardian headroom; if it doesn't fit, it almost certainly
 * will be queued shortly.
 */
export interface GovernorDelay {
  kind: "enqueued" | "likely-enqueued";
  /** Unix seconds when the governor will release the VAA. Only present
   *  for the `enqueued` kind, and only when the row was findable in the
   *  per-chain enqueued list. */
  releaseTime?: number;
  /** USD notional value of the in-flight transfer. */
  usdAmount: number;
  /** Best per-guardian headroom remaining on the source chain, in USD.
   *  Only present for the `likely-enqueued` kind. */
  availableNotional?: number;
}

interface IsVaaEnqueuedResponse {
  isEnqueued?: boolean;
}

interface EnqueuedVaasResponse {
  data?: {
    sequence: string | number;
    emitterAddress?: string;
    chainId?: number;
    releaseTime?: number;
    txHash?: string;
  }[];
}

interface MaxAvailableResponse {
  data?: {
    availableNotional?: number;
  };
}

const PHANTOM_DOWNLOAD_URL = "https://phantom.app/";

/** Re-checks for the injected provider once the page loads and once after a second. */
const subscribeToPhantomInjection = (onChange: () => void) => {
  window.addEventListener("load", onChange);
  const timer = setTimeout(onChange, 1000);
  return () => {
    window.removeEventListener("load", onChange);
    clearTimeout(timer);
  };
};
const getPhantomSnapshot = () => getPhantomProvider() ?? null;
const getPhantomServerSnapshot = () => null;

type RedeemError =
  | { type: "phantom_not_installed" }
  | { type: "sui_wallet_not_installed" }
  | { type: "generic"; message: string }
  | null;

// 64-char hex (e.g. an Osmosis/Wormchain tx hash). Solana sigs are base58
// and therefore won't match this pattern, so we can safely use it to
// decide whether to attempt the Osmosis LCD fallback.
const COSMOS_TX_HASH_RE = /^[0-9a-fA-F]{64}$/;

interface OsmosisSendPacket {
  sequence: string;
  srcChannel: string;
  dstChannel: string;
  destinationChain?: number;
  recipientBase64?: string;
}

interface CosmosTxEvent {
  type: string;
  attributes: { key: string; value: string }[];
}

interface CosmosTxResponse {
  tx_response?: {
    events?: CosmosTxEvent[];
  };
}

interface WormchainTxSearchResponse {
  result?: {
    txs?: { hash: string }[];
    total_count?: string;
  };
}

interface PacketCommitmentResponse {
  commitment?: string;
}

interface CosmosTxSearchResponse {
  tx_responses?: { txhash: string; timestamp?: string }[];
}

/**
 * What Osmosis says became of a send_packet we couldn't find on Wormchain.
 *
 * Osmosis is authoritative here: it clears the packet commitment on either an
 * acknowledgement or a timeout, so the commitment plus the presence of a
 * timeout tx tell us which case we're in. `unknown` means the probe itself
 * failed and the caller should fall back to the neutral "still pending" copy.
 */
type OsmosisPacketFate =
  | { status: "in_flight" }
  | { status: "timed_out"; txHash: string; timestamp?: string }
  | { status: "acknowledged" }
  | { status: "unknown" };

const getAttr = (event: CosmosTxEvent, key: string): string | undefined =>
  event.attributes.find((a) => a.key === key)?.value;

/**
 * Parse the gateway memo embedded in an Osmosis -> Wormchain MsgTransfer.
 * Returns the destination Wormhole chain id and base64 recipient when present.
 */
function parseGatewayMemo(
  memo: string | undefined
): Pick<OsmosisSendPacket, "destinationChain" | "recipientBase64"> {
  if (!memo) return {};
  try {
    const parsed = JSON.parse(memo);
    const payload =
      parsed?.gateway_ibc_token_bridge_payload?.gateway_transfer ?? {};
    return {
      destinationChain:
        typeof payload.chain === "number" ? payload.chain : undefined,
      recipientBase64:
        typeof payload.recipient === "string" ? payload.recipient : undefined,
    };
  } catch {
    return {};
  }
}

/**
 * Every configured LCD reported the tx as missing.
 *
 * Identified by class rather than by matching the message text, because the
 * message is translated and a substring check would silently stop matching in
 * every non-English locale.
 */
export class OsmosisTxNotFoundError extends Error {}

/**
 * Look up an Osmosis transaction and extract the Wormhole gateway IBC packet
 * (sequence + channels + memo). Returns null if no Wormhole gateway transfer
 * was found in the tx. Tries multiple LCD providers because individual
 * endpoints frequently 404/503 on older blocks.
 */
export async function lookupOsmosisIbcPacket(
  osmosisTxHash: string,
  lcds: readonly string[] = OSMOSIS_LCDS
): Promise<OsmosisSendPacket | null> {
  let seenNotFound = false;
  let lastError: unknown = null;
  for (const lcd of lcds) {
    try {
      const res = await fetchWithTimeout(
        `${lcd}/cosmos/tx/v1beta1/txs/${encodeURIComponent(osmosisTxHash)}`
      );
      if (res.status === 404) {
        // Could be a wrong/unknown hash, or this provider has simply pruned
        // older blocks. Try the next LCD before deciding it's truly missing.
        seenNotFound = true;
        continue;
      }
      if (!res.ok) {
        lastError = new Error(`${lcd} returned ${res.status}`);
        continue;
      }
      const json = (await res.json()) as CosmosTxResponse;
      const events = json.tx_response?.events ?? [];

      // Only accept a send_packet that actually uses the Wormhole gateway
      // channel. Any other IBC transfer in this tx is unrelated and would
      // resolve to a different (irrelevant) Wormchain packet.
      const sendPackets = events.filter((e) => e.type === "send_packet");
      const gatewayPacket = sendPackets.find(
        (e) =>
          getAttr(e, "packet_src_channel") === OSMOSIS_WORMHOLE_GATEWAY_CHANNEL
      );
      if (!gatewayPacket) return null;

      const sequence = getAttr(gatewayPacket, "packet_sequence");
      const srcChannel = getAttr(gatewayPacket, "packet_src_channel");
      const dstChannel = getAttr(gatewayPacket, "packet_dst_channel");
      if (!sequence || !srcChannel || !dstChannel) return null;

      // The user-supplied memo is also surfaced as an attribute on the
      // `ibc_transfer` event; fall back to parsing `packet_data` if that
      // event is missing in this LCD's response format.
      const ibcTransfer = events.find((e) => e.type === "ibc_transfer");
      let memo = ibcTransfer ? getAttr(ibcTransfer, "memo") : undefined;
      if (!memo) {
        const packetData = getAttr(gatewayPacket, "packet_data");
        if (packetData) {
          try {
            memo = JSON.parse(packetData)?.memo;
          } catch {
            // ignore
          }
        }
      }

      return {
        sequence,
        srcChannel,
        dstChannel,
        ...parseGatewayMemo(memo),
      };
    } catch (err) {
      lastError = err;
    }
  }
  // If every LCD we tried returned 404 and nothing else failed, the tx
  // genuinely does not exist (or none of the configured providers retain
  // it). Surface a tx-not-found error rather than a generic provider
  // outage so the user can correct the hash.
  if (!lastError && seenNotFound) {
    throw new OsmosisTxNotFoundError(
      t("transfer.wormholeRedeem.osmosisTxNotFound")
    );
  }
  if (lastError) {
    throw new Error(
      t("transfer.wormholeRedeem.osmosisLcdUnavailable", {
        error:
          lastError instanceof Error ? lastError.message : String(lastError),
      })
    );
  }
  return null;
}

/**
 * Find the Wormchain `recv_packet` tx that corresponds to an Osmosis
 * send_packet. Wormholescan indexes Wormhole VAAs under this tx hash
 * (the Osmosis hash is never indexed for gateway transfers).
 *
 * Iterates the configured Wormchain RPCs and returns on the first
 * provider that responds successfully, so a single endpoint outage
 * doesn't break recovery. Throws only if every provider fails.
 */
export async function findWormchainRecvTx({
  sequence,
  srcChannel,
  wormchainRpcs = WORMCHAIN_RPCS,
}: {
  sequence: string;
  srcChannel: string;
  wormchainRpcs?: readonly string[];
}): Promise<string | null> {
  // Tendermint RPC requires the query value to be a quoted string.
  const query = `"recv_packet.packet_sequence='${sequence}' AND recv_packet.packet_src_channel='${srcChannel}'"`;
  let lastError: unknown = null;
  // A provider answering with zero results may simply have pruned the block
  // or be lagging behind. Treat an empty answer as non-authoritative and keep
  // asking, so one stale node can't manufacture a "not relayed yet" verdict.
  let sawEmptyResult = false;
  for (const rpc of wormchainRpcs) {
    try {
      const url = `${rpc}/tx_search?query=${encodeURIComponent(query)}`;
      const res = await fetchWithTimeout(url);
      if (!res.ok) {
        lastError = new Error(`${rpc} returned ${res.status}`);
        continue;
      }
      const json = (await res.json()) as WormchainTxSearchResponse;
      const hash = json.result?.txs?.[0]?.hash;
      if (hash) return hash;
      sawEmptyResult = true;
    } catch (err) {
      lastError = err;
    }
  }
  // At least one provider gave us a clean "no such packet" and none found it.
  if (sawEmptyResult) return null;
  throw new Error(
    t("transfer.wormholeRedeem.wormchainRpcUnavailable", {
      error: lastError instanceof Error ? lastError.message : String(lastError),
    })
  );
}

/**
 * Ask Osmosis what happened to a send_packet that has no Wormchain receive.
 *
 * Purely diagnostic: it only ever refines the error message we show, so every
 * failure path degrades to `unknown` rather than throwing and turning a
 * recoverable transfer into a hard error.
 */
export async function checkOsmosisPacketFate({
  sequence,
  srcChannel,
  lcds = OSMOSIS_LCDS,
}: {
  sequence: string;
  srcChannel: string;
  lcds?: readonly string[];
}): Promise<OsmosisPacketFate> {
  let sawEmptyTimeoutSearch = false;
  for (const lcd of lcds) {
    try {
      const commitmentRes = await fetchWithTimeout(
        `${lcd}/ibc/core/channel/v1/channels/${encodeURIComponent(
          srcChannel
        )}/ports/transfer/packet_commitments/${encodeURIComponent(sequence)}`
      );
      if (commitmentRes.ok) {
        const json = (await commitmentRes.json()) as PacketCommitmentResponse;
        // A live commitment means the packet really is still pending.
        if (json.commitment) return { status: "in_flight" };
      } else if (commitmentRes.status !== 404) {
        // Provider trouble rather than an answer — ask the next one.
        continue;
      }

      // The commitment is gone, so the packet was either acknowledged or
      // timed out. Only the presence of a timeout tx separates the two.
      const query = `timeout_packet.packet_sequence='${sequence}' AND timeout_packet.packet_src_channel='${srcChannel}'`;
      const txRes = await fetchWithTimeout(
        `${lcd}/cosmos/tx/v1beta1/txs?query=${encodeURIComponent(query)}`
      );
      if (!txRes.ok) continue;
      const txJson = (await txRes.json()) as CosmosTxSearchResponse;
      const timeoutTx = txJson.tx_responses?.[0];
      if (timeoutTx) {
        return {
          status: "timed_out",
          txHash: timeoutTx.txhash,
          timestamp: timeoutTx.timestamp,
        };
      }
      // A provider that pruned the block or does not index transactions
      // answers empty for a packet that did time out. Claiming acknowledgement
      // on that would send a refunded user to Wormholescan for nothing.
      sawEmptyTimeoutSearch = true;
    } catch {
      // Try the next provider.
    }
  }
  if (sawEmptyTimeoutSearch) return { status: "acknowledged" };
  return { status: "unknown" };
}

interface ResolvedOperation {
  operation: OperationData;
  /** The Wormchain (or other emitter chain) tx hash that Wormholescan
   *  indexed the VAA under. Useful for deep links. */
  resolvedTxHash: string;
  /** True when we had to derive the wormchain hash from an Osmosis tx. */
  derivedFromOsmosis: boolean;
}

async function fetchOperation(txHash: string): Promise<OperationData | null> {
  const json = await apiClient<{ operations?: OperationData[] }>(
    `${WORMHOLESCAN_API}/operations?txHash=${encodeURIComponent(txHash)}`
  );
  return json.operations?.[0] ?? null;
}

/**
 * Resolve a user-supplied tx hash to a Wormhole operation. The hash may be
 * either the actual Wormhole emitter tx (e.g. a Wormchain hash) — in which
 * case Wormholescan indexes it directly — or an Osmosis tx hash, in which
 * case we follow the IBC packet to the Wormchain receive tx first.
 */
export async function resolveOperation(
  userHash: string
): Promise<ResolvedOperation> {
  const direct = await fetchOperation(userHash);
  if (direct) {
    return {
      operation: direct,
      resolvedTxHash: userHash,
      derivedFromOsmosis: false,
    };
  }

  if (!COSMOS_TX_HASH_RE.test(userHash)) {
    throw new Error(t("transfer.wormholeRedeem.notAWormholeTx"));
  }

  // The hash format alone can't tell us whether this is an Osmosis tx or
  // an as-yet-unindexed Wormchain receive — they're both 64-char hex.
  // Catch the "not found on Osmosis" path and surface both possibilities
  // so the user can wait-and-retry rather than thinking they typed the
  // wrong hash.
  let packet: OsmosisSendPacket | null;
  try {
    packet = await lookupOsmosisIbcPacket(userHash);
  } catch (err) {
    if (err instanceof OsmosisTxNotFoundError) {
      throw new Error(
        t("transfer.wormholeRedeem.notFoundOnWormholescanOrOsmosis")
      );
    }
    throw err;
  }
  if (!packet) {
    throw new Error(t("transfer.wormholeRedeem.noGatewayTransferInTx"));
  }

  const wormchainHash = await findWormchainRecvTx({
    sequence: packet.sequence,
    srcChannel: packet.srcChannel,
  });
  if (!wormchainHash) {
    // "No receive on Wormchain" has three very different causes, and telling
    // a user to wait for a packet that timed out days ago is a dead end.
    const fate = await checkOsmosisPacketFate({
      sequence: packet.sequence,
      srcChannel: packet.srcChannel,
    });

    if (fate.status === "timed_out") {
      // Two whole sentences rather than splicing the date into one, so
      // translators get a complete sentence in both cases. An LCD timestamp we
      // cannot parse falls back to the undated sentence, never "Invalid Date".
      const refundedAt = fate.timestamp ? new Date(fate.timestamp) : null;
      throw new Error(
        refundedAt && !Number.isNaN(refundedAt.getTime())
          ? t("transfer.wormholeRedeem.packetTimedOutRefunded", {
              date: refundedAt.toLocaleDateString(undefined, {
                year: "numeric",
                month: "long",
                day: "numeric",
              }),
              txHash: fate.txHash,
            })
          : t("transfer.wormholeRedeem.packetTimedOutRefundedNoDate", {
              txHash: fate.txHash,
            })
      );
    }

    if (fate.status === "acknowledged") {
      throw new Error(t("transfer.wormholeRedeem.packetReceivedButTxNotFound"));
    }

    throw new Error(t("transfer.wormholeRedeem.wormchainReceiveNotRelayedYet"));
  }

  const op = await fetchOperation(wormchainHash);
  if (!op) {
    throw new Error(
      t("transfer.wormholeRedeem.vaaNotIndexedYet", { txHash: wormchainHash })
    );
  }

  return {
    operation: op,
    resolvedTxHash: wormchainHash,
    derivedFromOsmosis: true,
  };
}

/**
 * Inspect Wormhole's chain governor to determine whether an operation that
 * has no VAA yet is being delayed by the daily-limit rate limiter.
 *
 * Returns `null` when the operation already has a signed VAA, when the
 * governor isn't holding it and the value fits within available headroom,
 * or when any of the governor endpoints are unreachable / malformed —
 * the caller falls through to the existing "VAA not yet available" path
 * in that case so a governor outage can never block a redeem.
 *
 * Lookup order mirrors what Wormholescan's UI does:
 *  1. `/v1/governor/is_vaa_enqueued/{chain}/{emitter}/{seq}` — definitive
 *     answer once the guardians have observed the VAA.
 *  2. `/api/v1/governor/enqueued_vaas/{chain}` — populate `releaseTime`
 *     so we can show a countdown.
 *  3. Heuristic: during the propagation window between source-tx
 *     confirmation and the guardians enqueueing the VAA, the operation
 *     can already be observed via the operations endpoint while
 *     `is_vaa_enqueued` is still `false`. In that window, comparing the
 *     transfer's USD value against the best guardian's headroom from
 *     `/api/v1/governor/notional/max_available/{chain}` lets us preempt
 *     the badge with a "likely-enqueued" softer copy.
 */
export async function fetchGovernorDelay(
  operation: OperationData
): Promise<GovernorDelay | null> {
  if (operation.vaa?.raw) {
    return null;
  }

  const chain = operation.emitterChain;
  const emitter = operation.emitterAddress.hex;
  // Normalize once (strip any `0x`/`0X` prefix + lowercase). The enqueued-list
  // rows are normalized the same way, so a `0x`-prefixed or mixed-case
  // emitter still matches and `releaseTime` populates. We also use this
  // form for the `is_vaa_enqueued` request path to keep both sides
  // consistent.
  const emitterNormalized = emitter.replace(/^0x/i, "").toLowerCase();
  const sequence = operation.sequence;
  const usdAmount = Number(operation.data?.usdAmount);
  if (!Number.isFinite(usdAmount)) {
    return null;
  }

  let isEnqueued = false;
  try {
    const res = await fetchWithTimeout(
      `${WORMHOLESCAN_LEGACY_API}/governor/is_vaa_enqueued/${chain}/${encodeURIComponent(
        emitterNormalized
      )}/${encodeURIComponent(sequence)}`
    );
    if (res.ok) {
      const json = (await res.json()) as IsVaaEnqueuedResponse;
      isEnqueued = json.isEnqueued === true;
    }
  } catch {
    // Governor endpoints are best-effort; fall through.
  }

  if (isEnqueued) {
    let releaseTime: number | undefined;
    try {
      const res = await fetchWithTimeout(
        `${WORMHOLESCAN_API}/governor/enqueued_vaas/${chain}?pageSize=1000`
      );
      if (res.ok) {
        const json = (await res.json()) as EnqueuedVaasResponse;
        const row = json.data?.find(
          (v) =>
            String(v.sequence) === String(sequence) &&
            (!v.emitterAddress ||
              v.emitterAddress.replace(/^0x/i, "").toLowerCase() ===
                emitterNormalized)
        );
        if (row?.releaseTime && Number.isFinite(row.releaseTime)) {
          releaseTime = row.releaseTime;
        }
      }
    } catch {
      // Missing `releaseTime` just means we render the generic "up to 24h"
      // copy instead of a countdown; not a reason to suppress the badge.
    }
    return { kind: "enqueued", releaseTime, usdAmount };
  }

  // Heuristic fallback: pre-enqueue window.
  try {
    const res = await fetchWithTimeout(
      `${WORMHOLESCAN_API}/governor/notional/max_available/${chain}`
    );
    if (!res.ok) return null;
    const json = (await res.json()) as MaxAvailableResponse;
    const available = Number(json.data?.availableNotional);
    if (!Number.isFinite(available)) return null;
    if (usdAmount > available) {
      return {
        kind: "likely-enqueued",
        availableNotional: available,
        usdAmount,
      };
    }
  } catch {
    return null;
  }

  return null;
}

// Governance rotates the guardian set; every chain's core contract keeps
// accepting the outgoing set for 24h, then rejects its signatures for good, so
// a VAA signed only by an expired set can't be redeemed until the guardians
// re-observe the source tx. Ethereum's core contract is the reference copy of
// the expiry. Other chains apply the same upgrade separately, so allow a margin
// before treating a set as expired everywhere.
const ETHEREUM_CORE_BRIDGE = "0x98f3c9e6E3fAce36bAAd05FE09d375Ef1464288B";
const GUARDIAN_SET_ABI = parseAbi([
  "function getGuardianSet(uint32 index) view returns ((address[] keys, uint32 expirationTime))",
]);
const GUARDIAN_EXPIRY_MARGIN_SECONDS = 24 * 60 * 60;

interface CurrentGuardianSetResponse {
  guardianSet?: { index?: number };
}

function createEthereumClient(opts?: EvmRpcTransportOptions) {
  const ethereum = EthereumChainInfo.find(({ id }) => id === mainnet.id);
  if (!ethereum) throw new Error("Ethereum chain info is missing");
  return createPublicClient({
    chain: ethereum,
    transport: getClientEvmRpcTransport(ethereum, opts),
  });
}

// VAA header: version (1), guardian set index (4), signature count (1),
// then 66 bytes per signature before the body.
function getVaaBody(vaaBase64: string): Uint8Array {
  const vaaBytes = Buffer.from(vaaBase64, "base64");
  return new Uint8Array(vaaBytes.subarray(6 + 66 * vaaBytes[5]));
}

/**
 * Extract a concise message from viem or wagmi errors (both attach
 * `shortMessage` without the request-args, docs, and version footer).
 */
function getEvmErrorMessage(err: unknown, fallback: string): string {
  if (
    err instanceof Error &&
    "shortMessage" in err &&
    typeof err.shortMessage === "string" &&
    err.shortMessage
  ) {
    return err.shortMessage;
  }
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * Whether Ethereum's Token Bridge already completed this transfer. It keys
 * completed transfers by the VAA digest, keccak256(keccak256(body)).
 * Wormholescan often has no `targetChain` for Ethereum redeems, so this is
 * the reliable signal. Fails open: a redeem of a completed transfer only
 * fails the wallet's gas estimate.
 */
export async function checkIfRedeemedOnEthereum(
  op: OperationData
): Promise<boolean> {
  try {
    const client = createEthereumClient({
      timeout: FETCH_TIMEOUT_MS,
      retryCount: 0,
    });
    return await client.readContract({
      address: ETHEREUM_TOKEN_BRIDGE,
      abi: TOKEN_BRIDGE_ABI,
      functionName: "isTransferCompleted",
      args: [keccak256(keccak256(getVaaBody(op.vaa.raw), "bytes"))],
    });
  } catch {
    return false;
  }
}

export type GuardianSetCheck = "valid" | "expired" | "unknown";

/**
 * Whether the guardian set that signed this VAA can still be verified.
 * `expired` is only returned on a definite answer; anything we can't confirm
 * is `unknown`, and the caller lets the user attempt the redeem anyway.
 */
export async function checkGuardianSet(
  operation: OperationData
): Promise<GuardianSetCheck> {
  const vaaSetIndex = operation.vaa.guardianSetIndex;
  try {
    const res = await fetchWithTimeout(
      `${WORMHOLESCAN_LEGACY_API}/guardianset/current`
    );
    if (!res.ok) return "unknown";
    const json = (await res.json()) as CurrentGuardianSetResponse;
    const currentIndex = json.guardianSet?.index;
    if (typeof currentIndex !== "number" || typeof vaaSetIndex !== "number") {
      return "unknown";
    }
    if (vaaSetIndex >= currentIndex) return "valid";

    const client = createEthereumClient({
      timeout: FETCH_TIMEOUT_MS,
      retryCount: 0,
    });
    const { expirationTime } = await client.readContract({
      address: ETHEREUM_CORE_BRIDGE,
      abi: GUARDIAN_SET_ABI,
      functionName: "getGuardianSet",
      args: [vaaSetIndex],
    });
    const now = Math.floor(Date.now() / 1000);
    if (expirationTime === 0 || expirationTime > now) return "valid";
    return now - expirationTime > GUARDIAN_EXPIRY_MARGIN_SECONDS
      ? "expired"
      : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Format a Unix release timestamp as a short countdown for the delay badge.
 * Returns `"Releases shortly"` when ≤ 60 seconds remain so the copy doesn't
 * jitter against the 1-minute ticker. Takes `t` so the returned copy is
 * localized.
 */
export function formatGovernorReleaseCountdown(
  t: MultiLanguageT,
  releaseTime: number | undefined,
  now: number = Date.now()
): string {
  if (!releaseTime) {
    return t("transfer.wormholeRedeem.releaseCountdownUpToHours", {
      hours: String(GOVERNOR_DELAY_HOURS),
    });
  }
  const remainingSeconds = Math.max(0, releaseTime - Math.floor(now / 1000));
  if (remainingSeconds <= 60) {
    return t("transfer.wormholeRedeem.releaseShortly");
  }
  const hours = Math.floor(remainingSeconds / 3600);
  const minutes = Math.floor((remainingSeconds % 3600) / 60);
  if (hours <= 0) {
    return t("transfer.wormholeRedeem.releaseInMinutes", {
      minutes: String(minutes),
    });
  }
  return t("transfer.wormholeRedeem.releaseInHoursMinutes", {
    hours: String(hours),
    minutes: String(minutes),
  });
}

function getDestinationExplorerUrl(
  toChain: number,
  hash: string
): string | null {
  switch (toChain) {
    case CHAIN_ID.solana:
      return getSolanaExplorerUrl({ hash });
    case CHAIN_ID.ethereum:
      return `${ETHERSCAN_TX_URL}${encodeURIComponent(hash)}`;
    case CHAIN_ID.sui:
      return `https://suiscan.xyz/mainnet/tx/${encodeURIComponent(hash)}`;
    default:
      return null;
  }
}

/**
 * Generic fallback panel for destinations we don't natively support
 * here (EVM chains, etc.) and for Sui transfers carrying token types
 * the native redeem path doesn't know about. Surfaces the resolved
 * VAA and deep-links to Wormholescan's multi-chain redeem UI.
 */
const NonSolanaRedeemPanel: FunctionComponent<{
  operation: OperationData;
  wormholescanHash: string;
  onCopy: (value: string, hint: string) => void;
  copyHint: string | null;
}> = ({ operation, wormholescanHash, onCopy, copyHint }) => {
  const { t } = useTranslation();
  const toChainId = operation.content.payload.toChain;
  const chainLabel = getChainLabel(toChainId);
  const vaa = operation.vaa.raw;
  const recipient = operation.content.standarizedProperties.toAddress;
  const wormholescanUrl = `${WORMHOLESCAN_UI}/#/tx/${encodeURIComponent(
    wormholescanHash
  )}?network=Mainnet`;

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-ammelia-600 bg-ammelia-600/10 p-3 text-sm text-ammelia-200">
        {t("transfer.wormholeRedeem.nonSolanaVaaReady", { chain: chainLabel })}
      </div>

      <div className="rounded-lg bg-osmoverse-900 p-3 text-sm">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-osmoverse-400">
            {t("transfer.wormholeRedeem.recipientChain", { chain: chainLabel })}
          </span>
          <button
            onClick={() => onCopy(recipient, "recipient")}
            className="text-xs text-wosmongton-300 underline"
          >
            {copyHint === "recipient"
              ? t("transfer.wormholeRedeem.copied")
              : t("transfer.wormholeRedeem.copy")}
          </button>
        </div>
        <div className="break-all font-mono text-xs text-white-full">
          {recipient}
        </div>
      </div>

      <div className="rounded-lg bg-osmoverse-900 p-3 text-sm">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-osmoverse-400">
            {t("transfer.wormholeRedeem.vaaBase64")}
          </span>
          <button
            onClick={() => onCopy(vaa, "vaa")}
            className="text-xs text-wosmongton-300 underline"
          >
            {copyHint === "vaa"
              ? t("transfer.wormholeRedeem.copied")
              : t("transfer.wormholeRedeem.copy")}
          </button>
        </div>
        <div className="max-h-24 overflow-y-auto break-all font-mono text-[10px] text-osmoverse-300">
          {vaa}
        </div>
      </div>

      <a
        href={wormholescanUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="block w-full rounded-lg bg-wosmongton-700 px-4 py-3 text-center text-sm font-medium text-white-full transition-colors hover:bg-wosmongton-600"
      >
        {t("transfer.wormholeRedeem.openOnWormholescanToRedeem")}
      </a>
    </div>
  );
};

/**
 * Native Sui redemption panel. Speaks the Sui Wallet Standard directly
 * via `@mysten/wallet-standard`, with no React adapter / dApp-kit
 * dependency. Detects allowlisted Sui wallets (Slush + Phantom) and
 * lets the user pick which one to connect. If the token type isn't in
 * the known mapping we fall through to `NonSolanaRedeemPanel`.
 */
const SuiRedeemPanel: FunctionComponent<{
  operation: OperationData;
  wormholescanHash: string;
  onCopy: (value: string, hint: string) => void;
  copyHint: string | null;
  availableSuiWallets: AvailableSuiWallet[];
  connection: SuiWalletConnection | null;
  onConnect: (walletId: SuiWalletId) => Promise<void>;
  onRedeem: () => Promise<void>;
  isLoading: boolean;
  status: RedeemStatus;
}> = ({
  operation,
  wormholescanHash,
  onCopy,
  copyHint,
  availableSuiWallets,
  connection,
  onConnect,
  onRedeem,
  isLoading,
  status,
}) => {
  const { t } = useTranslation();
  const recipient = operation.content.standarizedProperties.toAddress;
  const tokenChain = operation.content.payload.tokenChain;
  const tokenAddress = operation.content.payload.tokenAddress;

  // If we don't recognize the token type we fall back to the generic
  // Wormholescan-link panel: the on-chain CoinType lookup requires
  // a chain-specific dynamic-field walk we deliberately don't ship.
  try {
    getCoinTypeForSuiVAA(tokenChain, tokenAddress);
  } catch (err) {
    if (err instanceof SuiRedeemError && err.code === "unsupported_token") {
      return (
        <NonSolanaRedeemPanel
          operation={operation}
          wormholescanHash={wormholescanHash}
          onCopy={onCopy}
          copyHint={copyHint}
        />
      );
    }
    throw err;
  }

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-ammelia-600 bg-ammelia-600/10 p-3 text-sm text-ammelia-200">
        {t("transfer.wormholeRedeem.suiVaaReadyConnect")}
      </div>

      <div className="rounded-lg bg-osmoverse-900 p-3 text-sm">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-osmoverse-400">
            {t("transfer.wormholeRedeem.recipientSui")}
          </span>
          <button
            onClick={() => onCopy(recipient, "recipient")}
            className="text-xs text-wosmongton-300 underline"
          >
            {copyHint === "recipient"
              ? t("transfer.wormholeRedeem.copied")
              : t("transfer.wormholeRedeem.copy")}
          </button>
        </div>
        <div className="break-all font-mono text-xs text-white-full">
          {recipient}
        </div>
      </div>

      {!connection ? (
        availableSuiWallets.length === 0 ? (
          <div className="rounded-lg border border-osmoverse-600 bg-osmoverse-900 p-3 text-sm text-osmoverse-200">
            <div className="mb-2">
              {t("transfer.wormholeRedeem.noSuiWalletInstallNatively")}
            </div>
            <div className="flex flex-col gap-1">
              {SUI_WALLET_REGISTRY.map((descriptor) => (
                <a
                  key={descriptor.id}
                  href={descriptor.downloadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-wosmongton-300 underline"
                >
                  {t("transfer.wormholeRedeem.installNamed", {
                    wallet: descriptor.displayName,
                  })}
                </a>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            {availableSuiWallets.map((w) => (
              <button
                key={w.id}
                onClick={() => onConnect(w.id)}
                disabled={isLoading}
                className="w-full rounded-lg bg-wosmongton-700 px-4 py-3 text-sm font-medium text-white-full transition-colors hover:bg-wosmongton-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t("transfer.wormholeRedeem.connectNamed", {
                  wallet: w.displayName,
                })}
              </button>
            ))}
          </div>
        )
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-lg bg-osmoverse-900 p-3 text-sm">
            <span className="text-osmoverse-400">
              {t("transfer.wormholeRedeem.connectedNamedAccount", {
                wallet: connection.displayName,
              })}
            </span>
            <span className="font-mono text-xs text-white-full">
              {shorten(connection.address)}
            </span>
          </div>
          <button
            onClick={onRedeem}
            disabled={isLoading}
            className="w-full rounded-lg bg-wosmongton-700 px-4 py-3 text-sm font-medium text-white-full transition-colors hover:bg-wosmongton-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {status === "signing"
              ? t("transfer.wormholeRedeem.confirmInNamed", {
                  wallet: connection.displayName,
                })
              : status === "submitting"
                ? t("transfer.wormholeRedeem.submittingOnSui")
                : t("transfer.wormholeRedeem.redeemOnSui")}
          </button>
        </div>
      )}
    </div>
  );
};

/**
 * Native Ethereum redemption panel. Wormholescan sends Ethereum redeems to
 * Portal, which can't look up transfers that started on Osmosis, so the
 * redeem runs here: any connected EVM wallet submits the VAA to the Token
 * Bridge and pays the gas.
 */
const EthereumRedeemPanel: FunctionComponent<{
  operation: OperationData;
  onCopy: (value: string, hint: string) => void;
  copyHint: string | null;
  walletAddress: string | undefined;
  walletName: string | undefined;
  onConnect: () => void;
  onDisconnect: () => void;
  onRedeem: () => Promise<void>;
  isLoading: boolean;
  status: RedeemStatus;
}> = ({
  operation,
  onCopy,
  copyHint,
  walletAddress,
  walletName,
  onConnect,
  onDisconnect,
  onRedeem,
  isLoading,
  status,
}) => {
  const { t } = useTranslation();
  const recipient = operation.content.standarizedProperties.toAddress;

  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-ammelia-600 bg-ammelia-600/10 p-3 text-sm text-ammelia-200">
        {t("transfer.wormholeRedeem.ethereumVaaReadyConnect")}
      </div>

      <div className="rounded-lg bg-osmoverse-900 p-3 text-sm">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-osmoverse-400">
            {t("transfer.wormholeRedeem.recipientChain", {
              chain: getChainLabel(CHAIN_ID.ethereum),
            })}
          </span>
          <button
            onClick={() => onCopy(recipient, "recipient")}
            className="text-xs text-wosmongton-300 underline"
          >
            {copyHint === "recipient"
              ? t("transfer.wormholeRedeem.copied")
              : t("transfer.wormholeRedeem.copy")}
          </button>
        </div>
        <div className="break-all font-mono text-xs text-white-full">
          {recipient}
        </div>
      </div>

      {!walletAddress ? (
        <button
          onClick={onConnect}
          className="w-full rounded-lg bg-wosmongton-700 px-4 py-3 text-sm font-medium text-white-full transition-colors hover:bg-wosmongton-600"
        >
          {t("transfer.wormholeRedeem.connectEthereumWallet")}
        </button>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between rounded-lg bg-osmoverse-900 p-3 text-sm">
            <span className="text-osmoverse-400">
              {walletName
                ? t("transfer.wormholeRedeem.connectedNamedAccount", {
                    wallet: walletName,
                  })
                : t("transfer.wormholeRedeem.connectedWallet")}
            </span>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-white-full">
                {shorten(walletAddress)}
              </span>
              <button
                type="button"
                onClick={onDisconnect}
                disabled={isLoading}
                className="text-xs text-wosmongton-300 underline disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t("walletSelect.disconnect")}
              </button>
            </div>
          </div>
          {walletAddress.toLowerCase() !== recipient.toLowerCase() && (
            <div className="rounded-lg border border-osmoverse-600 bg-osmoverse-900 p-3 text-sm text-osmoverse-200">
              {t("transfer.wormholeRedeem.ethereumWalletNotRecipient")}
            </div>
          )}
          <button
            onClick={onRedeem}
            disabled={isLoading}
            className="w-full rounded-lg bg-wosmongton-700 px-4 py-3 text-sm font-medium text-white-full transition-colors hover:bg-wosmongton-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {status === "signing"
              ? walletName
                ? t("transfer.wormholeRedeem.confirmInNamed", {
                    wallet: walletName,
                  })
                : t("transfer.wormholeRedeem.waitingForWalletSignature")
              : status === "submitting"
                ? t("transfer.wormholeRedeem.submittingToEthereum")
                : t("transfer.wormholeRedeem.redeemOnEthereum")}
          </button>
        </div>
      )}
    </div>
  );
};

export const WormholeRedeem: FunctionComponent = () => {
  const { t } = useTranslation();
  const [txHash, setTxHash] = useState("");
  const [status, setStatus] = useState<RedeemStatus>("idle");
  const [operation, setOperation] = useState<OperationData | null>(null);
  const [error, setError] = useState<RedeemError>(null);
  const [solanaWallet, setSolanaWallet] = useState<string | null>(null);
  const [redeemTxHashes, setRedeemTxHashes] = useState<string[]>([]);
  const [lookedUpTxHash, setLookedUpTxHash] = useState("");
  // The Wormhole emitter-chain tx hash Wormholescan indexed the VAA under.
  // Equals `lookedUpTxHash` when the user pasted the emitter hash directly;
  // set to the discovered Wormchain hash when we resolved an Osmosis tx.
  const [resolvedTxHash, setResolvedTxHash] = useState<string | null>(null);
  const [derivedFromOsmosis, setDerivedFromOsmosis] = useState(false);
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const [governorDelay, setGovernorDelay] = useState<GovernorDelay | null>(
    null
  );
  const [guardianCheckUnavailable, setGuardianCheckUnavailable] =
    useState(false);
  // Forces the countdown to re-render every minute while in the delay
  // state. Cheap and avoids a second `useEffect` boundary inside the
  // render branch.
  const [, setCountdownTick] = useState(0);

  const phantom = useSyncExternalStore(
    subscribeToPhantomInjection,
    getPhantomSnapshot,
    getPhantomServerSnapshot
  );
  const [suiConnection, setSuiConnection] =
    useState<SuiWalletConnection | null>(null);
  const [availableSuiWallets, setAvailableSuiWallets] = useState<
    AvailableSuiWallet[]
  >(() => listAvailableSuiWallets());
  const [suiRedeemTxDigest, setSuiRedeemTxDigest] = useState<string | null>(
    null
  );

  const {
    address: evmAddress,
    chainId: evmChainId,
    connector: evmConnector,
  } = useEvmWalletAccount();
  const { disconnect: disconnectEvmWallet } = useDisconnectEvmWallet();
  const { switchChainAsync: switchEvmChainAsync } = useSwitchEvmChain();
  const { sendTransactionAsync } = useSendEvmTransaction();
  const { onOpenWalletSelect } = useWalletSelect();
  const [ethereumRedeemTxHash, setEthereumRedeemTxHash] = useState<
    string | null
  >(null);

  // Wallet Standard registers asynchronously; subscribe so wallets that
  // load after this component mounts are picked up without a refresh.
  useEffect(() => subscribeToAvailableSuiWallets(setAvailableSuiWallets), []);

  // Tick the governor countdown once a minute while the badge is shown.
  // We deliberately avoid sub-minute granularity: the underlying release
  // time has minute-level precision from the governor and a faster ticker
  // would just thrash React.
  useEffect(() => {
    if (status !== "governor_delayed") return;
    const interval = setInterval(() => setCountdownTick((t) => t + 1), 60_000);
    return () => clearInterval(interval);
  }, [status]);

  const lookupTransaction = useCallback(async () => {
    const hash = txHash.trim();
    if (!hash) return;

    setStatus("looking_up");
    setOperation(null);
    setError(null);
    setRedeemTxHashes([]);
    setSuiRedeemTxDigest(null);
    setEthereumRedeemTxHash(null);
    setLookedUpTxHash(hash);
    setResolvedTxHash(null);
    setDerivedFromOsmosis(false);
    setGovernorDelay(null);
    setGuardianCheckUnavailable(false);

    try {
      const {
        operation: op,
        resolvedTxHash: wormHash,
        derivedFromOsmosis: derived,
      } = await resolveOperation(hash);

      if (!op.vaa?.raw) {
        // Surface the chain-governor delay before falling back to the
        // generic "not yet available" error so users on a queued VAA
        // know to wait instead of retrying every few seconds.
        const delay = await fetchGovernorDelay(op);
        if (delay) {
          setOperation(op);
          setResolvedTxHash(wormHash);
          setDerivedFromOsmosis(derived);
          setGovernorDelay(delay);
          setStatus("governor_delayed");
          return;
        }
        throw new Error(t("transfer.wormholeRedeem.vaaNotYetAvailable"));
      }

      setOperation(op);
      setResolvedTxHash(wormHash);
      setDerivedFromOsmosis(derived);

      // Already-redeemed detection is generic across destination chains:
      // Wormholescan reports `targetChain.status === "completed"` once the
      // VAA has been replayed on the destination chain.
      if (op.targetChain?.status === "completed") {
        setStatus("already_redeemed");
        return;
      }

      if (
        op.content.payload.toChain === CHAIN_ID.ethereum &&
        (await checkIfRedeemedOnEthereum(op))
      ) {
        setStatus("already_redeemed");
        return;
      }

      // The on-chain claim-PDA check is Solana-specific.
      if (op.content.payload.toChain === CHAIN_ID.solana) {
        setStatus("checking_solana");
        if (await checkIfRedeemed(op)) {
          setStatus("already_redeemed");
          return;
        }
      }

      // Fail open: only a definite "expired" blocks the redeem button.
      setStatus("checking_guardians");
      const guardianSet = await checkGuardianSet(op);
      let guardianCheckUnknown = guardianSet === "unknown";
      if (guardianSet === "expired") {
        // Solana verifies signatures when the VAA is posted and completes the
        // transfer in a later tx that never re-checks expiry, so a VAA posted
        // while its set was live can still be redeemed.
        const posted =
          op.content.payload.toChain === CHAIN_ID.solana
            ? await checkIfVaaPosted(op)
            : false;
        if (posted === false) {
          setStatus("guardian_set_expired");
          return;
        }
        guardianCheckUnknown = posted === null;
      }
      setGuardianCheckUnavailable(guardianCheckUnknown);
      setStatus("ready");
    } catch (err: unknown) {
      setError({
        type: "generic",
        message:
          err instanceof Error
            ? err.message
            : t("transfer.wormholeRedeem.failedToLookUp"),
      });
      setStatus("error");
    }
  }, [txHash, t]);

  const copyToClipboard = useCallback(async (value: string, hint: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyHint(hint);
      setTimeout(() => setCopyHint(null), 2000);
    } catch {
      // ignore - clipboard may be unavailable in some environments
    }
  }, []);

  const connectWallet = useCallback(async () => {
    if (!phantom) {
      setError({ type: "phantom_not_installed" });
      return;
    }
    try {
      const { publicKey } = await phantom.connect();
      if (!publicKey) {
        setError({
          type: "generic",
          message: t("transfer.wormholeRedeem.failedToConnectWallet"),
        });
        return;
      }
      setSolanaWallet(publicKey.toString());
    } catch (err: unknown) {
      setError({
        type: "generic",
        message:
          err instanceof Error
            ? err.message
            : t("transfer.wormholeRedeem.failedToConnectWallet"),
      });
    }
  }, [phantom, t]);

  useEffect(() => {
    if (!phantom) return;
    // Phantom passes the new PublicKey, or null when the account is disconnected.
    const onAccountChanged = (publicKey: unknown) => {
      setSolanaWallet(publicKey ? String(publicKey) : null);
    };
    phantom.on?.("accountChanged", onAccountChanged);
    return () => phantom.off?.("accountChanged", onAccountChanged);
  }, [phantom]);

  const connectSui = useCallback(
    async (walletId: SuiWalletId) => {
      setError(null);
      try {
        // Pass the VAA recipient so multi-account wallets can land on
        // the right Sui account on first try, skipping the
        // wallet_mismatch round-trip.
        const recipient = operation?.content.standarizedProperties.toAddress;
        const conn = await connectSuiWallet(walletId, recipient);
        setSuiConnection(conn);
      } catch (err) {
        if (
          err instanceof SuiRedeemError &&
          err.code === "wallet_not_installed"
        ) {
          setError({ type: "sui_wallet_not_installed" });
          return;
        }
        // `no_sui_account` falls through to the generic branch so the
        // user sees the specific "create a Sui account in <wallet>"
        // message rather than the dual install-link copy.
        setError({
          type: "generic",
          message:
            err instanceof Error
              ? err.message
              : t("transfer.wormholeRedeem.failedToConnectSuiWallet"),
        });
      }
    },
    [operation, t]
  );

  const executeSuiRedeemFlow = useCallback(async () => {
    if (!operation || !suiConnection) return;
    setError(null);
    setSuiRedeemTxDigest(null);

    try {
      setStatus("signing");
      const digest = await executeSuiRedeem({
        vaaBase64: operation.vaa.raw,
        recipient: operation.content.standarizedProperties.toAddress,
        tokenChain: operation.content.payload.tokenChain,
        tokenAddressHex: operation.content.payload.tokenAddress,
        connection: suiConnection,
      });
      setStatus("submitting");
      setSuiRedeemTxDigest(digest);
      setStatus("success");
    } catch (err) {
      setError({
        type: "generic",
        message:
          err instanceof Error
            ? err.message
            : t("transfer.wormholeRedeem.suiRedeemFailed"),
      });
      setStatus("error");
    }
  }, [operation, suiConnection, t]);

  const connectEthereumWallet = useCallback(() => {
    setError(null);
    onOpenWalletSelect({
      walletOptions: [{ walletType: "evm", chainId: mainnet.id }],
      layout: "list",
    });
  }, [onOpenWalletSelect]);

  const disconnectEthereumWallet = useCallback(() => {
    setError(null);
    disconnectEvmWallet();
  }, [disconnectEvmWallet]);

  const executeEthereumRedeem = useCallback(async () => {
    if (!operation || !evmAddress) return;
    setError(null);

    try {
      setStatus("signing");
      if (evmChainId !== mainnet.id) {
        await switchEvmChainAsync({ chainId: mainnet.id });
      }
      const hash = await sendTransactionAsync({
        account: evmAddress,
        chainId: mainnet.id,
        to: ETHEREUM_TOKEN_BRIDGE,
        data: encodeFunctionData({
          abi: TOKEN_BRIDGE_ABI,
          functionName: "completeTransfer",
          args: [
            `0x${Buffer.from(operation.vaa.raw, "base64").toString("hex")}`,
          ],
        }),
      });
      setEthereumRedeemTxHash(hash);
      setStatus("submitting");

      // viem returns (not throws) a reverted receipt and also resolves with
      // the replacement receipt on speed-up/cancel, so inspect `onReplaced`
      // before treating a mined receipt as redemption success.
      const replacement: {
        reason?: ReplacementReason;
        hash?: string;
      } = {};
      const receipt = await createEthereumClient()
        .waitForTransactionReceipt({
          hash,
          onReplaced: (info) => {
            replacement.reason = info.reason;
            replacement.hash = info.transaction.hash;
            if (info.reason === "repriced") {
              setEthereumRedeemTxHash(info.transaction.hash);
            }
          },
        })
        .catch(() => {
          throw new Error(t("transfer.wormholeRedeem.ethereumTxStatusUnknown"));
        });
      if (replacement.reason === "cancelled") {
        setEthereumRedeemTxHash(null);
        throw new Error(t("transfer.wormholeRedeem.ethereumTxCancelled"));
      }
      if (replacement.reason === "replaced") {
        if (replacement.hash) {
          setEthereumRedeemTxHash(replacement.hash);
        }
        if (await checkIfRedeemedOnEthereum(operation)) {
          setStatus("success");
          return;
        }
        throw new Error(t("transfer.wormholeRedeem.ethereumTxStatusUnknown"));
      }
      if (receipt.status === "reverted") {
        throw new Error(t("transfer.wormholeRedeem.ethereumTxReverted"));
      }
      setStatus("success");
    } catch (err) {
      setError({
        type: "generic",
        message: getEvmErrorMessage(
          err,
          t("transfer.wormholeRedeem.redeemFailed")
        ),
      });
      setStatus("error");
    }
  }, [
    operation,
    evmAddress,
    evmChainId,
    switchEvmChainAsync,
    sendTransactionAsync,
    t,
  ]);

  const executeRedeem = useCallback(async () => {
    if (!operation || !solanaWallet || !phantom) return;

    setError(null);

    try {
      setStatus("signing");

      const { Connection, PublicKey } = await import("@solana/web3.js");
      const connection = new Connection(SOLANA_RPC);

      const { Wormhole } = await import("@wormhole-foundation/sdk-connect");
      const { SolanaPlatform, isVersionedTransaction } =
        await import("@wormhole-foundation/sdk-solana");
      await import("@wormhole-foundation/sdk-solana-tokenbridge");
      const { deserialize } =
        await import("@wormhole-foundation/sdk-definitions");

      const wh = new Wormhole("Mainnet", [SolanaPlatform], {
        chains: { Solana: { rpc: SOLANA_RPC } },
      });
      const solanaCtx = wh.getChain("Solana");
      const tb = await solanaCtx.getTokenBridge();

      const vaaBytes = Uint8Array.from(atob(operation.vaa.raw), (c) =>
        c.charCodeAt(0)
      );
      const vaa = deserialize("TokenBridge:Transfer", vaaBytes);

      const payer = new PublicKey(solanaWallet);
      const senderAddress = Wormhole.chainAddress("Solana", solanaWallet);
      const recipient = operation.content.standarizedProperties.toAddress;
      const isRecipient = solanaWallet === recipient;
      const isNativeUnwrap =
        isRecipient &&
        operation.content.payload.tokenChain === 1 &&
        operation.data.symbol === "WSOL";

      for await (const unsignedTx of tb.redeem(
        senderAddress.address,
        vaa,
        isNativeUnwrap
      )) {
        const latestBlockhash =
          await connection.getLatestBlockhash("confirmed");
        const innerTx = unsignedTx.transaction.transaction as
          | Transaction
          | VersionedTransaction;
        const signers = unsignedTx.transaction.signers as Keypair[] | undefined;
        const PLACEHOLDER_BLOCKHASH = "11111111111111111111111111111111";

        if (isVersionedTransaction(innerTx)) {
          if (
            !innerTx.message.recentBlockhash ||
            innerTx.message.recentBlockhash === PLACEHOLDER_BLOCKHASH
          ) {
            innerTx.message.recentBlockhash = latestBlockhash.blockhash;
          }
          if (signers?.length) {
            innerTx.sign(signers);
          }
        } else {
          const tx = innerTx;
          if (
            !tx.recentBlockhash ||
            tx.recentBlockhash === PLACEHOLDER_BLOCKHASH
          ) {
            tx.recentBlockhash = latestBlockhash.blockhash;
          }
          if (!tx.feePayer) {
            tx.feePayer = payer;
          }
          if (signers?.length) {
            tx.partialSign(...signers);
          }
        }

        setStatus("signing");
        if (!phantom.signTransaction) {
          throw new Error("Phantom provider does not support signTransaction");
        }
        const signed = await phantom.signTransaction(innerTx);

        setStatus("submitting");
        const sig = await connection.sendRawTransaction(signed.serialize(), {
          skipPreflight: true,
        });

        let confirmed = false;
        for (let attempt = 0; attempt < 60; attempt++) {
          await new Promise((r) => setTimeout(r, 2000));
          const { value } = await connection.getSignatureStatuses([sig]);
          const s = value?.[0];
          if (s?.err) {
            throw new Error(
              t("transfer.wormholeRedeem.txFailedOnChain", {
                error: JSON.stringify(s.err),
              })
            );
          }
          if (
            s?.confirmationStatus === "confirmed" ||
            s?.confirmationStatus === "finalized"
          ) {
            confirmed = true;
            break;
          }
        }
        if (!confirmed) {
          throw new Error(
            t("transfer.wormholeRedeem.txConfirmationTimedOut", { sig })
          );
        }
        setRedeemTxHashes((prev) => [...prev, sig]);
      }

      setStatus("success");
    } catch (err: unknown) {
      setError({
        type: "generic",
        message:
          err instanceof Error
            ? err.message
            : t("transfer.wormholeRedeem.redeemFailed"),
      });
      setStatus("error");
    }
  }, [operation, solanaWallet, phantom, t]);

  const isLoading = [
    "looking_up",
    "checking_solana",
    "checking_guardians",
    "signing",
    "submitting",
  ].includes(status);

  // A transfer with a payload (type 3) can only be completed by the
  // recipient contract itself, so only plain transfers redeem here.
  const redeemsOnEthereum =
    operation?.content.payload.toChain === CHAIN_ID.ethereum &&
    operation.content.payload.payloadType === 1;

  return (
    <div>
      <div className="rounded-3xl border border-osmoverse-700 bg-osmoverse-850 p-5">
        <h2 className="subtitle1 mb-1 text-white-full">
          {t("transfer.wormholeRedeem.title")}
        </h2>
        <p className="mb-4 text-sm text-osmoverse-300">
          {t("transfer.wormholeRedeem.description")}
        </p>

        {/* TX Hash Input */}
        <div className="flex gap-2">
          <input
            type="text"
            value={txHash}
            onChange={(e) => setTxHash(e.target.value)}
            placeholder={t("transfer.wormholeRedeem.txHashPlaceholder")}
            className="flex-1 rounded-lg border border-osmoverse-600 bg-osmoverse-900 px-4 py-2 text-sm text-white-full placeholder:text-osmoverse-500 focus:border-wosmongton-300 focus:outline-none"
            disabled={isLoading}
          />
          <button
            onClick={lookupTransaction}
            disabled={isLoading || !txHash.trim()}
            className="rounded-lg bg-wosmongton-700 px-4 py-2 text-sm font-medium text-white-full transition-colors hover:bg-wosmongton-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {status === "looking_up" ? (
              <Spinner className="h-4 w-4" />
            ) : (
              t("transfer.wormholeRedeem.lookup")
            )}
          </button>
        </div>

        {/* Error Display */}
        {error && (
          <div className="mt-4 rounded-lg border border-rust-600 bg-rust-800/20 p-3 text-sm text-rust-200">
            {error.type === "phantom_not_installed" ? (
              <>
                {t("transfer.wormholeRedeem.phantomNotDetected")}{" "}
                <a
                  href={PHANTOM_DOWNLOAD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline"
                >
                  {t("transfer.wormholeRedeem.installPhantom")}
                </a>{" "}
                {t("transfer.wormholeRedeem.toRedeem")}
              </>
            ) : error.type === "sui_wallet_not_installed" ? (
              <>
                {t("transfer.wormholeRedeem.noSuiWalletDetectedInstall")}{" "}
                {SUI_WALLET_REGISTRY.map((descriptor, idx) => (
                  <span key={descriptor.id}>
                    <a
                      href={descriptor.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline"
                    >
                      {descriptor.displayName}
                    </a>
                    {idx < SUI_WALLET_REGISTRY.length - 1
                      ? ` ${t("transfer.wormholeRedeem.or")} `
                      : ""}
                  </span>
                ))}{" "}
                {t("transfer.wormholeRedeem.toRedeemOnSui")}
              </>
            ) : (
              error.message
            )}
          </div>
        )}

        {/* Operation Details */}
        {operation && status !== "idle" && status !== "looking_up" && (
          <div className="mt-4 space-y-3">
            <div className="rounded-lg bg-osmoverse-900 p-4">
              <div className="grid grid-cols-2 gap-y-2 text-sm">
                <span className="text-osmoverse-400">
                  {t("transfer.wormholeRedeem.token")}
                </span>
                <span className="text-right text-white-full">
                  {operation.data.tokenAmount} {operation.data.symbol}
                </span>

                <span className="text-osmoverse-400">
                  {t("transfer.wormholeRedeem.value")}
                </span>
                <span className="text-right text-white-full">
                  ~
                  {formatPretty(
                    new PricePretty(
                      DEFAULT_VS_CURRENCY,
                      new Dec(operation.data.usdAmount)
                    )
                  )}
                </span>

                <span className="text-osmoverse-400">
                  {t("transfer.wormholeRedeem.from")}
                </span>
                <span className="text-right font-mono text-xs text-white-full">
                  {shorten(
                    operation.sourceChain.attribute?.value?.originAddress ||
                      operation.sourceChain.from,
                    { prefixLength: 8, suffixLength: 8 }
                  )}
                </span>

                <span className="text-osmoverse-400">
                  {t("transfer.wormholeRedeem.to", {
                    chain: getChainLabel(operation.content.payload.toChain),
                  })}
                </span>
                <span className="text-right font-mono text-xs text-white-full">
                  {shorten(operation.content.standarizedProperties.toAddress, {
                    prefixLength: 8,
                    suffixLength: 8,
                  })}
                </span>

                <span className="text-osmoverse-400">
                  {t("transfer.wormholeRedeem.date")}
                </span>
                <span className="text-right text-white-full">
                  {new Date(
                    operation.sourceChain.timestamp
                  ).toLocaleDateString()}
                </span>

                {derivedFromOsmosis && resolvedTxHash && (
                  <>
                    <span className="text-osmoverse-400">
                      {t("transfer.wormholeRedeem.wormchainReceive")}
                    </span>
                    <span className="text-right">
                      <a
                        href={`${WORMHOLESCAN_UI}/#/tx/${encodeURIComponent(
                          resolvedTxHash
                        )}?network=Mainnet`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-mono text-xs text-wosmongton-300 underline"
                      >
                        {shorten(resolvedTxHash, {
                          prefixLength: 8,
                          suffixLength: 8,
                        })}
                      </a>
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Status Badges */}
            {status === "checking_solana" && (
              <div className="flex items-center gap-2 text-sm text-osmoverse-300">
                <Spinner className="h-4 w-4" />
                {t("transfer.wormholeRedeem.checkingSolana")}
              </div>
            )}

            {status === "checking_guardians" && (
              <div className="flex items-center gap-2 text-sm text-osmoverse-300">
                <Spinner className="h-4 w-4" />
                {t("transfer.wormholeRedeem.checkingGuardians")}
              </div>
            )}

            {status === "guardian_set_expired" && (
              <div className="rounded-lg border border-rust-600 bg-rust-600/10 p-3 text-sm text-rust-200">
                {t("transfer.wormholeRedeem.guardianSetExpired", {
                  index: String(operation.vaa.guardianSetIndex),
                })}
              </div>
            )}

            {status === "ready" && guardianCheckUnavailable && (
              <div className="rounded-lg border border-ammelia-600 bg-ammelia-600/10 p-3 text-sm text-ammelia-200">
                {t("transfer.wormholeRedeem.guardianCheckUnavailable")}
              </div>
            )}

            {status === "governor_delayed" && governorDelay && (
              <div className="space-y-3">
                <div className="rounded-lg border border-rust-600 bg-rust-600/10 p-3 text-sm text-rust-200">
                  <div className="mb-1 font-semibold text-rust-200">
                    {t("transfer.wormholeRedeem.dailyLimitExceeded")}
                  </div>
                  <p className="text-rust-200/90">
                    {governorDelay.kind === "enqueued"
                      ? t("transfer.wormholeRedeem.governorBodyEnqueued", {
                          hours: String(GOVERNOR_DELAY_HOURS),
                          chain: getChainLabel(operation.emitterChain),
                        })
                      : t(
                          "transfer.wormholeRedeem.governorBodyLikelyEnqueued",
                          {
                            amount: formatPretty(
                              new PricePretty(
                                DEFAULT_VS_CURRENCY,
                                new Dec(governorDelay.usdAmount.toString())
                              )
                            ),
                            chain: getChainLabel(operation.emitterChain),
                            available: formatPretty(
                              new PricePretty(
                                DEFAULT_VS_CURRENCY,
                                new Dec(
                                  (
                                    governorDelay.availableNotional ?? 0
                                  ).toString()
                                )
                              )
                            ),
                            hours: String(GOVERNOR_DELAY_HOURS),
                          }
                        )}
                  </p>
                  <div className="mt-2 flex items-center justify-between">
                    <span className="font-mono text-xs text-rust-200">
                      {governorDelay.kind === "enqueued"
                        ? formatGovernorReleaseCountdown(
                            t,
                            governorDelay.releaseTime
                          )
                        : t(
                            "transfer.wormholeRedeem.releaseCountdownUpToHours",
                            { hours: String(GOVERNOR_DELAY_HOURS) }
                          )}
                    </span>
                    <a
                      href={GOVERNOR_LEARN_MORE_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs text-rust-200 underline"
                    >
                      {t("transfer.wormholeRedeem.learnMore")}
                    </a>
                  </div>
                </div>
                <button
                  onClick={lookupTransaction}
                  disabled={isLoading}
                  className="w-full rounded-lg border border-osmoverse-600 bg-osmoverse-900 px-4 py-2 text-sm font-medium text-white-full transition-colors hover:bg-osmoverse-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t("transfer.wormholeRedeem.checkAgain")}
                </button>
              </div>
            )}

            {status === "already_redeemed" &&
              (() => {
                const toChainId = operation.content.payload.toChain;
                const destHash = operation.targetChain?.transaction?.txHash;
                const destExplorerUrl = destHash
                  ? getDestinationExplorerUrl(toChainId, destHash)
                  : null;
                const wormholescanHash =
                  resolvedTxHash ||
                  operation.sourceChain.attribute?.value?.originTxHash ||
                  lookedUpTxHash;
                return (
                  <div className="rounded-lg border border-bullish-600 bg-bullish-600/10 p-3 text-sm text-bullish-200">
                    {t("transfer.wormholeRedeem.alreadyRedeemedOn", {
                      chain: getChainLabel(toChainId),
                    })}
                    {destExplorerUrl ? (
                      <a
                        href={destExplorerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-1 underline"
                      >
                        {toChainId === CHAIN_ID.solana
                          ? t("transfer.wormholeRedeem.viewOnSolscan")
                          : toChainId === CHAIN_ID.ethereum
                            ? t("transfer.wormholeRedeem.viewOnEtherscan")
                            : t("transfer.wormholeRedeem.viewOnSuiscan")}
                      </a>
                    ) : (
                      <a
                        href={`${WORMHOLESCAN_UI}/#/tx/${encodeURIComponent(
                          wormholescanHash
                        )}?network=Mainnet`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ml-1 underline"
                      >
                        {t("transfer.wormholeRedeem.viewOnWormholescan")}
                      </a>
                    )}
                  </div>
                );
              })()}

            {status === "ready" &&
              operation.content.payload.toChain === CHAIN_ID.solana && (
                <>
                  {!solanaWallet && (
                    <div className="space-y-3">
                      <div className="rounded-lg border border-ammelia-600 bg-ammelia-600/10 p-3 text-sm text-ammelia-200">
                        {t("transfer.wormholeRedeem.vaaReadyConnectSolana")}
                      </div>
                      <button
                        onClick={connectWallet}
                        className="w-full rounded-lg bg-wosmongton-700 px-4 py-3 text-sm font-medium text-white-full transition-colors hover:bg-wosmongton-600"
                      >
                        {phantom
                          ? t("transfer.wormholeRedeem.connectPhantom")
                          : t("transfer.wormholeRedeem.installPhantomWallet")}
                      </button>
                    </div>
                  )}

                  {solanaWallet && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between rounded-lg bg-osmoverse-900 p-3 text-sm">
                        <span className="text-osmoverse-400">
                          {t("transfer.wormholeRedeem.connectedWallet")}
                        </span>
                        <span className="font-mono text-xs text-white-full">
                          {shorten(solanaWallet)}
                        </span>
                      </div>

                      <button
                        onClick={executeRedeem}
                        disabled={isLoading}
                        className="w-full rounded-lg bg-wosmongton-700 px-4 py-3 text-sm font-medium text-white-full transition-colors hover:bg-wosmongton-600 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {t("transfer.wormholeRedeem.redeemOnSolana")}
                      </button>
                    </div>
                  )}
                </>
              )}

            {status !== "already_redeemed" &&
              status !== "success" &&
              status !== "governor_delayed" &&
              status !== "guardian_set_expired" &&
              operation.content.payload.toChain === CHAIN_ID.sui &&
              resolvedTxHash && (
                <SuiRedeemPanel
                  operation={operation}
                  wormholescanHash={resolvedTxHash}
                  onCopy={copyToClipboard}
                  copyHint={copyHint}
                  availableSuiWallets={availableSuiWallets}
                  connection={suiConnection}
                  onConnect={connectSui}
                  onRedeem={executeSuiRedeemFlow}
                  isLoading={isLoading}
                  status={status}
                />
              )}

            {redeemsOnEthereum &&
              (status === "ready" ||
                status === "signing" ||
                status === "submitting" ||
                status === "error") && (
                <EthereumRedeemPanel
                  operation={operation}
                  onCopy={copyToClipboard}
                  copyHint={copyHint}
                  walletAddress={evmAddress}
                  walletName={evmConnector?.name}
                  onConnect={connectEthereumWallet}
                  onDisconnect={disconnectEthereumWallet}
                  onRedeem={executeEthereumRedeem}
                  isLoading={isLoading}
                  status={status}
                />
              )}

            {status === "ready" &&
              operation.content.payload.toChain !== CHAIN_ID.solana &&
              operation.content.payload.toChain !== CHAIN_ID.sui &&
              !redeemsOnEthereum &&
              resolvedTxHash && (
                <NonSolanaRedeemPanel
                  operation={operation}
                  wormholescanHash={resolvedTxHash}
                  onCopy={copyToClipboard}
                  copyHint={copyHint}
                />
              )}

            {ethereumRedeemTxHash && (
              <div
                className={`rounded-lg border p-3 text-sm ${
                  status === "success"
                    ? "border-bullish-600 bg-bullish-600/10 text-bullish-200"
                    : "border-ammelia-600 bg-ammelia-600/10 text-ammelia-200"
                }`}
              >
                {status === "success"
                  ? t("transfer.wormholeRedeem.transferRedeemedOnEthereum")
                  : t("transfer.wormholeRedeem.redeemSubmittedToEthereum")}
                <a
                  href={`${ETHERSCAN_TX_URL}${encodeURIComponent(
                    ethereumRedeemTxHash
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-1 underline"
                >
                  {t("transfer.wormholeRedeem.viewOnEtherscan")}
                </a>
              </div>
            )}

            {suiRedeemTxDigest && (
              <div
                className={`rounded-lg border p-3 text-sm ${
                  status === "success"
                    ? "border-bullish-600 bg-bullish-600/10 text-bullish-200"
                    : "border-ammelia-600 bg-ammelia-600/10 text-ammelia-200"
                }`}
              >
                {status === "success"
                  ? t("transfer.wormholeRedeem.transferRedeemedOnSui")
                  : t("transfer.wormholeRedeem.redeemSubmittedToSui")}
                <a
                  href={`https://suiscan.xyz/mainnet/tx/${encodeURIComponent(
                    suiRedeemTxDigest
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-1 underline"
                >
                  {t("transfer.wormholeRedeem.viewOnSuiscan")}
                </a>
              </div>
            )}

            {(status === "signing" || status === "submitting") && (
              <div className="flex items-center gap-2 text-sm text-osmoverse-300">
                <Spinner className="h-4 w-4" />
                {(() => {
                  const isSui =
                    operation.content.payload.toChain === CHAIN_ID.sui;
                  if (status === "signing") {
                    if (isSui) {
                      return suiConnection
                        ? t(
                            "transfer.wormholeRedeem.waitingForWalletSignatureNamed",
                            { wallet: suiConnection.displayName }
                          )
                        : t(
                            "transfer.wormholeRedeem.waitingForSuiWalletSignature"
                          );
                    }
                    if (redeemsOnEthereum && evmConnector?.name) {
                      return t(
                        "transfer.wormholeRedeem.waitingForWalletSignatureNamed",
                        { wallet: evmConnector.name }
                      );
                    }
                    return t(
                      "transfer.wormholeRedeem.waitingForWalletSignature"
                    );
                  }
                  if (isSui) {
                    return t("transfer.wormholeRedeem.submittingToSui");
                  }
                  return redeemsOnEthereum
                    ? t("transfer.wormholeRedeem.submittingToEthereum")
                    : t("transfer.wormholeRedeem.submittingToSolana");
                })()}
              </div>
            )}

            {redeemTxHashes.length > 0 && (
              <div
                className={`rounded-lg border p-3 text-sm ${
                  status === "success"
                    ? "border-bullish-600 bg-bullish-600/10 text-bullish-200"
                    : "border-ammelia-600 bg-ammelia-600/10 text-ammelia-200"
                }`}
              >
                {status === "success"
                  ? t("transfer.wormholeRedeem.transferRedeemedSuccessfully")
                  : t("transfer.wormholeRedeem.partialRedeemConfirmed", {
                      count: String(redeemTxHashes.length),
                    })}
                {redeemTxHashes.map((hash, i) => (
                  <a
                    key={hash}
                    href={getSolanaExplorerUrl({ hash })}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-1 underline"
                  >
                    {redeemTxHashes.length > 1
                      ? t("transfer.wormholeRedeem.viewTxOnSolscan", {
                          number: String(i + 1),
                        })
                      : t("transfer.wormholeRedeem.viewOnSolscan")}
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export async function checkIfRedeemed(op: OperationData): Promise<boolean> {
  try {
    const { PublicKey } = await import("@solana/web3.js");

    const emitterChain = op.emitterChain;
    const emitterAddress = Buffer.from(op.emitterAddress.hex, "hex");
    const sequence = BigInt(op.sequence);

    const emitterChainBuf = Buffer.alloc(2);
    emitterChainBuf.writeUInt16BE(emitterChain);

    const sequenceBuf = Buffer.alloc(8);
    sequenceBuf.writeBigUInt64BE(sequence);

    const [claimKey] = PublicKey.findProgramAddressSync(
      [emitterAddress, emitterChainBuf, sequenceBuf],
      new PublicKey(TOKEN_BRIDGE_PROGRAM_ID)
    );

    return await solanaAccountExists(claimKey.toBase58());
  } catch {
    return false;
  }
}

/**
 * Whether the core bridge already holds this VAA's `PostedVAA` account.
 * `null` means the lookup failed, so the caller can fail open.
 */
export async function checkIfVaaPosted(
  op: OperationData
): Promise<boolean | null> {
  try {
    const { PublicKey } = await import("@solana/web3.js");

    const [postedVaaKey] = PublicKey.findProgramAddressSync(
      [Buffer.from("PostedVAA"), keccak256(getVaaBody(op.vaa.raw), "bytes")],
      new PublicKey(CORE_BRIDGE_PROGRAM_ID)
    );

    return await solanaAccountExists(postedVaaKey.toBase58());
  } catch {
    return null;
  }
}

async function solanaAccountExists(address: string): Promise<boolean> {
  const res = await fetchWithTimeout(SOLANA_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getAccountInfo",
      params: [address, { encoding: "base64" }],
    }),
  });
  if (!res.ok) throw new Error(`Solana RPC returned ${res.status}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message);
  // A missing account is `value: null`; no `value` at all is a bad response.
  if (json.result?.value === undefined) {
    throw new Error("Solana RPC returned no result");
  }
  return json.result.value !== null;
}
