import { Dec, Int } from "@osmosis-labs/unit";
import { apiClient } from "@osmosis-labs/utils";

import { SIDECAR_BASE_URL } from "../../env";
import {
  NoRouteError,
  NotEnoughLiquidityError,
  NotEnoughQuotedError,
} from "./errors";
import {
  SidecarQuotePoolType,
  SplitTokenInQuote,
  SplitTokenOutQuote,
  Token,
} from "./quote";
import {
  SidecarInGivenOutQuoteResponse,
  SidecarPoolType,
  SidecarQuoteResponse,
} from "./types";

/** Get a client for the sidecar router. */
export function getSidecarRouter() {
  return new OsmosisSidecarRemoteRouter(SIDECAR_BASE_URL);
}

/** Use this as a client for generating quotes from a sidecar query server. */
class OsmosisSidecarRemoteRouter {
  protected readonly baseUrl: URL;

  constructor(protected readonly sidecarBaseUrl: string) {
    this.baseUrl = new URL(sidecarBaseUrl);
  }

  /** Docs: https://github.com/osmosis-labs/osmosis/blob/e4f91eaf6a0ce475dcd13ee337e27c8e67cd939f/ingest/sqs/README.md?plain=1#L70C5-L70C5 */
  async routeByTokenIn(
    tokenIn: Token,
    tokenOutDenom: string,
    forcePoolId?: string
  ): Promise<SplitTokenInQuote> {
    const queryUrl = new URL("/router/quote", this.baseUrl.toString());
    queryUrl.searchParams.append(
      "tokenIn",
      `${tokenIn.amount}${tokenIn.denom}`
    );
    queryUrl.searchParams.append("tokenOutDenom", tokenOutDenom);
    if (forcePoolId) {
      // docs: https://github.com/osmosis-labs/sqs/blob/e95c66e3ee6a22d57118c74a384253f016a9bb85/README.md?plain=1#L267
      queryUrl.searchParams.append("poolID", forcePoolId);
      queryUrl.pathname = "/router/custom-direct-quote";
    }
    try {
      const {
        amount_out,
        route: routes,
        effective_fee,
        price_impact,
        price_impact_unknown,
        liquidity_cap,
        liquidity_cap_overflow,
        tokens,
      } = await apiClient<SidecarQuoteResponse>(queryUrl.toString());

      const swapFee = new Dec(effective_fee);

      // A placeholder "0" must never read as a real 0% impact.
      const priceImpact = price_impact_unknown
        ? undefined
        : new Dec(price_impact);

      return {
        amount: new Int(amount_out),
        swapFee,
        priceImpactTokenOut: priceImpact,
        ...(price_impact_unknown ? { priceImpactUnknown: true } : {}),
        tokenInFeeAmount: tokenIn.amount.toDec().mul(swapFee).truncate(),
        split: routes.map(({ pools, in_amount }) => ({
          initialAmount: new Int(in_amount),
          pools: pools.map(
            ({ id, spread_factor, taker_fee, type, code_id }) => ({
              id: id.toString(),
              type: translatePoolTypeFromSidecar(type),
              swapFee: new Dec(spread_factor),
              ...(taker_fee ? { takerFee: new Dec(taker_fee) } : {}),
              codeId: code_id?.toString(),
            })
          ),
          tokenInDenom: tokenIn.denom,
          tokenOutDenoms: pools.map(({ token_out_denom }) => token_out_denom),
        })),
        liquidityCap: liquidity_cap,
        liquidityCapOverflow: liquidity_cap_overflow,
        tokens,
      };
    } catch (e) {
      throw toSidecarRouterError(e);
    }
  }

  async routeByTokenOut(
    tokenOut: Token,
    tokenInDenom: string,
    forcePoolId?: string
  ): Promise<SplitTokenOutQuote> {
    const queryUrl = new URL("/router/quote", this.baseUrl.toString());
    queryUrl.searchParams.append(
      "tokenOut",
      `${tokenOut.amount}${tokenOut.denom}`
    );
    queryUrl.searchParams.append("tokenInDenom", tokenInDenom);
    if (forcePoolId) {
      // docs: https://github.com/osmosis-labs/sqs/blob/e95c66e3ee6a22d57118c74a384253f016a9bb85/README.md?plain=1#L267
      queryUrl.searchParams.append("poolID", forcePoolId);
      queryUrl.pathname = "/router/custom-direct-quote";
    }
    try {
      const {
        amount_in,
        route: routes,
        effective_fee,
        price_impact,
        liquidity_cap,
        liquidity_cap_overflow,
        price_impact_unknown,
        tokens,
      } = await apiClient<SidecarInGivenOutQuoteResponse>(queryUrl.toString());

      const swapFee = new Dec(effective_fee);

      // A placeholder "0" must never read as a real 0% impact.
      const priceImpact = price_impact_unknown
        ? undefined
        : new Dec(price_impact);

      return {
        amount: new Int(amount_in),
        swapFee,
        priceImpactTokenOut: priceImpact,
        ...(price_impact_unknown ? { priceImpactUnknown: true } : {}),
        tokenInFeeAmount: new Dec(amount_in).mul(swapFee).truncate(),
        split: routes.map(({ pools, out_amount }) => ({
          initialAmount: new Int(out_amount),
          pools: pools
            .map(({ id, spread_factor, taker_fee, type, code_id }) => ({
              id: id.toString(),
              type: translatePoolTypeFromSidecar(type),
              swapFee: new Dec(spread_factor),
              ...(taker_fee ? { takerFee: new Dec(taker_fee) } : {}),
              codeId: code_id?.toString(),
            }))
            .reverse(),
          tokenInDenoms: pools.map((p) => p.token_in_denom).reverse(),
          tokenOutDenom: tokenOut.denom,
        })),
        liquidityCap: liquidity_cap,
        liquidityCapOverflow: liquidity_cap_overflow,
        tokens,
      };
    } catch (e) {
      throw toSidecarRouterError(e);
    }
  }
}

/** Matches messages of swaps a transmuter refuses: a paused transmuter, or a swap that
 *  would increase one of its corrupted denoms. No route can fill them right now. */
const TRANSMUTER_REFUSAL_MESSAGES = [
  "is not active",
  "does not allow swaps that increase corrupted denom",
];

/** Maps an error from a sidecar quote request (error JSON as sidecar returns it) to the
 *  matching quote error, so the UI can show a localized message. */
function toSidecarRouterError(e: unknown): Error {
  const errorMessage = (e as { data?: { message?: string } }).data?.message;

  if (
    errorMessage?.includes("no routes were provided") ||
    errorMessage?.includes("no candidate routes found") ||
    (errorMessage?.includes("transmuter pool") &&
      TRANSMUTER_REFUSAL_MESSAGES.some((m) => errorMessage.includes(m)))
  ) {
    return new NoRouteError(errorMessage);
  }

  if (errorMessage?.includes("not enough liquidity")) {
    return new NotEnoughLiquidityError(errorMessage);
  }

  if (errorMessage?.includes("amount out is zero, try increasing amount in")) {
    return new NotEnoughQuotedError(errorMessage);
  }

  return new Error(errorMessage ?? "Unexpected sidecar router error " + e);
}

function translatePoolTypeFromSidecar(
  sidecarPoolType: SidecarPoolType
): SidecarQuotePoolType {
  switch (sidecarPoolType) {
    case SidecarPoolType.Weighted:
      return "weighted";
    case SidecarPoolType.Stable:
      return "stable";
    case SidecarPoolType.Concentrated:
      return "concentrated";
    case SidecarPoolType.CosmWasm:
      return "cosmwasm";
    default:
      throw new Error(`Unknown SidecarPoolType: ${sidecarPoolType}`);
  }
}
