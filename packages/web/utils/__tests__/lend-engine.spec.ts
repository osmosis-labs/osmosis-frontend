import {
  accruePool,
  applyBackstopAction,
  applyMarketAction,
  BACKSTOP_LOCK_SECONDS,
  getBackstopShareValue,
  getBorrowed,
  getBorrowRate,
  getBorrowRateAt,
  getMaxAmount,
  getOwedBy,
  getSupplied,
  getSupplyRate,
  getUtilization,
  LendPool,
  LendState,
  MarketAction,
  PoolState,
  settleQueuedWithdrawal,
  summarizePosition,
} from "../lend/engine";
import { createLendState, LEND_POOLS } from "../lend/markets";

const NOW = 1_800_000_000;
const DAY = 86_400;
const prices = { USDC: 1, USDT: 1, BTC: 60_000, ATOM: 2, OSMO: 0.02 };
const pool = LEND_POOLS[0];
const [usdc, btc] = pool.assets;

function act(
  state: LendState,
  action: MarketAction,
  symbol: string,
  amount: number,
  at = prices
) {
  const result = applyMarketAction(pool, state, action, symbol, amount, at);
  if (!result.ok) throw new Error(result.error);
  return result.state;
}

const errorOf = (
  state: LendState,
  action: MarketAction,
  symbol: string,
  amount: number
) => {
  const result = applyMarketAction(pool, state, action, symbol, amount, prices);
  return result.ok ? undefined : result.error;
};

const advance = (
  target: LendPool,
  state: LendState,
  seconds: number
): LendState => ({
  ...state,
  pools: {
    ...state.pools,
    [target.id]: accruePool(
      target,
      state.pools[target.id],
      state.pools[target.id].updatedAt + seconds,
      prices
    ),
  },
});

/** Cash plus debt must cover lenders and every unpaid share of interest. */
const surplus = (state: PoolState, symbol: string) => {
  const r = state.reserves[symbol];
  const { backstop, creator, osmosis } = r.credits;
  return (
    r.cash + getBorrowed(r) - getSupplied(r) - backstop - creator - osmosis
  );
};

describe("lend interest", () => {
  it("raises the borrow rate with utilization, without jumps", () => {
    let previous = 0;
    for (let u = 0; u <= 1; u += 0.001) {
      const rate = getBorrowRateAt(usdc, u);
      expect(rate).toBeGreaterThan(previous);
      expect(rate - previous).toBeLessThan(0.03);
      previous = rate;
    }
  });

  it("splits interest 80/10/5/5", () => {
    const before = createLendState(NOW).pools.bitcoin;
    const after = accruePool(pool, before, NOW + 30 * DAY, prices);
    const interest =
      getBorrowed(after.reserves.USDC) - getBorrowed(before.reserves.USDC);
    const lenders =
      getSupplied(after.reserves.USDC) - getSupplied(before.reserves.USDC);
    const { backstop, creator, osmosis } = after.reserves.USDC.credits;

    expect(interest).toBeGreaterThan(0);
    expect(lenders / interest).toBeCloseTo(0.8, 6);
    expect(backstop / interest).toBeCloseTo(0.1, 6);
    expect(creator / interest).toBeCloseTo(0.05, 6);
    expect(osmosis / interest).toBeCloseTo(0.05, 6);
  });

  it("sends the creator share to the backstop while it is underfunded", () => {
    const stablePool = LEND_POOLS[2];
    const before = createLendState(NOW).pools.stablecoins;
    expect(before.backstop.deposited).toBeLessThan(stablePool.minBackstop);

    const after = accruePool(stablePool, before, NOW + DAY, prices);
    const { backstop, creator, osmosis } = after.reserves.USDC.credits;
    expect(creator).toBe(0);
    expect(backstop / osmosis).toBeCloseTo(3, 6);
  });

  it("moves the rate multiplier towards the target utilization", () => {
    const before = createLendState(NOW).pools.bitcoin;
    const after = accruePool(pool, before, NOW + 7 * DAY, prices);
    expect(getUtilization(before.reserves.USDC)).toBeGreaterThan(
      usdc.targetUtilization
    );
    expect(after.reserves.USDC.rateMultiplier).toBeGreaterThan(1);
    expect(after.reserves.BTC.rateMultiplier).toBeLessThan(1);
  });

  it("pays lenders less than borrowers pay", () => {
    const r = createLendState(NOW).pools.bitcoin.reserves.USDC;
    expect(getSupplyRate(usdc, r)).toBeCloseTo(
      getBorrowRate(usdc, r) * getUtilization(r) * 0.8,
      12
    );
  });
});

describe("lend actions", () => {
  it("round-trips supply, borrow, repay and withdraw", () => {
    const start = createLendState(NOW);
    let state = act(start, "supply", "BTC", 0.1);
    state = act(state, "borrow", "USDC", 2_000);
    expect(state.wallet.USDC).toBeCloseTo(7_000, 6);
    state = act(state, "repay", "USDC", 2_000);
    state = act(state, "withdraw", "BTC", 0.1);

    expect(state.wallet.BTC).toBeCloseTo(start.wallet.BTC, 9);
    expect(state.wallet.USDC).toBeCloseTo(start.wallet.USDC, 6);
    expect(state.positions.bitcoin.supplyShares.BTC).toBe(0);
    expect(state.positions.bitcoin.debtShares.USDC).toBe(0);
  });

  it("explains why an action fails", () => {
    const start = createLendState(NOW);
    expect(errorOf(start, "supply", "USDC", 0)).toBe("enterAmount");
    expect(errorOf(start, "supply", "USDC", Number.NaN)).toBe("enterAmount");
    expect(errorOf(start, "supply", "USDC", 5_001)).toBe("walletBalance");
    expect(errorOf(start, "withdraw", "USDC", 1)).toBe("positionBalance");
    expect(errorOf(start, "borrow", "USDC", 100)).toBe("noCollateral");
    expect(errorOf(start, "borrow", "USDC", 50_000)).toBe("liquidity");
    expect(errorOf(start, "repay", "USDC", 1)).toBe("positionBalance");

    const rich = { ...start, wallet: { ...start.wallet, BTC: 5 } };
    expect(errorOf(rich, "supply", "BTC", 1)).toBe("supplyCap");

    const supplied = act(start, "supply", "BTC", 0.1);
    expect(errorOf(supplied, "borrow", "USDC", 4_400)).toBe("health");
  });

  it("accepts every max amount and keeps a margin above liquidation", () => {
    let state = act(createLendState(NOW), "supply", "BTC", 0.1);
    const max = getMaxAmount(pool, state, "borrow", "USDC", prices);
    state = act(state, "borrow", "USDC", max);

    const summary = summarizePosition(
      pool,
      state.pools.bitcoin,
      state.positions.bitcoin,
      prices
    );
    expect(summary.health).toBeCloseTo(1.05, 6);
    expect(getMaxAmount(pool, state, "withdraw", "BTC", prices)).toBeCloseTo(
      0,
      9
    );

    state = act(
      state,
      "repay",
      "USDC",
      getMaxAmount(pool, state, "repay", "USDC", prices)
    );
    expect(
      getOwedBy(state.positions.bitcoin, state.pools.bitcoin, "USDC")
    ).toBeCloseTo(0, 9);
    act(
      state,
      "withdraw",
      "BTC",
      getMaxAmount(pool, state, "withdraw", "BTC", prices)
    );
  });

  it("predicts the price fall that leads to liquidation", () => {
    let state = act(createLendState(NOW), "supply", "BTC", 0.1);
    state = act(state, "borrow", "USDC", 2_500);
    const at = (btcPrice: number) =>
      summarizePosition(pool, state.pools.bitcoin, state.positions.bitcoin, {
        ...prices,
        BTC: btcPrice,
      });

    const buffer = at(prices.BTC).priceBuffer!;
    expect(buffer).toBeGreaterThan(0);
    expect(at(prices.BTC * (1 - buffer)).health).toBeCloseTo(1, 6);
    expect(at(prices.BTC * (1 - buffer - 0.01)).health).toBeLessThan(1);
    expect(btc.isStable).toBe(false);
  });
});

describe("lend backstop", () => {
  it("earns interest, then pays out only after the waiting period", () => {
    const deposit = applyBackstopAction(
      pool,
      createLendState(NOW),
      "deposit",
      1_000,
      prices
    );
    if (!deposit.ok) throw new Error(deposit.error);
    let state = advance(pool, deposit.state, 90 * DAY);

    const { backstopShares } = state.positions.bitcoin;
    const value = getBackstopShareValue(
      state.pools.bitcoin,
      backstopShares,
      prices
    );
    expect(value).toBeGreaterThan(1_000);

    const queue = applyBackstopAction(pool, state, "queue", value, prices);
    if (!queue.ok) throw new Error(queue.error);
    state = queue.state;
    expect(state.positions.bitcoin.backstopShares).toBeCloseTo(0, 6);

    // Too early: the deposit goes back to work and nothing is paid.
    const cancelled = settleQueuedWithdrawal(pool, state, 0, prices);
    expect(cancelled.wallet.USDC).toBe(state.wallet.USDC);
    expect(cancelled.positions.bitcoin.backstopShares).toBeCloseTo(
      backstopShares,
      6
    );

    state = advance(pool, state, BACKSTOP_LOCK_SECONDS);
    const paid = settleQueuedWithdrawal(pool, state, 0, prices);
    expect(paid.wallet.USDC).toBeGreaterThan(state.wallet.USDC + 1_000);
    expect(paid.positions.bitcoin.backstopQueue).toHaveLength(0);
  });
});

describe("lend solvency", () => {
  it("never owes more than it holds, over random activity in every pool", () => {
    // Small deterministic generator, so a failure can be replayed.
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const actions: MarketAction[] = ["supply", "withdraw", "borrow", "repay"];
    let applied = 0;

    for (const target of LEND_POOLS) {
      let state = createLendState(NOW);
      for (let i = 0; i < 1_500; i++) {
        state = advance(target, state, Math.floor(random() * 3 * DAY));
        const { symbol } =
          target.assets[Math.floor(random() * target.assets.length)];
        const action = actions[Math.floor(random() * actions.length)];
        const max = getMaxAmount(target, state, action, symbol, prices);
        const result = applyMarketAction(
          target,
          state,
          action,
          symbol,
          max * random(),
          prices
        );
        if (result.ok) {
          state = result.state;
          applied++;
        }
        for (const asset of target.assets) {
          const r = state.pools[target.id].reserves[asset.symbol];
          expect(r.cash).toBeGreaterThanOrEqual(-1e-6);
          expect(
            Math.abs(surplus(state.pools[target.id], asset.symbol))
          ).toBeLessThan(1e-3);
        }
      }
    }
    expect(applied).toBeGreaterThan(1_000);
  });
});
