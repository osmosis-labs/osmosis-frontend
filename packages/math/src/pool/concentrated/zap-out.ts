import { Dec, Int } from "@osmosis-labs/unit";

import { BigDec } from "../../big-dec";
import {
  ActiveLiquidityDepth,
  simulateSwapOverDepths,
  ZapInInputSide,
} from "./zap-in";

/** Which side of the pool is being swapped on the way out.
 *  `base` is token0, `quote` is token1 (matching the pool's reserve coin order). */
export type ZapOutSwapSide = "base" | "quote";

export interface CalcZapOutSwapAmountParams {
  /** Micro (raw, integer) token0 amount withdrawn from the position. */
  baseWithdrawn: Int;
  /** Micro (raw, integer) token1 amount withdrawn from the position. */
  quoteWithdrawn: Int;
  /** Pool's current sqrt price (chain-raw, on the micro-denom basis). */
  currentSqrtPrice: BigDec;
  /** Target fraction of the total withdrawn *value* to end holding in token0
   *  (base), in `[0, 1]`. `1` = swap everything into base, `0` = everything into
   *  quote, and the value-split that equals the withdrawn ratio means no swap. */
  targetBaseValueFraction: BigDec;
}

export interface ZapOutSwap {
  /** Which withdrawn side to swap. */
  swapSide: ZapOutSwapSide;
  /** Micro amount of `swapSide` to swap. Zero when no swap is needed. */
  swapInAmount: Int;
}

/**
 * Computes how much of one withdrawn side to swap into the other so that the
 * resulting wallet holdings match a target value-split. This is the reverse of
 * `calcZapInSwapAmount`: the withdrawn amounts are already known (the chain
 * returns both sides at the position's current spot ratio), so this only
 * rebalances them at spot to hit `targetBaseValueFraction`.
 *
 * Value is measured in token1 (quote) terms via the spot price
 * `P = currentSqrtPrice^2` (token1 per token0). Works purely on micro amounts
 * and the chain sqrt price, so it makes no assumption about token decimals.
 *
 * Returns `{ swapSide, swapInAmount }`:
 * - `swapInAmount === 0`  => holdings already match the target; no swap.
 * - swap `quote`          => target wants more base than withdrawn; sell quote.
 * - swap `base`           => target wants more quote than withdrawn; sell base.
 *
 * The returned `swapInAmount` is clamped to the available withdrawn amount of
 * the side being swapped, so it can never request more than was withdrawn.
 */
export function calcZapOutSwapAmount({
  baseWithdrawn,
  quoteWithdrawn,
  currentSqrtPrice,
  targetBaseValueFraction,
}: CalcZapOutSwapAmountParams): ZapOutSwap {
  const zero = new Int(0);
  const noSwap: ZapOutSwap = { swapSide: "base", swapInAmount: zero };

  if (currentSqrtPrice.isZero()) return noSwap;
  if (baseWithdrawn.lte(zero) && quoteWithdrawn.lte(zero)) return noSwap;

  // Clamp the target fraction into [0, 1] defensively.
  const one = new BigDec(1);
  const zeroDec = new BigDec(0);
  let target = targetBaseValueFraction;
  if (target.lt(zeroDec)) target = zeroDec;
  if (target.gt(one)) target = one;

  const spotPrice = currentSqrtPrice.mul(currentSqrtPrice); // token1 per token0
  const base = new BigDec(baseWithdrawn);
  const quote = new BigDec(quoteWithdrawn);

  // All values in token1 (quote) terms.
  const baseValue = base.mul(spotPrice);
  const totalValue = baseValue.add(quote);
  if (totalValue.lte(zeroDec)) return noSwap;

  const targetBaseValue = target.mul(totalValue);

  if (targetBaseValue.gt(baseValue)) {
    // Need more base: sell quote -> base. The quote value to convert is the
    // shortfall in base value (quote is the value unit, so value == amount).
    const quoteToSwap = targetBaseValue.sub(baseValue);
    let swapInAmount = quoteToSwap.truncate();
    if (swapInAmount.gt(quoteWithdrawn)) swapInAmount = quoteWithdrawn;
    if (swapInAmount.lte(zero)) return noSwap;
    return { swapSide: "quote", swapInAmount };
  }

  if (targetBaseValue.lt(baseValue)) {
    // Need more quote: sell base -> quote. Convert the surplus base value back
    // into a base amount by dividing by the spot price.
    const baseValueToSwap = baseValue.sub(targetBaseValue);
    let swapInAmount = baseValueToSwap.quo(spotPrice).truncate();
    if (swapInAmount.gt(baseWithdrawn)) swapInAmount = baseWithdrawn;
    if (swapInAmount.lte(zero)) return noSwap;
    return { swapSide: "base", swapInAmount };
  }

  // targetBaseValue === baseValue: holdings already match the target.
  return noSwap;
}

/**
 * Removes `liquidity` from every depth range overlapping the position's
 * `[lowerTick, upperTick)` span, clamping at zero. Ranges partially covered
 * by the span are split at the span bounds so liquidity outside the span is
 * untouched. (In practice the position's bounds are initialized ticks, i.e.
 * existing breakpoints of the depth partition, so splits are rare.)
 */
export function subtractLiquidityFromDepths({
  liquidityDepths,
  lowerTick,
  upperTick,
  liquidity,
}: {
  liquidityDepths: ActiveLiquidityDepth[];
  lowerTick: Int;
  upperTick: Int;
  liquidity: Dec;
}): ActiveLiquidityDepth[] {
  const zero = new Dec(0);
  const result: ActiveLiquidityDepth[] = [];
  for (const depth of liquidityDepths) {
    const overlapLower = depth.lowerTick.gt(lowerTick)
      ? depth.lowerTick
      : lowerTick;
    const overlapUpper = depth.upperTick.lt(upperTick)
      ? depth.upperTick
      : upperTick;
    if (overlapLower.gte(overlapUpper)) {
      result.push(depth);
      continue;
    }
    if (depth.lowerTick.lt(overlapLower)) {
      result.push({
        lowerTick: depth.lowerTick,
        upperTick: overlapLower,
        liquidityAmount: depth.liquidityAmount,
      });
    }
    const reduced = depth.liquidityAmount.sub(liquidity);
    result.push({
      lowerTick: overlapLower,
      upperTick: overlapUpper,
      liquidityAmount: reduced.lt(zero) ? zero : reduced,
    });
    if (depth.upperTick.gt(overlapUpper)) {
      result.push({
        lowerTick: overlapUpper,
        upperTick: depth.upperTick,
        liquidityAmount: depth.liquidityAmount,
      });
    }
  }
  return result;
}

/**
 * Effective execution price impact of the zap-out swap: the SQS-quoted
 * impact (computed against PRE-withdraw depths) compounded with the
 * post-withdraw output degradation, `(1 + effective) = (1 + quoted) x
 * degradation`. Both the inputs and the result are signed fractions
 * (a loss is negative). A direct own-pool route can quote a tiny impact
 * while the withdraw-thinned book degrades the output heavily; guards and
 * value displays must use this combined figure, not the quoted impact
 * alone.
 */
export function combineImpactWithDegradation({
  quotedImpact,
  degradation,
}: {
  /** SQS `priceImpactTokenOut` as a signed fraction (<= 0 for a loss). */
  quotedImpact: Dec;
  /** Output degradation factor in [0, 1] (see `calcZapOutRouteDegradation`). */
  degradation: Dec;
}): Dec {
  const one = new Dec(1);
  return one.add(quotedImpact).mul(degradation).sub(one);
}

/**
 * How much the zap-out swap's output through the position's OWN pool degrades
 * because the withdraw leg executes first: `MsgWithdrawPosition` removes the
 * withdrawn liquidity from exactly the depths the SQS quote assumed, so the
 * swap lands on a thinner book than quoted.
 *
 * Returns the factor in `[0, 1]` to scale the quoted output of the
 * pool-routed slice by: simulated output over the post-withdraw depths
 * divided by simulated output over the full depths. `swapInAmount` is passed
 * gross of the swap fee. Within one range the ratio falls as the input grows,
 * so the gross input gives the more conservative factor; across range
 * boundaries the difference from the fee-net input is far below any slippage
 * tolerance. Returns `1` (no adjustment) for degenerate inputs where the
 * full-depth simulation yields nothing.
 */
export function calcZapOutRouteDegradation({
  swapInAmount,
  swapSide,
  currentSqrtPrice,
  liquidityDepths,
  withdrawnLiquidity,
  positionLowerTick,
  positionUpperTick,
}: {
  /** Micro amount of the swap routed through the position's own pool. */
  swapInAmount: Int;
  swapSide: ZapOutSwapSide;
  currentSqrtPrice: BigDec;
  liquidityDepths: ActiveLiquidityDepth[];
  /** Liquidity the withdraw leg removes (the withdrawn fraction of the
   *  position's liquidity). */
  withdrawnLiquidity: Dec;
  positionLowerTick: Int;
  positionUpperTick: Int;
}): Dec {
  const one = new Dec(1);
  if (swapInAmount.lte(new Int(0)) || liquidityDepths.length === 0) return one;

  const inputSide: ZapInInputSide = swapSide;
  const fullOut = simulateSwapOverDepths({
    tokenInAmount: swapInAmount,
    inputSide,
    currentSqrtPrice,
    liquidityDepths,
  }).amountOut;
  if (fullOut.lte(new Int(0))) return one;

  const reducedOut = simulateSwapOverDepths({
    tokenInAmount: swapInAmount,
    inputSide,
    currentSqrtPrice,
    liquidityDepths: subtractLiquidityFromDepths({
      liquidityDepths,
      lowerTick: positionLowerTick,
      upperTick: positionUpperTick,
      liquidity: withdrawnLiquidity,
    }),
  }).amountOut;

  const factor = new Dec(reducedOut).quo(new Dec(fullOut));
  if (factor.gt(one)) return one;
  if (factor.lt(new Dec(0))) return new Dec(0);
  return factor;
}
