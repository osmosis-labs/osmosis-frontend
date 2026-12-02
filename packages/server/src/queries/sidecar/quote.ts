import { Dec, Int } from "@osmosis-labs/unit";

/** Pool type as returned on a sidecar quote, before CosmWasm code-id narrowing. */
export type SidecarQuotePoolType =
  | "concentrated"
  | "weighted"
  | "stable"
  | "transmuter"
  | "alloyed"
  | "cosmwasm";

export type Token = {
  denom: string;
  amount: Int;
};

type QuotePool = {
  id: string;
  swapFee?: Dec;
  /** Per-pool taker fee from SQS, taken from the input before the pool's swap. Absent when SQS did not report it. */
  takerFee?: Dec;
  type?: SidecarQuotePoolType;
  codeId?: string;
};

type RouteWithInAmount = {
  pools: QuotePool[];
  tokenOutDenoms: string[];
  tokenInDenom: string;
  initialAmount: Int;
};

type RouteWithOutAmount = {
  pools: QuotePool[];
  tokenInDenoms: string[];
  tokenOutDenom: string;
  initialAmount: Int;
};

export type SplitTokenInQuote = {
  amount: Int;
  split: RouteWithInAmount[];
  tokenInFeeAmount?: Int;
  swapFee?: Dec;
  priceImpactTokenOut?: Dec;
  /** True when SQS could not compute the impact, so `priceImpactTokenOut` is undefined. */
  priceImpactUnknown?: boolean;
  liquidityCap?: string;
  liquidityCapOverflow?: boolean;
  tokens?: {
    denom: string;
    liquidity_cap: string;
  }[];
};

export type SplitTokenOutQuote = {
  amount: Int;
  split: RouteWithOutAmount[];
  tokenInFeeAmount?: Int;
  swapFee?: Dec;
  priceImpactTokenOut?: Dec;
  liquidityCap?: string;
  liquidityCapOverflow?: boolean;
  /** True when SQS could not compute the impact, so `priceImpactTokenOut` is undefined. */
  priceImpactUnknown?: boolean;
  tokens?: {
    denom: string;
    liquidity_cap: string;
  }[];
};
