import type { LendAsset, LendPool, LendState, Reserve } from "./engine";

/**
 * Pools, risk settings and starting balances of the Lend prototype. None of this is on
 * chain: sizes are invented, and kept small to match what the DEX could liquidate.
 */

type Risk = Omit<LendAsset, "symbol" | "coinMinimalDenom" | "isStable">;

const ASSETS = {
  USDC: {
    symbol: "USDC",
    coinMinimalDenom:
      "factory/osmo147h5x9pcj7lm0cttlaefx6sqq5vdfnmwfcqxkmjd7exqm9gc7grqhr75m0/alloyed/allUSDC",
    isStable: true,
  },
  USDT: {
    symbol: "USDT",
    coinMinimalDenom:
      "factory/osmo1em6xs47hd82806f5cxgyufguxrrc7l0aqx7nzzptjuqgswczk8csavdxek/alloyed/allUSDT",
    isStable: true,
  },
  BTC: {
    symbol: "BTC",
    coinMinimalDenom:
      "factory/osmo1z6r6qdknhgsc0zeracktgpcxf43j6sekq07nw8sxduc9lg0qjjlqfu25e3/alloyed/allBTC",
    isStable: false,
  },
  ATOM: {
    symbol: "ATOM",
    coinMinimalDenom:
      "ibc/27394FB092D2ECCD56123C74F36E4C1F926001CEADA9CA97EA622B25F41E5EB2",
    isStable: false,
  },
  OSMO: { symbol: "OSMO", coinMinimalDenom: "uosmo", isStable: false },
} as const;

const STABLE_RATE = { base: 0.01, toTarget: 0.05, toSteep: 0.2, steep: 1 };
const VOLATILE_RATE = { base: 0.005, toTarget: 0.04, toSteep: 0.3, steep: 1.5 };

const stable = (supplyCap: number, factor = 0.9): Risk => ({
  collateralFactor: factor,
  liabilityFactor: 0.95,
  supplyCap,
  targetUtilization: 0.8,
  maxUtilization: 0.95,
  rate: STABLE_RATE,
  reactivity: 0.0000002,
});

const volatile = (supplyCap: number, collateralFactor: number): Risk => ({
  collateralFactor,
  liabilityFactor: 0.8,
  supplyCap,
  targetUtilization: 0.5,
  maxUtilization: 0.8,
  rate: VOLATILE_RATE,
  reactivity: 0.0000002,
});

export const LEND_POOLS: LendPool[] = [
  {
    id: "bitcoin",
    minBackstop: 5_000,
    assets: [
      { ...ASSETS.USDC, ...stable(120_000) },
      { ...ASSETS.BTC, ...volatile(2, 0.75) },
    ],
  },
  {
    id: "cosmos",
    minBackstop: 4_000,
    assets: [
      { ...ASSETS.USDC, ...stable(60_000) },
      { ...ASSETS.ATOM, ...volatile(12_000, 0.55) },
      { ...ASSETS.OSMO, ...volatile(900_000, 0.45) },
    ],
  },
  {
    id: "stablecoins",
    minBackstop: 2_000,
    assets: [
      { ...ASSETS.USDC, ...stable(80_000, 0.93) },
      { ...ASSETS.USDT, ...stable(80_000, 0.93) },
    ],
  },
];

/** Used when live prices cannot be read. */
export const FALLBACK_PRICES: Record<keyof typeof ASSETS, number> = {
  USDC: 1,
  USDT: 1,
  BTC: 50_000,
  ATOM: 2,
  OSMO: 0.023,
};

const reserve = (supplied: number, borrowed: number): Reserve => ({
  cash: supplied - borrowed,
  supplyShares: supplied,
  supplyIndex: 1,
  debtShares: borrowed,
  debtIndex: 1,
  rateMultiplier: 1,
  credits: { backstop: 0, creator: 0, osmosis: 0 },
});

export const createLendState = (now: number): LendState => ({
  wallet: { USDC: 5_000, USDT: 2_500, BTC: 0.12, ATOM: 800, OSMO: 40_000 },
  pools: {
    bitcoin: {
      updatedAt: now,
      reserves: { USDC: reserve(74_200, 60_100), BTC: reserve(1.34, 0.08) },
      backstop: { deposited: 8_400, shares: 8_400 },
    },
    cosmos: {
      updatedAt: now,
      reserves: {
        USDC: reserve(21_800, 13_900),
        ATOM: reserve(6_150, 980),
        OSMO: reserve(412_000, 96_500),
      },
      backstop: { deposited: 4_900, shares: 4_900 },
    },
    stablecoins: {
      updatedAt: now,
      reserves: {
        USDC: reserve(33_600, 24_300),
        USDT: reserve(18_900, 12_200),
      },
      backstop: { deposited: 1_600, shares: 1_600 },
    },
  },
  positions: {},
});
