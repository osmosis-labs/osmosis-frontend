import { create } from "zustand";
import { combine, persist } from "zustand/middleware";

import type { LendState } from "~/utils/lend/engine";
import { createLendState } from "~/utils/lend/markets";

const createDemo = () => ({
  lend: createLendState(Math.floor(Date.now() / 1000)),
  /** Added to the real clock, so weeks of interest can be seen at once. */
  skippedDays: 0,
  /** Fall applied to the price of every non-stable asset, 0 to 1. */
  priceDrop: 0,
});

/** The Lend prototype's simulated balances, kept in this browser only. */
export const useLendDemoStore = create(
  persist(
    combine(createDemo(), (set) => ({
      setLend: (lend: LendState) => set({ lend }),
      skipDays: (days: number) =>
        set((state) => ({ skippedDays: state.skippedDays + days })),
      setPriceDrop: (priceDrop: number) => set({ priceDrop }),
      reset: () => set(createDemo()),
    })),
    { name: "lend-demo", version: 1 }
  )
);
