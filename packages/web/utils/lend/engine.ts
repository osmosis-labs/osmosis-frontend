/**
 * Lending math for the Lend prototype. Pure functions over plain, serializable state,
 * so a contract-backed client can replace the simulated one without touching the UI.
 *
 * Amounts are whole tokens, rates are yearly fractions, times are unix seconds.
 * The contracts will use integer math; this file only has to agree with them on the rules.
 */

const YEAR_SECONDS = 31_536_000;
const DAY_SECONDS = 86_400;

/** Where every unit of borrower interest goes. */
export const INTEREST_SPLIT = {
  lenders: 0.8,
  backstop: 0.1,
  creator: 0.05,
  osmosis: 0.05,
} as const;

/** Above this share of a reserve in use, the rate climbs steeply to bring cash back. */
const STEEP_UTILIZATION = 0.95;
const RATE_MULTIPLIER_MIN = 0.1;
const RATE_MULTIPLIER_MAX = 10;

/** Actions must leave a position at or above this health; below 1 it can be liquidated. */
const MIN_HEALTH = 1.0001;
/** "Max" stops here, so a small price move does not liquidate a fresh position. */
const MAX_BUTTON_HEALTH = 1.05;

export const BACKSTOP_LOCK_SECONDS = 17 * DAY_SECONDS;

export interface LendAsset {
  symbol: string;
  coinMinimalDenom: string;
  /** Stable assets keep their price in the price-drop scenarios. */
  isStable: boolean;
  /** Share of the asset's value that counts towards borrowing. */
  collateralFactor: number;
  /** Debt counts as its value divided by this. */
  liabilityFactor: number;
  supplyCap: number;
  targetUtilization: number;
  maxUtilization: number;
  rate: { base: number; toTarget: number; toSteep: number; steep: number };
  /** How fast the rate multiplier drifts, per second and unit of utilization. */
  reactivity: number;
}

export interface LendPool {
  id: string;
  assets: LendAsset[];
  /** Below this, the creator's share of interest goes to the backstop. In USD. */
  minBackstop: number;
}

export interface Reserve {
  cash: number;
  supplyShares: number;
  supplyIndex: number;
  debtShares: number;
  debtIndex: number;
  rateMultiplier: number;
  credits: { backstop: number; creator: number; osmosis: number };
}

interface QueuedWithdrawal {
  shares: number;
  unlocksAt: number;
}

export interface PoolState {
  updatedAt: number;
  reserves: Record<string, Reserve>;
  /** First-loss deposits, held in USDC. */
  backstop: { deposited: number; shares: number };
}

export interface Position {
  supplyShares: Record<string, number>;
  debtShares: Record<string, number>;
  backstopShares: number;
  backstopQueue: QueuedWithdrawal[];
}

export interface LendState {
  wallet: Record<string, number>;
  pools: Record<string, PoolState>;
  positions: Record<string, Position>;
}

export type Prices = Record<string, number>;

export type MarketAction = "supply" | "withdraw" | "borrow" | "repay";
export type BackstopAction = "deposit" | "queue";

export type LendError =
  | "enterAmount"
  | "walletBalance"
  | "supplyCap"
  | "positionBalance"
  | "liquidity"
  | "noCollateral"
  | "health";

export type ActionResult =
  | { ok: true; state: LendState }
  | { ok: false; error: LendError };

export const EMPTY_POSITION: Position = {
  supplyShares: {},
  debtShares: {},
  backstopShares: 0,
  backstopQueue: [],
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/** Absorbs floating point dust when an amount equals its limit. */
const exceeds = (amount: number, limit: number) =>
  amount > limit + Math.max(1e-9, Math.abs(limit) * 1e-9);

// Reserves

export const getSupplied = (r: Reserve) => r.supplyShares * r.supplyIndex;
export const getBorrowed = (r: Reserve) => r.debtShares * r.debtIndex;

export function getUtilization(r: Reserve) {
  const supplied = getSupplied(r);
  return supplied > 0 ? clamp(getBorrowed(r) / supplied, 0, 1) : 0;
}

/** Yearly borrow rate at a given utilization. */
export function getBorrowRateAt(
  asset: LendAsset,
  utilization: number,
  multiplier = 1
) {
  const { base, toTarget, toSteep, steep } = asset.rate;
  const target = asset.targetUtilization;

  if (utilization <= target) {
    return multiplier * (base + (utilization / target) * toTarget);
  }
  if (utilization <= STEEP_UTILIZATION) {
    const progress = (utilization - target) / (STEEP_UTILIZATION - target);
    return multiplier * (base + toTarget + progress * toSteep);
  }
  const progress = (utilization - STEEP_UTILIZATION) / (1 - STEEP_UTILIZATION);
  return multiplier * (base + toTarget + toSteep) + progress * steep;
}

export const getBorrowRate = (asset: LendAsset, r: Reserve) =>
  getBorrowRateAt(asset, getUtilization(r), r.rateMultiplier);

export const getSupplyRate = (asset: LendAsset, r: Reserve) =>
  getBorrowRate(asset, r) * getUtilization(r) * INTEREST_SPLIT.lenders;

function accrueReserve(
  asset: LendAsset,
  r: Reserve,
  seconds: number,
  isBackstopLow: boolean
): Reserve {
  const interest =
    (getBorrowed(r) * getBorrowRate(asset, r) * seconds) / YEAR_SECONDS;
  const supplied = getSupplied(r);

  const creator = isBackstopLow ? 0 : interest * INTEREST_SPLIT.creator;
  const osmosis = interest * INTEREST_SPLIT.osmosis;
  const backstop =
    interest * (INTEREST_SPLIT.backstop + INTEREST_SPLIT.creator) - creator;
  const lenders = interest - creator - osmosis - backstop;

  return {
    ...r,
    debtIndex:
      r.debtShares > 0 ? r.debtIndex + interest / r.debtShares : r.debtIndex,
    supplyIndex:
      supplied > 0 ? r.supplyIndex + lenders / r.supplyShares : r.supplyIndex,
    rateMultiplier: clamp(
      r.rateMultiplier +
        seconds *
          (getUtilization(r) - asset.targetUtilization) *
          asset.reactivity,
      RATE_MULTIPLIER_MIN,
      RATE_MULTIPLIER_MAX
    ),
    credits: {
      backstop: r.credits.backstop + backstop,
      creator: r.credits.creator + creator,
      osmosis: r.credits.osmosis + osmosis,
    },
  };
}

/** Adds the interest earned since the pool's last update, in steps of a day at most. */
export function accruePool(
  pool: LendPool,
  state: PoolState,
  now: number,
  prices: Prices
): PoolState {
  let next = state;
  while (next.updatedAt < now) {
    const seconds = Math.min(DAY_SECONDS, now - next.updatedAt);
    const isBackstopLow = getBackstopValue(next, prices) < pool.minBackstop;
    const reserves = { ...next.reserves };
    for (const asset of pool.assets) {
      reserves[asset.symbol] = accrueReserve(
        asset,
        reserves[asset.symbol],
        seconds,
        isBackstopLow
      );
    }
    next = { ...next, reserves, updatedAt: next.updatedAt + seconds };
  }
  return next;
}

// Backstop

export function getBackstopValue(state: PoolState, prices: Prices) {
  return Object.entries(state.reserves).reduce(
    (sum, [symbol, r]) => sum + r.credits.backstop * (prices[symbol] ?? 0),
    state.backstop.deposited
  );
}

/** Yearly return for backstop depositors, from their share of interest. */
export function getBackstopRate(
  pool: LendPool,
  state: PoolState,
  prices: Prices
) {
  const value = getBackstopValue(state, prices);
  if (value <= 0) return 0;
  const yearlyInterest = pool.assets.reduce((sum, asset) => {
    const r = state.reserves[asset.symbol];
    return (
      sum + getBorrowed(r) * getBorrowRate(asset, r) * prices[asset.symbol]
    );
  }, 0);
  return (yearlyInterest * INTEREST_SPLIT.backstop) / value;
}

export const getBackstopShareValue = (
  state: PoolState,
  shares: number,
  prices: Prices
) =>
  state.backstop.shares > 0
    ? (shares / state.backstop.shares) * getBackstopValue(state, prices)
    : 0;

// Positions

export const getSuppliedBy = (p: Position, state: PoolState, symbol: string) =>
  (p.supplyShares[symbol] ?? 0) * state.reserves[symbol].supplyIndex;

export const getOwedBy = (p: Position, state: PoolState, symbol: string) =>
  (p.debtShares[symbol] ?? 0) * state.reserves[symbol].debtIndex;

export interface PositionSummary {
  supplied: number;
  borrowed: number;
  /** Collateral value after collateral factors. */
  borrowLimit: number;
  /** Debt value after liability factors. */
  weightedDebt: number;
  /** Below 1 the position can be liquidated. Undefined without debt. */
  health: number | undefined;
  /** Share of the borrow limit in use, 0 to 1 or above. */
  limitUsed: number;
  /**
   * How far the non-stable collateral can fall before liquidation, 0 to 1.
   * Undefined when no price fall alone would cause it.
   */
  priceBuffer: number | undefined;
  /** Yearly net return on supplied minus borrowed value. */
  netRate: number;
}

export function summarizePosition(
  pool: LendPool,
  state: PoolState,
  position: Position,
  prices: Prices
): PositionSummary {
  let supplied = 0;
  let borrowed = 0;
  let stableLimit = 0;
  let volatileLimit = 0;
  let weightedDebt = 0;
  let yearly = 0;

  for (const asset of pool.assets) {
    const price = prices[asset.symbol];
    const r = state.reserves[asset.symbol];
    const supply = getSuppliedBy(position, state, asset.symbol) * price;
    const debt = getOwedBy(position, state, asset.symbol) * price;

    supplied += supply;
    borrowed += debt;
    if (asset.isStable) stableLimit += supply * asset.collateralFactor;
    else volatileLimit += supply * asset.collateralFactor;
    weightedDebt += debt / asset.liabilityFactor;
    yearly += supply * getSupplyRate(asset, r) - debt * getBorrowRate(asset, r);
  }

  const borrowLimit = stableLimit + volatileLimit;
  const hasDebt = weightedDebt > 0;
  const buffer =
    volatileLimit > 0
      ? (borrowLimit - weightedDebt) / volatileLimit
      : undefined;
  const equity = supplied - borrowed;

  return {
    supplied,
    borrowed,
    borrowLimit,
    weightedDebt,
    health: hasDebt ? borrowLimit / weightedDebt : undefined,
    limitUsed: hasDebt ? (borrowLimit > 0 ? weightedDebt / borrowLimit : 1) : 0,
    priceBuffer:
      hasDebt && buffer !== undefined && buffer < 1
        ? Math.max(buffer, 0)
        : undefined,
    netRate: equity > 0 ? yearly / equity : 0,
  };
}

// Actions

const withShares = (
  shares: Record<string, number>,
  symbol: string,
  value: number
) => ({ ...shares, [symbol]: value > 1e-12 ? value : 0 });

/** The most an action can move right now, leaving a margin above liquidation. */
export function getMaxAmount(
  pool: LendPool,
  state: LendState,
  action: MarketAction,
  symbol: string,
  prices: Prices
): number {
  const asset = getAsset(pool, symbol);
  const poolState = state.pools[pool.id];
  const r = poolState.reserves[symbol];
  const position = state.positions[pool.id] ?? EMPTY_POSITION;
  const wallet = state.wallet[symbol] ?? 0;
  const price = prices[symbol];
  const { borrowLimit, weightedDebt } = summarizePosition(
    pool,
    poolState,
    position,
    prices
  );

  switch (action) {
    case "supply":
      return Math.max(Math.min(wallet, asset.supplyCap - getSupplied(r)), 0);
    case "repay":
      return Math.min(wallet, getOwedBy(position, poolState, symbol));
    case "withdraw": {
      const own = getSuppliedBy(position, poolState, symbol);
      const spare =
        weightedDebt > 0 && asset.collateralFactor > 0
          ? (borrowLimit - weightedDebt * MAX_BUTTON_HEALTH) /
            (price * asset.collateralFactor)
          : own;
      return Math.max(Math.min(own, r.cash, spare), 0);
    }
    case "borrow": {
      const byHealth =
        ((borrowLimit / MAX_BUTTON_HEALTH - weightedDebt) *
          asset.liabilityFactor) /
        price;
      const byUse = getSupplied(r) * asset.maxUtilization - getBorrowed(r);
      return Math.max(Math.min(byHealth, byUse, r.cash), 0);
    }
  }
}

/** Applies a market action, or says why it would fail. Expects accrued state. */
export function applyMarketAction(
  pool: LendPool,
  state: LendState,
  action: MarketAction,
  symbol: string,
  amount: number,
  prices: Prices
): ActionResult {
  if (!(amount > 0)) return { ok: false, error: "enterAmount" };

  const asset = getAsset(pool, symbol);
  const poolState = state.pools[pool.id];
  const r = poolState.reserves[symbol];
  const position = state.positions[pool.id] ?? EMPTY_POSITION;
  const wallet = state.wallet[symbol] ?? 0;

  const reserve = { ...r };
  const nextPosition = { ...position };
  let walletChange = amount;

  switch (action) {
    case "supply": {
      if (exceeds(amount, wallet)) return { ok: false, error: "walletBalance" };
      if (exceeds(getSupplied(r) + amount, asset.supplyCap))
        return { ok: false, error: "supplyCap" };
      const shares = amount / r.supplyIndex;
      reserve.supplyShares += shares;
      reserve.cash += amount;
      nextPosition.supplyShares = withShares(
        position.supplyShares,
        symbol,
        (position.supplyShares[symbol] ?? 0) + shares
      );
      walletChange = -amount;
      break;
    }
    case "withdraw": {
      if (exceeds(amount, getSuppliedBy(position, poolState, symbol)))
        return { ok: false, error: "positionBalance" };
      if (exceeds(amount, r.cash)) return { ok: false, error: "liquidity" };
      const owned = position.supplyShares[symbol] ?? 0;
      const shares = Math.min(amount / r.supplyIndex, owned);
      reserve.supplyShares -= shares;
      reserve.cash -= amount;
      nextPosition.supplyShares = withShares(
        position.supplyShares,
        symbol,
        owned - shares
      );
      break;
    }
    case "borrow": {
      const maxDebt = getSupplied(r) * asset.maxUtilization;
      if (
        exceeds(amount, r.cash) ||
        exceeds(getBorrowed(r) + amount, maxDebt)
      ) {
        return { ok: false, error: "liquidity" };
      }
      const shares = amount / r.debtIndex;
      reserve.debtShares += shares;
      reserve.cash -= amount;
      nextPosition.debtShares = withShares(
        position.debtShares,
        symbol,
        (position.debtShares[symbol] ?? 0) + shares
      );
      break;
    }
    case "repay": {
      if (exceeds(amount, wallet)) return { ok: false, error: "walletBalance" };
      if (exceeds(amount, getOwedBy(position, poolState, symbol)))
        return { ok: false, error: "positionBalance" };
      const owed = position.debtShares[symbol] ?? 0;
      const shares = Math.min(amount / r.debtIndex, owed);
      reserve.debtShares -= shares;
      reserve.cash += amount;
      nextPosition.debtShares = withShares(
        position.debtShares,
        symbol,
        owed - shares
      );
      walletChange = -amount;
      break;
    }
  }

  const nextPool: PoolState = {
    ...poolState,
    reserves: { ...poolState.reserves, [symbol]: reserve },
  };

  // Health is checked once, on the result, and only when the action can lower it.
  if (action === "borrow" || action === "withdraw") {
    const after = summarizePosition(pool, nextPool, nextPosition, prices);
    if (after.weightedDebt > 0 && after.borrowLimit === 0)
      return { ok: false, error: "noCollateral" };
    if (after.health !== undefined && after.health < MIN_HEALTH)
      return { ok: false, error: "health" };
  }

  return {
    ok: true,
    state: {
      wallet: {
        ...state.wallet,
        [symbol]: Math.max(wallet + walletChange, 0),
      },
      pools: { ...state.pools, [pool.id]: nextPool },
      positions: { ...state.positions, [pool.id]: nextPosition },
    },
  };
}

/** Deposits USDC in the backstop, or starts the waiting period to take it out. */
export function applyBackstopAction(
  pool: LendPool,
  state: LendState,
  action: BackstopAction,
  amount: number,
  prices: Prices
): ActionResult {
  if (!(amount > 0)) return { ok: false, error: "enterAmount" };

  const poolState = state.pools[pool.id];
  const position = state.positions[pool.id] ?? EMPTY_POSITION;
  const { backstop } = poolState;
  const value = getBackstopValue(poolState, prices);
  const shares = value > 0 ? (amount / value) * backstop.shares : amount;

  if (action === "deposit") {
    const wallet = state.wallet.USDC ?? 0;
    if (exceeds(amount, wallet)) return { ok: false, error: "walletBalance" };
    return {
      ok: true,
      state: {
        wallet: { ...state.wallet, USDC: Math.max(wallet - amount, 0) },
        pools: {
          ...state.pools,
          [pool.id]: {
            ...poolState,
            backstop: {
              deposited: backstop.deposited + amount,
              shares: backstop.shares + shares,
            },
          },
        },
        positions: {
          ...state.positions,
          [pool.id]: {
            ...position,
            backstopShares: position.backstopShares + shares,
          },
        },
      },
    };
  }

  if (exceeds(shares, position.backstopShares))
    return { ok: false, error: "positionBalance" };
  const queued = Math.min(shares, position.backstopShares);
  return {
    ok: true,
    state: {
      ...state,
      positions: {
        ...state.positions,
        [pool.id]: {
          ...position,
          backstopShares: position.backstopShares - queued,
          backstopQueue: [
            ...position.backstopQueue,
            {
              shares: queued,
              unlocksAt: poolState.updatedAt + BACKSTOP_LOCK_SECONDS,
            },
          ],
        },
      },
    },
  };
}

/** Pays out a queued withdrawal once unlocked, or puts it back to work before that. */
export function settleQueuedWithdrawal(
  pool: LendPool,
  state: LendState,
  index: number,
  prices: Prices
): LendState {
  const poolState = state.pools[pool.id];
  const position = state.positions[pool.id] ?? EMPTY_POSITION;
  const entry = position.backstopQueue[index];
  if (!entry) return state;

  const backstopQueue = position.backstopQueue.filter((_, i) => i !== index);
  if (entry.unlocksAt > poolState.updatedAt) {
    return {
      ...state,
      positions: {
        ...state.positions,
        [pool.id]: {
          ...position,
          backstopQueue,
          backstopShares: position.backstopShares + entry.shares,
        },
      },
    };
  }

  // Interest credits are paid out in USDC by the interest auctions; until those exist
  // the prototype pays from deposits and never more than they hold.
  const payout = Math.min(
    getBackstopShareValue(poolState, entry.shares, prices),
    poolState.backstop.deposited
  );
  return {
    wallet: { ...state.wallet, USDC: (state.wallet.USDC ?? 0) + payout },
    pools: {
      ...state.pools,
      [pool.id]: {
        ...poolState,
        backstop: {
          deposited: poolState.backstop.deposited - payout,
          shares: poolState.backstop.shares - entry.shares,
        },
      },
    },
    positions: {
      ...state.positions,
      [pool.id]: { ...position, backstopQueue },
    },
  };
}

export function getAsset(pool: LendPool, symbol: string): LendAsset {
  const asset = pool.assets.find((a) => a.symbol === symbol);
  if (!asset) throw new Error(`${symbol} is not in lending pool ${pool.id}`);
  return asset;
}
