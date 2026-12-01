import { Dec } from "@osmosis-labs/unit";

import { orderToChartPriceLine } from "../use-chart-order-lines";

const labels = { buy: "Buy", sell: "Sell" };
const baseAsset = {
  symbol: "HASH",
  coinMinimalDenom: "factory/osmo1abc/hash",
  decimals: 9,
};

const order = (over: object) =>
  ({
    baseAsset,
    order_direction: "ask",
    placed_quantity: 31_300_000_000_000,
    output: new Dec(1),
    price: new Dec("0.006"),
    ...over,
  }) as any;

describe("orderToChartPriceLine", () => {
  it("converts the quote-per-base price to USD and sizes the base with its own decimals", () => {
    const line = orderToChartPriceLine(order({}), new Dec("0.999"), labels);
    expect(line).toEqual({
      price: 0.005994,
      text: "Sell 31,300 HASH",
      side: "ask",
    });
  });

  it("sizes a bid by the base it buys and skips orders without base metadata", () => {
    const bid = order({
      order_direction: "bid",
      output: new Dec(31_300_000_000_000),
    });
    expect(orderToChartPriceLine(bid, new Dec(1), labels)?.text).toBe(
      "Buy 31,300 HASH"
    );
    expect(
      orderToChartPriceLine(order({ baseAsset: undefined }), new Dec(1), labels)
    ).toBeUndefined();
  });
});
