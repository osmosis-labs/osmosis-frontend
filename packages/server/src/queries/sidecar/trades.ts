import { apiClient, ApiClientError } from "@osmosis-labs/utils";

import { SIDECAR_BASE_URL } from "../../env";

/** Direction relative to the pool's base asset (the non-quote side). */
export type SQSTradeDirection = "buy" | "sell";

/** Orderbook trades are `token_swapped` events on orderbook pools. */
export type SQSTradeSource = "swap" | "orderbookFill";

/** One trade (one `token_swapped` event, so one hop of a multi-hop swap). */
export interface SQSTrade {
  /** Block time, unix seconds. */
  timestamp: number;
  txHash: string;
  /** Swap message sender, not the fee payer. For swaps routed through a
   *  contract this is the contract address. */
  wallet: string;
  blockHeight: number;
  txIndex: number;
  /** Position of the event in the tx. */
  eventIndex: number;
  poolId: number;
  /** Chain minimal denoms, never symbols. */
  coinMinimalDenomIn: string;
  coinMinimalDenomOut: string;
  /** Base units. */
  inAmount: string;
  outAmount: string;
  /** USD at the spot price when SQS ingested the block, not at the trade's
   *  height. Null when the trade could not be priced. */
  usdValueAtIngest: string | null;
  /** Null when the pool has no canonical quote asset. */
  direction: SQSTradeDirection | null;
  source: SQSTradeSource;
}

export interface SQSTradesListResponse {
  /** Newest first. */
  trades: SQSTrade[];
  /** Opaque cursor for the next (older) page, null when there are no more. */
  nextCursor: string | null;
  /** Oldest block SQS holds trades for. The store starts empty on each SQS
   *  restart, so older trades are missing rather than absent. */
  coverage_since?: SQSTradesCoverage | null;
}

export interface SQSTradesCoverage {
  height: number;
  /** Unix seconds. */
  timestamp: number;
}

export interface SQSTradesScope {
  poolId?: string;
  coinMinimalDenom?: string;
  wallet?: string;
}

/**
 * Why the trades endpoints returned no data. Neither case means "no trades":
 * - `notIngested`: SQS has not ingested its first block yet (HTTP 503).
 * - `disabled`: trade ingestion is turned off on this SQS instance, so the
 *   routes are not registered (HTTP 404).
 */
export type TradesUnavailableReason = "notIngested" | "disabled";

/** Maps a trades endpoint error to an unavailable reason, or undefined if the
 *  error is any other failure (callers should let those propagate). */
export function getTradesUnavailableReason(
  error: unknown
): TradesUnavailableReason | undefined {
  if (!(error instanceof ApiClientError)) return undefined;
  if (error.status === 503) return "notIngested";
  if (error.status === 404) return "disabled";
  return undefined;
}

function setScopeParams(url: URL, scope: SQSTradesScope) {
  if (scope.poolId) url.searchParams.set("poolId", scope.poolId);
  if (scope.coinMinimalDenom)
    url.searchParams.set("coinMinimalDenom", scope.coinMinimalDenom);
  if (scope.wallet) url.searchParams.set("wallet", scope.wallet);
}

/** Lists trades for a pool and/or denom, newest first.
 *  @throws ApiClientError, including 503 before first ingest and 404 when
 *  trades are disabled. See `getTradesUnavailableReason`. */
export async function queryTradesSQS({
  limit,
  cursor,
  ...scope
}: SQSTradesScope & { limit?: number; cursor?: string }) {
  const url = new URL("/trades/list", SIDECAR_BASE_URL);
  setScopeParams(url, scope);
  if (limit) url.searchParams.set("limit", limit.toString());
  if (cursor) url.searchParams.set("cursor", cursor);

  return await apiClient<SQSTradesListResponse>(url.toString());
}
