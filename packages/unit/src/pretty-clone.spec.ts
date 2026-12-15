import { CoinPretty, Dec, IntPretty, PricePretty, RatePretty } from "./index";

const fiat = { currency: "usd", symbol: "$", maxDecimals: 2, locale: "en-US" };
const coin = { coinDenom: "OSMO", coinMinimalDenom: "uosmo", coinDecimals: 6 };

it("clones formatted values without re-reading the original amount", () => {
  const amount = { toDec: jest.fn(() => new Dec("12.345678")) };
  const originals = [
    new IntPretty(amount),
    new PricePretty(fiat, amount),
    new RatePretty(amount),
    new CoinPretty(coin, amount),
  ];
  expect(amount.toDec).toHaveBeenCalledTimes(4);
  for (const original of originals) {
    const pretty = original.moveDecimalPointRight(1).trim(true);
    const before = pretty.toString();
    const copy = pretty.clone();
    expect(copy).toBeInstanceOf(original.constructor);
    expect(copy).not.toBe(pretty);
    expect(copy.toString()).toBe(before);
    expect(copy.options).toEqual(pretty.options);
    expect(copy.options).not.toBe(pretty.options);
    expect(copy.maxDecimals(0).ready(false).isReady).toBe(false);
    expect(pretty.isReady).toBe(true);
    expect(pretty.toString()).toBe(before);
  }
  expect(amount.toDec).toHaveBeenCalledTimes(4);
});

it("keeps formatter locale, precision and negative sign independent", () => {
  const price = new PricePretty(fiat, "-12345.678").shrink(false);
  expect(price.toString()).toBe("-$12,345.67");
  expect(price.locale("de-DE").toString()).toBe("-$12.345,67");
  expect(price.maxDecimals(1).toString()).toBe("-$12,345.6");
  expect(price.toString()).toBe("-$12,345.67");
  expect(() => price.locale("invalid_locale").toString()).toThrow(RangeError);
});
