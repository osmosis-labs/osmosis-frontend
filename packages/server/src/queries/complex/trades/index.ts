import type { AssetList, MinimalAsset } from "@osmosis-labs/types";
import { CoinPretty, Dec, PricePretty } from "@osmosis-labs/unit";
import { makeMinimalAsset } from "@osmosis-labs/utils";

import {
  getTradesUnavailableReason,
  queryTradesAggregatesSQS,
  queryTradesSQS,
  SQS_TRADE_WINDOWS,
  type SQSTrade,
  type SQSTradeDirection,
  type SQSTradesAggregatesResponse,
  type SQSTradeSource,
  type SQSTradesScope,
  type SQSTradeWindow,
  type SQSTradeWindowAggregates,
  type TradesUnavailableReason,
} from "../../sidecar/trades";
import { DEFAULT_VS_CURRENCY } from "../assets/config";

/** A trade with amounts resolved against the asset list by minimal denom. */
export interface MappedTrade {
  /** Unique, stable row key: `blockHeight-txIndex-eventIndex`. */
  key: string;
  /** Block time, unix seconds. */
  timestamp: number;
  txHash: string;
  /** Swap message sender. For contract-routed swaps this is the contract. */
  wallet: string;
  blockHeight: number;
  poolId: string;
  source: SQSTradeSource;
  /** Buy or sell from the trader's side. With a `coinMinimalDenom` scope it
   *  is relative to that denom (received it = buy, gave it up = sell), which
   *  matches how SQS counts buys and sells in the denom aggregates. Otherwise
   *  it is SQS's direction relative to the pool's base asset, null when the
   *  pool has no canonical quote asset. Never defaulted. */
  direction: SQSTradeDirection | null;
  coinMinimalDenomIn: string;
  coinMinimalDenomOut: string;
  /** Undefined when the denom is not in the asset list, so its decimals are
   *  unknown and the amount cannot be displayed safely. */
  tokenIn: CoinPretty | undefined;
  tokenOut: CoinPretty | undefined;
  /** Undefined when SQS could not price the trade. Never defaulted to zero. */
  usdValueAtIngest: PricePretty | undefined;
}

export type TradesPage =
  | {
      available: true;
      trades: MappedTrade[];
      nextCursor: string | null;
      /** Unix seconds of the oldest trade SQS holds, null when not reported. */
      coverageSince: number | null;
    }
  | { available: false; reason: TradesUnavailableReason };

const assetsByDenomCache = new WeakMap<
  AssetList[],
  Map<string, MinimalAsset>
>();

/** Index assets by `coinMinimalDenom` only. Symbols are never matched, since
 *  several assets can share one. */
function getAssetsByDenom(assetLists: AssetList[]) {
  let byDenom = assetsByDenomCache.get(assetLists);
  if (!byDenom) {
    byDenom = new Map();
    for (const asset of assetLists.flatMap(({ assets }) => assets)) {
      if (!byDenom.has(asset.coinMinimalDenom)) {
        byDenom.set(asset.coinMinimalDenom, makeMinimalAsset(asset));
      }
    }
    assetsByDenomCache.set(assetLists, byDenom);
  }
  return byDenom;
}

/** Direction of a trade relative to `coinMinimalDenom` when given, else the
 *  pool-relative direction SQS classified. Matching is by minimal denom. */
export function getTradeDirection(
  trade: Pick<
    SQSTrade,
    "coinMinimalDenomIn" | "coinMinimalDenomOut" | "direction"
  >,
  coinMinimalDenom?: string
): SQSTradeDirection | null {
  if (coinMinimalDenom) {
    if (trade.coinMinimalDenomOut === coinMinimalDenom) return "buy";
    if (trade.coinMinimalDenomIn === coinMinimalDenom) return "sell";
    return null;
  }
  return trade.direction === "buy" || trade.direction === "sell"
    ? trade.direction
    : null;
}

export function mapSQSTrade(
  trade: SQSTrade,
  assetsByDenom: Map<string, MinimalAsset>,
  coinMinimalDenom?: string
): MappedTrade {
  const assetIn = assetsByDenom.get(trade.coinMinimalDenomIn);
  const assetOut = assetsByDenom.get(trade.coinMinimalDenomOut);

  return {
    key: `${trade.blockHeight}-${trade.txIndex}-${trade.eventIndex}`,
    timestamp: trade.timestamp,
    txHash: trade.txHash,
    wallet: trade.wallet,
    blockHeight: trade.blockHeight,
    poolId: trade.poolId.toString(),
    source: trade.source,
    direction: getTradeDirection(trade, coinMinimalDenom),
    coinMinimalDenomIn: trade.coinMinimalDenomIn,
    coinMinimalDenomOut: trade.coinMinimalDenomOut,
    tokenIn: assetIn
      ? new CoinPretty(assetIn, new Dec(trade.inAmount))
      : undefined,
    tokenOut: assetOut
      ? new CoinPretty(assetOut, new Dec(trade.outAmount))
      : undefined,
    usdValueAtIngest:
      trade.usdValueAtIngest !== null && trade.usdValueAtIngest !== undefined
        ? new PricePretty(DEFAULT_VS_CURRENCY, new Dec(trade.usdValueAtIngest))
        : undefined,
  };
}

/** Lists trades for a pool or an asset, newest first.
 *  Returns `available: false` when SQS has not ingested yet or has trades
 *  disabled, so callers can hide the section instead of showing "no trades". */
export async function getTrades({
  assetLists,
  ...params
}: SQSTradesScope & {
  assetLists: AssetList[];
  limit?: number;
  cursor?: string;
}): Promise<TradesPage> {
  try {
    const { trades, nextCursor, coverage_since } = await queryTradesSQS(params);
    const assetsByDenom = getAssetsByDenom(assetLists);
    return {
      available: true,
      trades: trades.map((trade) =>
        mapSQSTrade(trade, assetsByDenom, params.coinMinimalDenom)
      ),
      nextCursor: nextCursor ?? null,
      coverageSince: coverage_since?.timestamp ?? null,
    };
  } catch (error) {
    const reason = getTradesUnavailableReason(error);
    if (reason) return { available: false, reason };
    throw error;
  }
}

export interface MappedTradeWindowAggregates {
  buys: number;
  sells: number;
  /** Undefined when no buy in the window was priced. Never zero-filled. */
  buyVolumeUsd: PricePretty | undefined;
  sellVolumeUsd: PricePretty | undefined;
  /** Buys with a USD value; the rest are missing from `buyVolumeUsd`. */
  pricedBuys: number;
  pricedSells: number;
  distinctBuyers: number;
  distinctSellers: number;
}

export type TradesAggregates =
  | {
      available: true;
      /** Only windows SQS returned. A missing window is absent, not zeroed. */
      windows: Partial<Record<SQSTradeWindow, MappedTradeWindowAggregates>>;
      /** Unix seconds of the oldest trade SQS holds, null when not reported. */
      coverageSince: number | null;
    }
  | { available: false; reason: TradesUnavailableReason };

const toUsd = (value: string | null | undefined) =>
  value !== null && value !== undefined
    ? new PricePretty(DEFAULT_VS_CURRENCY, new Dec(value))
    : undefined;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

function mapWindowAggregates(
  raw: SQSTradeWindowAggregates
): MappedTradeWindowAggregates {
  const counts = [
    raw.buys,
    raw.sells,
    raw.pricedBuys,
    raw.pricedSells,
    raw.distinctBuyers,
    raw.distinctSellers,
  ];
  if (!counts.every(isCount)) {
    throw new Error("Invalid trade aggregates counts from SQS");
  }
  return {
    buys: raw.buys,
    sells: raw.sells,
    buyVolumeUsd: toUsd(raw.buyVolumeUsd),
    sellVolumeUsd: toUsd(raw.sellVolumeUsd),
    pricedBuys: raw.pricedBuys,
    pricedSells: raw.pricedSells,
    distinctBuyers: raw.distinctBuyers,
    distinctSellers: raw.distinctSellers,
  };
}

/** Keeps only the supported windows; unknown keys are dropped. */
export function mapTradesAggregates(
  response: SQSTradesAggregatesResponse
): Partial<Record<SQSTradeWindow, MappedTradeWindowAggregates>> {
  const windows: Partial<Record<SQSTradeWindow, MappedTradeWindowAggregates>> =
    {};
  for (const window of SQS_TRADE_WINDOWS) {
    const raw = response[window];
    if (raw) windows[window] = mapWindowAggregates(raw);
  }
  return windows;
}

/** Rolling 24h / 7d buy and sell aggregates for a pool or an asset.
 *  Returns `available: false` when SQS has not ingested yet or has trades
 *  disabled, so callers can hide the panel instead of showing zero counts. */
export async function getTradesAggregates(
  params: SQSTradesScope & { windows?: SQSTradeWindow[] }
): Promise<TradesAggregates> {
  try {
    const response = await queryTradesAggregatesSQS(params);
    return {
      available: true,
      windows: mapTradesAggregates(response),
      coverageSince: response.coverage_since?.timestamp ?? null,
    };
  } catch (error) {
    const reason = getTradesUnavailableReason(error);
    if (reason) return { available: false, reason };
    throw error;
  }
}
