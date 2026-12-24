import { apiClient } from "@osmosis-labs/utils";

import { HISTORICAL_DATA_URL } from "../../env";

/** The response still carries a `superfluid` APR, which is ignored: superfluid
 *  staking was removed from the chain. */
type PoolApr<T = number> = {
  pool_id: string;
  swap_fees: T;
  osmosis: T;
  boost: T;
  total_apr: T;
};

export type PoolDataRange<T = number> = {
  lower: T;
  upper: T;
};

/** Queries numia for a breakdown of APRs per pool with range. */
export function queryPoolAprsRange(): Promise<PoolApr<PoolDataRange>[]> {
  const url = new URL("/pools_apr_range", HISTORICAL_DATA_URL);
  return apiClient(url.toString());
}
