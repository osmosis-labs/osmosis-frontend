import type { MappedLimitOrder } from "@osmosis-labs/server";
import { useEffect, useMemo } from "react";
import { create } from "zustand";

type ClosedStatus = "cancelled" | "fullyClaimed";

interface ClosedMark {
  order: MappedLimitOrder;
  status: ClosedStatus;
  /** Epoch ms when the close was confirmed. */
  at: number;
}

/**
 * How long a confirmed close is carried on its own. The order leaves the open
 * orders as soon as the chain has it, but the closed orders come from an indexer
 * that trails by a few blocks; this covers that gap without keeping a phantom
 * row if the indexer never returns the order.
 */
const CLOSED_ORDER_TTL_MS = 2 * 60 * 1000;

const orderKey = ({
  orderbookAddress,
  order_id,
  owner,
}: Pick<MappedLimitOrder, "orderbookAddress" | "order_id" | "owner">) =>
  `${orderbookAddress}-${order_id}-${owner}`;

const isClosed = (o: MappedLimitOrder) =>
  o.status === "cancelled" || o.status === "fullyClaimed";

export const useClosedOrdersStore = create<{
  marks: Record<string, ClosedMark>;
  markClosed: (orders: MappedLimitOrder[], status: ClosedStatus) => void;
  prune: (keys: string[]) => void;
}>((set) => ({
  marks: {},
  markClosed: (orders, status) =>
    set((s) => {
      const at = Date.now();
      const marks = { ...s.marks };
      orders.forEach((order) => {
        marks[orderKey(order)] = { order, status, at };
      });
      return { marks };
    }),
  prune: (keys) =>
    set((s) => {
      const marks = { ...s.marks };
      keys.forEach((k) => delete marks[k]);
      return { marks };
    }),
}));

export type ClosedOrdersSort = {
  keyPath: "placedAt" | "lastActivity";
  direction: "asc" | "desc";
};

/** Inserts `row` where the list's sort would place it. */
function insertSorted(
  list: MappedLimitOrder[],
  row: MappedLimitOrder,
  sort: ClosedOrdersSort | undefined
) {
  const desc = sort?.direction !== "asc";
  // A just-closed order has the newest activity of all.
  if (!sort || sort.keyPath === "lastActivity") {
    if (desc) list.unshift(row);
    else list.push(row);
    return;
  }
  const i = list.findIndex((o) =>
    desc ? o.placed_at < row.placed_at : o.placed_at > row.placed_at
  );
  if (i < 0) list.push(row);
  else list.splice(i, 0, row);
}

/**
 * Keeps orders the user just cancelled or claimed in the list. The open orders
 * drop them at once but the indexer lists them as closed a few blocks later, so
 * without this they vanish and reappear. Pure; exported for the test.
 *
 * - Only `owner`'s marks apply, so switching wallets never shows another
 *   wallet's rows.
 * - Missing from `orders`: re-added as closed where `sort` places it.
 * - Listed as closed: the real record wins, and its key is returned in `settled`.
 */
export function mergeClosedOrders(
  orders: MappedLimitOrder[],
  marks: Record<string, ClosedMark>,
  owner: string,
  sort?: ClosedOrdersSort
): { orders: MappedLimitOrder[]; settled: string[] } {
  const listed = new Map(orders.map((o) => [orderKey(o), o]));
  const settled: string[] = [];
  const missing: MappedLimitOrder[] = [];
  for (const [key, { order, status, at }] of Object.entries(marks)) {
    if (!owner || order.owner !== owner) continue;
    const real = listed.get(key);
    if (real && isClosed(real)) {
      settled.push(key);
    } else if (!real) {
      missing.push({
        ...order,
        status,
        cancelled_at:
          status === "cancelled"
            ? (order.cancelled_at ?? Math.floor(at / 1000))
            : order.cancelled_at,
      });
    }
  }
  if (!missing.length) return { orders, settled };
  const merged = [...orders];
  missing.forEach((row) => insertSorted(merged, row, sort));
  return { orders: merged, settled };
}

/** `orders` with `owner`'s just-closed orders carried until the indexer lists them. */
export function useOrdersWithClosed(
  orders: MappedLimitOrder[],
  owner: string,
  sort?: ClosedOrdersSort
) {
  const marks = useClosedOrdersStore((s) => s.marks);
  const prune = useClosedOrdersStore((s) => s.prune);
  const { keyPath, direction } = sort ?? {};
  const { orders: merged, settled } = useMemo(
    () =>
      mergeClosedOrders(
        orders,
        marks,
        owner,
        keyPath && direction ? { keyPath, direction } : undefined
      ),
    [orders, marks, owner, keyPath, direction]
  );
  useEffect(() => {
    const now = Date.now();
    const expired = Object.entries(marks)
      .filter(([, m]) => now - m.at > CLOSED_ORDER_TTL_MS)
      .map(([key]) => key);
    const drop = [...settled, ...expired];
    if (drop.length > 0) prune(drop);
  }, [marks, settled, prune]);
  return merged;
}
