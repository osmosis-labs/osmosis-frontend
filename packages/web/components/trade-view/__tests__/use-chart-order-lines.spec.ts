import { Dec } from "@osmosis-labs/unit";

import { orderToChartPriceLine } from "../use-chart-order-lines";

const order = (over: object) =>
  ({
    baseAsset: { symbol: "HASH", decimals: 9 },
    orderbookAddress: "osmo1book",
    tick_id: -49000000,
    order_id: 7,
    order_direction: "ask",
    price: new Dec("0.006"),
    ...over,
  }) as any;

describe("orderToChartPriceLine", () => {
  it("converts the quote-per-base price to USD, keyed by the order", () => {
    expect(orderToChartPriceLine(order({}), new Dec("0.999"))).toEqual({
      id: "osmo1book--49000000-7",
      price: 0.005994,
      side: "ask",
    });
  });

  it("skips an order without base metadata", () => {
    expect(
      orderToChartPriceLine(order({ baseAsset: undefined }), new Dec(1))
    ).toBeUndefined();
  });
});
