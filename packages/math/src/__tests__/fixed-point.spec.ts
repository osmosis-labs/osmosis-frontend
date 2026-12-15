import { Dec, Int } from "@osmosis-labs/unit";

import { BigDec } from "../big-dec";
import {
  maxSpotPrice,
  maxTick,
  minSpotPrice,
  minTick,
} from "../pool/concentrated/const";
import { tickToPrice } from "../pool/concentrated/tick";
import { approxRoot, approxSqrt } from "../utils";

// Reference the original BigDec power and arithmetic path independently of the lookup table.
function referencePrice(tick: Int) {
  const distance = new Int(9_000_000);
  const exponent = tick.div(distance);
  const increment = exponent.sub(new Int(tick.isNegative() ? 7 : 6));
  const ten = new BigDec(10);
  return new Dec(
    ten
      .pow(exponent)
      .add(new BigDec(tick.mod(distance)).mul(ten.pow(increment)))
      .toString()
  );
}

it("matches tick prices and Newton roots across decades and seeded random ticks", () => {
  const ticks = [minTick, maxTick, new Int(0)];
  for (let i = -12; i <= 38; i++) {
    for (const offset of [-1, 0, 1]) {
      const tick = new Int(i * 9_000_000 + offset);
      if (tick.gte(minTick) && tick.lte(maxTick)) ticks.push(tick);
    }
  }
  let seed = 1;
  for (let i = 0; i < 256; i++) {
    seed = (seed * 16807) % 2147483647;
    ticks.push(new Int((seed % 450000001) - 108000000));
  }
  for (const tick of ticks) {
    const price = tickToPrice(tick);
    expect(price).toEqual(referencePrice(tick));
    expect(approxSqrt(price)).toEqual(approxRoot(price, 2));
  }
});

it("retains signed roots, custom iteration limits and rounding near one", () => {
  expect(approxSqrt(minSpotPrice)).toEqual(new Dec("0.000001"));
  expect(approxSqrt(maxSpotPrice)).toEqual(new Dec("1e19"));
  for (const value of [
    "0",
    "1e-18",
    "-2",
    "0.999999999999999999",
    "1.000000000000000001",
    "1.000000000000000005",
    "2",
    "3",
    "1e59",
  ]) {
    const dec = new Dec(value);
    for (const limit of [0, 1, 3, 300])
      expect(approxSqrt(dec, limit)).toEqual(approxRoot(dec, 2, limit));
  }
  expect(() => approxSqrt(new Dec("1e60"))).toThrow("Integer out of range");
});

it("converts 36-place decimals toward zero and checks the Dec range", () => {
  for (const sign of ["", "-"]) {
    const d = new Dec(sign + "123.000000000000000001");
    expect(new BigDec(d, 7).toDec()).toEqual(d);
    expect(
      new BigDec(sign + "123.000000000000000001999999999999999999").toDec()
    ).toEqual(d);
    expect(new BigDec(sign + "1e-36").toDec()).toEqual(new Dec(0));
  }
  expect(() => new BigDec("1e78").toDec()).toThrow("Integer out of range");
});
