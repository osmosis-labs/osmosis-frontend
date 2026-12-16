/** What a trades section is scoped to: one pool, or one asset across all
 *  pools that contain its minimal denom. */
export type TradesScope =
  | { scope: "pool"; poolId: string }
  | { scope: "asset"; coinMinimalDenom: string };

/** Poll cadence: block time on pool pages; slower on asset pages since that
 *  query fans out across every pool containing the denom. */
export const TRADES_REFETCH_INTERVAL_MS: Record<TradesScope["scope"], number> =
  {
    pool: 6000,
    asset: 12000,
  };
