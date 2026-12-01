import type { MappedLimitOrder } from "@osmosis-labs/server";

import { mergeClosedOrders } from "../use-closed-orders";

const order = (id: number, status: MappedLimitOrder["status"]) =>
  ({
    orderbookAddress: "osmo1book",
    order_id: id,
    owner: "osmo1me",
    status,
  }) as MappedLimitOrder;

describe("mergeClosedOrders", () => {
  const mark = (id: number, at: number) => ({
    [`osmo1book-${id}-osmo1me`]: {
      order: order(id, "open"),
      status: "cancelled" as const,
      at,
    },
  });

  it("keeps a just-cancelled order listed until the indexer returns it", () => {
    // gone from the open orders and not yet in history
    const gap = mergeClosedOrders([order(2, "open")], mark(1, 1000), "osmo1me");
    expect(gap.orders.map((o) => [o.order_id, o.status])).toEqual([
      [1, "cancelled"],
      [2, "open"],
    ]);
    // another wallet connected: its list never shows this wallet's marks
    const otherWallet = mergeClosedOrders([], mark(1, 1000), "osmo1other");
    expect(otherWallet.orders).toHaveLength(0);
    // history has it: the real record wins and the mark settles
    const caughtUp = mergeClosedOrders(
      [order(1, "cancelled")],
      mark(1, 1000),
      "osmo1me"
    );
    expect(caughtUp.orders).toHaveLength(1);
    expect(caughtUp.settled).toEqual(["osmo1book-1-osmo1me"]);
  });
});
