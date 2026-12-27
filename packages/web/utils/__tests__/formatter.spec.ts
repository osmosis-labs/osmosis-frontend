import { DEFAULT_VS_CURRENCY } from "@osmosis-labs/server";
import { CoinPretty, Dec, PricePretty, RatePretty } from "@osmosis-labs/unit";
import cases from "jest-in-case";

import {
  compressZeros,
  formatCoinBalance,
  formatFiatPrice,
  formatPretty,
} from "../formatter";

describe("compressZeros function", () => {
  it("should not compress zeros with and handle the absence of currency symbol", () => {
    expect(compressZeros("123.00", false)).toEqual({
      currencySign: undefined,
      significantDigits: "123",
      zeros: 0,
      decimalDigits: "00",
    });
  });

  it("should not compress zeros even if there is a currency symbol", () => {
    expect(compressZeros("$0.00", true)).toEqual({
      currencySign: "$",
      significantDigits: "0",
      zeros: 0,
      decimalDigits: "00",
    });
  });

  it("should correctly handle significant digits with leading zeros", () => {
    expect(compressZeros("$001.2300", true)).toEqual({
      currencySign: "$",
      significantDigits: "001",
      zeros: 0,
      decimalDigits: "2300",
    });
  });

  it("should return original value if there are no zeros to compress", () => {
    expect(compressZeros("$123.45", true)).toEqual({
      currencySign: "$",
      significantDigits: "123",
      zeros: 0,
      decimalDigits: "45",
    });
  });

  it("should correctly handle cases with only leading zeros less than the default threshold", () => {
    expect(compressZeros("$00.005", true)).toEqual({
      currencySign: "$",
      significantDigits: "00",
      zeros: 0,
      decimalDigits: "005",
    });
  });

  it("should handle cases with no decimal part", () => {
    expect(compressZeros("$123", true)).toEqual({
      currencySign: "$",
      significantDigits: "123",
    });
  });

  it("should handle cases with no significant digits", () => {
    expect(compressZeros("$0.00", true)).toEqual({
      currencySign: "$",
      significantDigits: "0",
      zeros: 0,
      decimalDigits: "00",
    });
  });
  it("should compress zeros with the default threshold", () => {
    expect(compressZeros("$0.00000029183", true)).toEqual({
      currencySign: "$",
      significantDigits: "0",
      zeros: 6,
      decimalDigits: "29183",
    });
  });
  it("should not compress zeros with a different threshold", () => {
    expect(compressZeros("$1.000000323", true, 8)).toEqual({
      currencySign: "$",
      significantDigits: "1",
      zeros: 0,
      decimalDigits: "000000323",
    });
  });
  it("should compress zeros with a different threshold", () => {
    expect(compressZeros("$1.00000000323", true, 5)).toEqual({
      currencySign: "$",
      significantDigits: "1",
      zeros: 8,
      decimalDigits: "323",
    });
  });
});

cases(
  "formatFiatPrice",
  ({ input, output, maxDecimals }) => {
    const inputPrice = new PricePretty(DEFAULT_VS_CURRENCY, new Dec(input));
    expect(formatFiatPrice(inputPrice, maxDecimals)).toEqual(output);
  },
  [
    {
      name: "Standard formatting",
      input: "1.24",
      output: "$1.24",
    },
    {
      name: "1c Value",
      input: "0.01",
      output: "$0.01",
    },
    {
      name: "Sub 1c value",
      input: "0.001",
      output: "<$0.01",
    },
    {
      name: "Large value with too many decimals",
      input: "12345.12345",
      output: "$12,345.12",
      maxDecimals: 2,
    },
    {
      name: "Large value with too few decimals",
      input: "12345.1",
      output: "$12,345.10",
      maxDecimals: 2,
    },
    {
      name: "Extremely small value",
      input: "0.000000000012",
      output: "<$0.01",
    },
  ]
);

describe("formatCoinBalance", () => {
  const osmo = {
    coinDenom: "OSMO",
    coinMinimalDenom: "uosmo",
    coinDecimals: 6,
  };
  const coin = (uosmo: string) => new CoinPretty(osmo, new Dec(uosmo));

  it("shows 4 significant figures below 1,000", () => {
    expect(formatCoinBalance(coin("15127845"))).toBe("15.13 OSMO");
    expect(formatCoinBalance(coin("210000"))).toBe("0.21 OSMO");
    expect(formatCoinBalance(coin("342000000"))).toBe("342 OSMO");
    expect(formatCoinBalance(coin("999940000"))).toBe("999.9 OSMO");
  });

  it("keeps tiny balances instead of rounding them to zero", () => {
    expect(formatCoinBalance(coin("2345"))).toBe("0.002345 OSMO");
  });

  it("shows whole numbers from 1,000 up", () => {
    expect(formatCoinBalance(coin("1087900000"))).toBe("1,088 OSMO");
    expect(formatCoinBalance(coin("4293777120000"))).toBe("4,293,777 OSMO");
  });

  it("shows zero", () => {
    expect(formatCoinBalance(coin("0"))).toBe("0 OSMO");
  });
});

describe("formatPretty", () => {
  it("keeps standard and compact currency options separate", () => {
    const price = new PricePretty(DEFAULT_VS_CURRENCY, "12345.6789");
    const display = jest.spyOn(price, "toString");
    expect(formatPretty(price, { notation: "standard" })).toBe("$12,300");
    expect(formatPretty(price, { notation: "compact" })).toBe("$12.3K");
    expect(formatPretty(price, { notation: "standard" })).toBe("$12,300");
    expect(display).not.toHaveBeenCalled();
  });

  it("uses scientific notation only for numeric display strings", () => {
    expect(formatPretty(new Dec("0.000000000000001"))).toBe("1.00*10^-15");
    expect(formatPretty(new Dec("100000000000000"))).toBe("1.00*10^14");
    expect(
      formatPretty(new PricePretty(DEFAULT_VS_CURRENCY, "100000000000000"))
    ).toBe("$100T");
    expect(
      formatPretty(new RatePretty("0.001").symbol(""), {
        scientificMagnitudeThreshold: 1,
      })
    ).toBe("1.00*10^-1");
  });

  it.each([
    ["0", "0%"],
    ["-0.000001", "0%"],
    ["0.000099", "0%"],
    ["0.0001", "0.01%"],
    ["-0.123456", "-12.34%"],
    ["0.29", "29%"],
  ])("truncates rate %s before rounding", (value, expected) => {
    expect(
      formatPretty(new RatePretty(value), {
        notation: "standard",
        maximumSignificantDigits: 6,
      })
    ).toBe(expected);
  });
});
