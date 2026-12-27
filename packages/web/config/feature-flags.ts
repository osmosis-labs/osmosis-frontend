import type { AvailableFlags } from "@osmosis-labs/types";

/**
 * Feature flags served by Cloudflare Flagship (`FLAGS` binding on the API Worker).
 *
 * Flagship keys are the kebab-case keys the flags had in LaunchDarkly, so the dashboard
 * names stay familiar. Each is a boolean flag whose default variation is `off`:
 * disabling a flag (or Flagship failing to evaluate it) serves `false`, and an enabled
 * flag serves `on` through a catch-all rule.
 */
export const CLIENT_FLAG_KEYS = {
  staking: "staking",
  swapsAdBanner: "swaps-ad-banner",
  tokenInfo: "token-info",
  sidebarOsmoChangeAndChart: "sidebar-osmo-change-and-chart",
  multiBridgeProviders: "multi-bridge-providers",
  transactionsPage: "transactions-page",
  osmosisUpdatesPopUp: "osmosis-updates-pop-up",
  aprBreakdown: "apr-breakdown",
  topAnnouncementBanner: "top-announcement-banner",
  swapToolSimulateFee: "swap-tool-simulate-fee",
  newDepositWithdrawFlow: "new-deposit-withdraw-flow",
  oneClickTrading: "one-click-trading",
  limitOrders: "limit-orders",
  advancedChart: "advanced-chart",
  inGivenOut: "in-given-out",
  sqsActiveOrders: "sqs-active-orders",
  alloyedAssets: "alloyed-assets",
  assetAlerts: "asset-alerts",
  incentivizePool: "incentivize-pool",
  swapToolTopGainers: "swap-tool-top-gainers",
  swapped: "swapped",
  onrampmoney: "onrampmoney",
  multiTxBridgeRoutes: "multi-tx-bridge-routes",
  positionMigration: "position-migration",
  solanaSkipRoutes: "solana-skip-routes",
  fastBridgeTransfers: "fast-bridge-transfers",
  fastBridgeTransfersNonEvmSources: "fast-bridge-transfers-non-evm-sources",
  inactiveValidatorAlerts: "inactive-validator-alerts",
  forcedMigrations: "forced-migrations",
  lend: "lend",
} as const satisfies Record<AvailableFlags, string>;

/**
 * Flags read by API handlers. Both fail closed: they hide keyed RPC proxies until
 * they are on. `evm-rpc-proxy` is never sent to the browser; `solana-skip-routes` is
 * also a client flag.
 */
export const SERVER_FLAG_KEYS = {
  evmRpcProxy: "evm-rpc-proxy",
  solanaSkipRoutes: "solana-skip-routes",
} as const;

export type ServerFlag = keyof typeof SERVER_FLAG_KEYS;

export type ClientFlags = Record<AvailableFlags, boolean>;

/**
 * What the browser falls back to when `/api/flags` cannot be read and nothing is cached.
 * These mirror production, except `solanaSkipRoutes`: its server side fails closed
 * when Flagship is down, so offering Solana routes would show every SPL balance as 0.
 * Flagship itself never uses them: a flag it cannot evaluate is off.
 */
export const FALLBACK_CLIENT_FLAGS: ClientFlags = {
  staking: true,
  swapsAdBanner: true,
  tokenInfo: true,
  sidebarOsmoChangeAndChart: true,
  multiBridgeProviders: true,
  transactionsPage: true,
  osmosisUpdatesPopUp: false,
  aprBreakdown: true,
  topAnnouncementBanner: true,
  swapToolSimulateFee: true,
  newDepositWithdrawFlow: true,
  oneClickTrading: true,
  limitOrders: true,
  advancedChart: true,
  inGivenOut: true,
  sqsActiveOrders: true,
  alloyedAssets: true,
  assetAlerts: true,
  incentivizePool: true,
  swapToolTopGainers: true,
  swapped: true,
  onrampmoney: true,
  multiTxBridgeRoutes: true,
  positionMigration: true,
  solanaSkipRoutes: false,
  fastBridgeTransfers: true,
  fastBridgeTransfersNonEvmSources: true,
  inactiveValidatorAlerts: false,
  forcedMigrations: true,
  lend: true,
};
