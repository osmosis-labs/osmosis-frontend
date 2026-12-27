import type {
  ConcentratedPoolRawResponse,
  CosmwasmPoolRawResponse,
  StablePoolRawResponse,
  WeightedPoolRawResponse,
} from "@osmosis-labs/types";
import { apiClient } from "@osmosis-labs/utils";

import { IS_TESTNET, SIDECAR_BASE_URL } from "../../env";
import {
  PaginationType,
  SearchType,
  SortType,
} from "../../queries/complex/pools";

// overwrite types from node pool type

export type ChainWeightedPool = Omit<
  WeightedPoolRawResponse,
  "id" | "@type"
> & {
  id: number;
};
export type ChainStablePool = Omit<
  StablePoolRawResponse,
  "id" | "@type" | "scaling_factors"
> & {
  id: number;
  scaling_factors: number[];
};
export type ChainConcentratedPool = Omit<
  ConcentratedPoolRawResponse,
  "id" | "@type" | "current_tick" | "tick_spacing" | "exponent_at_price_one"
> & {
  id: number;
  current_tick: number;
  tick_spacing: number;
  exponent_at_price_one: number;
};
export type ChainCosmwasmPool = Omit<
  CosmwasmPoolRawResponse,
  "pool_id" | "code_id" | "@type"
> & {
  pool_id: number;
  code_id: number;
};

/** For some reason the shape is the same but the IDs are changed to number
 *  and the type URL is removed. */
export type ChainPool =
  | ChainWeightedPool
  | ChainStablePool
  | ChainConcentratedPool
  | ChainCosmwasmPool;

/** SQS may still return a `superfluid` APR, which is ignored: superfluid
 *  staking was removed from the chain. */
export type SQSAprData = {
  swap_fees: {
    upper?: number;
    lower?: number;
  };
  osmosis: {
    upper?: number;
    lower?: number;
  };
  boost: {
    upper?: number;
    lower: number;
  };
  total_apr: {
    upper?: number;
    lower?: number;
  };
};

export type SQSPoolFeesData = {
  pool_id?: string;
  volume_24h?: number;
  volume_7d?: number;
  fees_spent_24h?: number;
  fees_spent_7d?: number;
  fees_percentage?: string;
  /** Set when SQS has no fee data for the pool: the zero values are unknown, not zero. */
  is_error?: boolean;
  /** Set when SQS serves the last fee data it fetched because recent refreshes failed. */
  is_stale?: boolean;
};

export type SQSMetaResponse = {
  total_items: number;
  next_cursor: number | undefined;
};

export type SQSGetPoolsResponse = {
  data: SqsPool[];
  meta: SQSMetaResponse;
};

export type SqsPool = {
  /** Sidecar returns the same pool models as the node. */
  chain_model: ChainPool;
  balances: {
    denom: string;
    amount: string;
  }[];
  spread_factor: string;
  /** Int: capitalization in USD of the reserves that have a price. */
  liquidity_cap: string;
  /** Lists each reserve denom with zero capitalization, as "zero cap for denom (<denom>)".
   *  That is either a zero balance or a missing price. */
  liquidity_cap_error: string;

  apr_data?: SQSAprData;
  fees_data?: SQSPoolFeesData;
};

type PoolType = {
  [key: string]: number;
};

// Define the mapping of PoolType enums to integers
const PoolTypeEnum: PoolType = {
  weighted: 0, // Maps to Balancer
  stable: 1, // Maps to Stableswap
  concentrated: 2, // Maps to Concentrated
  "cosmwasm-transmuter": 3, // Maps to CosmWasm (transmuter is a cosmwasm pool)
  "cosmwasm-alloyed": 3, // Maps to CosmWasm (alloyed is a cosmwasm pool)
  "cosmwasm-astroport-pcl": 3, // Maps to CosmWasm (astroport is a cosmwasm pool)
  "cosmwasm-whitewhale": 3, // Maps to CosmWasm (whitewhale is a cosmwasm pool)
  cosmwasm: 3, // Maps to CosmWasm (general cosmwasm pool)
};

// Function to retrieve integer values from the filter types
export const getPoolTypeIntegers = (
  filters: string[]
): number[] | undefined => {
  const integers = filters
    .map((filter) => PoolTypeEnum[filter] ?? -1) // Use -1 for undefined mappings
    .filter((value) => value !== -1); // Exclude invalid mappings
  // Deduplicate since multiple frontend types can map to same sidecar type
  const deduplicated = Array.from(new Set(integers));
  // Return undefined if empty to avoid sending empty filter[type] param
  return deduplicated.length === 0 ? undefined : deduplicated;
};

type IncentiveType = Record<string, number>;

// Define the mapping of IncentiveType enums to integers
const IncentiveType: IncentiveType = {
  // 0 is SQS's superfluid incentive type, which the chain no longer has.
  osmosis: 1, // Maps to Osmosis
  boost: 2, // Maps to Boost
  none: 3, // Maps to None
};

// Function to retrieve integer values from the incentive filters
export const getIncentiveTypeIntegers = (filters: string[]): number[] =>
  filters.reduce<number[]>((result, filter) => {
    const value = IncentiveType[filter];
    if (value !== undefined) {
      result.push(value);
    }
    return result;
  }, []);

export async function queryPools({
  poolIds,
  notPoolIds,
  types,
  incentives,
  denoms,
  minLiquidityCap,
  withMarketIncentives,
  search,
  pagination,
  sort,
}: {
  poolIds?: string[];
  notPoolIds?: string[];
  types?: string[];
  incentives?: string[];
  denoms?: string[];
  minLiquidityCap?: string;
  withMarketIncentives?: boolean;
  search?: SearchType;
  pagination?: PaginationType;
  sort?: SortType;
} = {}) {
  const url = new URL("/pools", SIDECAR_BASE_URL);
  const params = new URLSearchParams();

  if (poolIds) {
    params.append("filter[id]", poolIds.join(","));
  }

  if (notPoolIds) {
    params.append("filter[id][not_in]", notPoolIds.join(","));
  }

  if (types) {
    const typeIntegers = getPoolTypeIntegers(types);
    if (typeIntegers) {
      params.append("filter[type]", typeIntegers.join(","));
    }
  }

  if (incentives) {
    params.append(
      "filter[incentive]",
      getIncentiveTypeIntegers(incentives).join(",")
    );
  }

  if (denoms) {
    params.append("filter[denom]", denoms.join(","));
  }

  // Note: we do not want to filter the pools if we are in testnet because we do not have accurate pricing
  // information.
  if (minLiquidityCap && !IS_TESTNET) {
    params.append("filter[min_liquidity_cap]", minLiquidityCap);
  }

  if (withMarketIncentives) {
    params.append("filter[with_market_incentives]", "true");
  }

  if (search) {
    if (search.query != null) {
      params.append("filter[search]", search.query.toString());
    }
  }

  if (pagination?.limit != null) {
    // Send the cursor only when paginating, defaulting it to 0. Omitting
    // page[cursor] makes SQS return a bogus next_cursor of 0 even when more pages
    // exist, which the infinite query reads as "there is a next page" and loops
    // forever on the same page. The cursor is dropped from the serialized tRPC
    // input when it is 0, so without this default the first page never sends one.
    // Both params are gated on the page size because SQS returns an empty page
    // for page[cursor]=0 with no page[size]; a caller with no limit should get
    // the full unpaginated list instead. (MTN-557)
    params.append("page[cursor]", (pagination.cursor ?? 0).toString());
    params.append("page[size]", pagination.limit.toString());
  }

  if (sort) {
    const keyPathWithDirection =
      sort.direction === "desc" ? `-${sort.keyPath}` : sort.keyPath;
    params.append("sort", keyPathWithDirection);
  }

  url.search = params.toString();

  return apiClient<SQSGetPoolsResponse>(url.toString()).then((response) => {
    // When next_cursor is -1 that means we have reached the end of the list
    if (response.meta.next_cursor === -1) {
      response.meta.next_cursor = undefined;
    }
    return response;
  });
}
