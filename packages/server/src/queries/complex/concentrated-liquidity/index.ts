import { BigDec, maxTick, minTick, tickToPrice } from "@osmosis-labs/math";
import type { ConcentratedPoolRawResponse } from "@osmosis-labs/types";
import { AssetList, Chain } from "@osmosis-labs/types";
import {
  CoinPretty,
  Dec,
  DecUtils,
  Int,
  PricePretty,
  RatePretty,
} from "@osmosis-labs/unit";
import { aggregateCoinsByDenom, timeout } from "@osmosis-labs/utils";
import { LRUCache } from "lru-cache";

import {
  calcSumCoinsValueOrUnknown,
  mapRawCoinToPretty,
} from "../../../queries/complex/assets";
import { getPools, Pool } from "../../../queries/complex/pools";
import { getConcentratedRangePoolApr } from "../../../queries/complex/pools/incentives";
import { queryPoolChain } from "../../../queries/osmosis";
import {
  LiquidityPosition,
  queryAccountPositions,
  queryAccountUnbondingPositions,
  queryLiquidityPerTickRange,
  queryPositionById,
} from "../../../queries/osmosis/concentratedliquidity";
import { DEFAULT_LRU_OPTIONS } from "../../../utils/cache";
import { cached, type CacheEntry } from "../../../utils/cached";
import { queryPositionPerformance } from "../../data-services";
import { DEFAULT_VS_CURRENCY } from "../assets/config";

/** Lists all of a user's coins within all concentrated liquidity positions, aggregated by denom. */
export async function getUserUnderlyingCoinsFromClPositions({
  assetLists,
  chainList,
  userOsmoAddress,
}: {
  assetLists: AssetList[];
  chainList: Chain[];
  userOsmoAddress: string;
}): Promise<CoinPretty[]> {
  const clPositions = await queryAccountPositions({
    chainList,
    bech32Address: userOsmoAddress,
  });

  const positionAssets = clPositions.positions
    .map(
      ({ asset0, asset1, claimable_spread_rewards, claimable_incentives }) => [
        asset0,
        asset1,
        ...claimable_spread_rewards,
        ...claimable_incentives,
      ]
    )
    .flat();

  return aggregateCoinsByDenom(mapRawCoinToPretty(assetLists, positionAssets));
}

export type PositionStatus =
  | "inRange"
  | "nearBounds"
  | "outOfRange"
  | "fullRange"
  | "unbonding";

export function calcPositionStatus({
  lowerPrice,
  upperPrice,
  currentPrice,
  isFullRange,
  isUnbonding,
}: {
  lowerPrice: Dec;
  upperPrice: Dec;
  currentPrice: Dec;
  isFullRange: boolean;
  isUnbonding: boolean;
}): PositionStatus {
  const inRange = lowerPrice.lt(currentPrice) && upperPrice.gt(currentPrice);
  const diff = new Dec(
    Math.min(
      Number(currentPrice.sub(lowerPrice).toString()),
      Number(upperPrice.sub(currentPrice).toString())
    )
  );
  const rangeDiff = upperPrice.sub(lowerPrice);
  const diffPercentage =
    currentPrice.isZero() || rangeDiff.isZero()
      ? new Dec(0)
      : diff.quo(rangeDiff).mul(new Dec(100));

  let status: PositionStatus;

  if (inRange) {
    if (diffPercentage.lte(new Dec(15))) {
      status = "nearBounds";
    } else {
      status = "inRange";
    }
  } else {
    status = "outOfRange";
  }
  if (isFullRange) {
    status = "fullRange";
  }
  if (isUnbonding) {
    status = "unbonding";
  }

  return status;
}

export function getPriceFromSqrtPrice({
  sqrtPrice,
  baseCoin,
  quoteCoin,
}: {
  baseCoin: CoinPretty;
  quoteCoin: CoinPretty;
  sqrtPrice: Dec;
}) {
  const multiplicationQuoteOverBase = DecUtils.getTenExponentN(
    baseCoin.currency.coinDecimals - quoteCoin.currency.coinDecimals
  );
  const price = sqrtPrice.mul(sqrtPrice).mul(multiplicationQuoteOverBase);
  return price;
}

export function getDisplayPriceFromPrice({
  price,
  baseCoin,
  quoteCoin,
}: {
  baseCoin: CoinPretty;
  quoteCoin: CoinPretty;
  price: Dec;
}) {
  const multiplicationQuoteOverBase = DecUtils.getTenExponentN(
    baseCoin.currency.coinDecimals - quoteCoin.currency.coinDecimals
  );
  const displayPrice = price.mul(multiplicationQuoteOverBase);
  return displayPrice;
}

export function getTickPrice({
  tick,
  baseCoin,
  quoteCoin,
}: {
  tick: Int;
  baseCoin: CoinPretty;
  quoteCoin: CoinPretty;
}) {
  const price = tickToPrice(tick);
  return getDisplayPriceFromPrice({
    baseCoin,
    quoteCoin,
    price,
  });
}

const concentratedLiquidityCache = new LRUCache<string, CacheEntry>(
  DEFAULT_LRU_OPTIONS
);

function getUserUnbondingPositions({
  chainList,
  bech32Address,
}: {
  chainList: Chain[];
  bech32Address: string;
}) {
  return cached({
    cache: concentratedLiquidityCache,
    key: `unbonding-cl-positions-${bech32Address}`,
    ttl: 1000 * 5, // 5 seconds
    getFreshValue: () =>
      queryAccountUnbondingPositions({ chainList, bech32Address }),
  });
}

export type UserPositionDetails = Awaited<
  ReturnType<typeof mapGetUserPositionDetails>
>[number];

/** Appends user and position details to a given set of positions.
 *  If positions are not provided, they will be fetched with the given user address. */
export async function mapGetUserPositionDetails({
  positions: initialPositions,
  userOsmoAddress,
  ...params
}: {
  chainList: Chain[];
  assetLists: AssetList[];
  positions?: LiquidityPosition[];
  userOsmoAddress: string;
}) {
  const positionsPromise = initialPositions
    ? Promise.resolve(initialPositions)
    : queryAccountPositions({ ...params, bech32Address: userOsmoAddress }).then(
        ({ positions }) => positions
      );
  const userUnbondingPositionsPromise = getUserUnbondingPositions({
    ...params,
    bech32Address: userOsmoAddress,
  });

  const [positions, userUnbondingPositions] = await Promise.all([
    positionsPromise,
    userUnbondingPositionsPromise,
  ]);

  // One ID per pool, not per position: SQS caps the number of pool IDs per request,
  // duplicates included.
  const pools = await getPools({
    ...params,
    poolIds: Array.from(
      new Set(positions.map(({ position }) => position.pool_id))
    ),
  });

  const eventualPositionsDetails = await Promise.all(
    positions.map(async (position_) => {
      const { asset0, asset1, position } = position_;

      const [baseCoin, quoteCoin] = mapRawCoinToPretty(params.assetLists, [
        asset0,
        asset1,
      ]);
      if (!baseCoin || !quoteCoin) {
        throw new Error(
          `Error finding assets for position ${position.position_id}`
        );
      }
      // undefined (unknown) when a coin that should have a price can't be priced
      const currentValue = await calcSumCoinsValueOrUnknown({
        ...params,
        coins: [baseCoin, quoteCoin],
      }).then((value) =>
        value ? new PricePretty(DEFAULT_VS_CURRENCY, value) : undefined
      );

      const lowerTick = new Int(position.lower_tick);
      const upperTick = new Int(position.upper_tick);
      const priceRange = await Promise.all([
        getTickPrice({
          tick: lowerTick,
          baseCoin,
          quoteCoin,
        }),
        getTickPrice({
          tick: upperTick,
          baseCoin,
          quoteCoin,
        }),
      ]);

      // the APR range query involves a lot of calculation and can timeout the gateway
      // instead, let's timeout the query and return undefined if it takes too long.
      // Undefined means unknown, so it isn't shown as 0%.
      const rangeApr: RatePretty | undefined = await timeout(
        () =>
          getConcentratedRangePoolApr({
            lowerTick: lowerTick.toString(),
            upperTick: upperTick.toString(),
            poolId: position.pool_id,
          }),
        4_000, // 4 seconds
        "getConcentratedRangePoolApr"
      )().catch(() => undefined);

      const pool = pools.items.find((pool) => pool.id === position.pool_id);
      if (!pool) {
        throw new Error(`Pool (${position.pool_id}) not found`);
      }
      if (pool.type !== "concentrated") {
        throw new Error(
          `Pool type is not concentrated. Pool: ${JSON.stringify(pool)}`
        );
      }

      const periodLock = userUnbondingPositions.positions_with_period_lock.find(
        ({ position: unbondingPosition }) =>
          unbondingPosition.position_id === position.position_id
      );
      const isUnbonding = Boolean(periodLock);

      const currentPrice = getPriceFromSqrtPrice({
        // Given that we're only calculating for display purposes,
        // and not for quoting or provision of liquidity,
        // the loss of precision is acceptable.
        sqrtPrice: new BigDec(
          (pool.raw as ConcentratedPoolRawResponse).current_sqrt_price
        ).toDec(),
        baseCoin,
        quoteCoin,
      });

      const isFullRange =
        lowerTick.equals(minTick) && upperTick.equals(maxTick);

      const status = calcPositionStatus({
        currentPrice,
        lowerPrice: priceRange[0],
        upperPrice: priceRange[1],
        isFullRange,
        isUnbonding,
      });

      return {
        id: position.position_id,
        poolId: position.pool_id,
        spreadFactor: pool.spreadFactor,
        currentPrice,
        currentValue,
        status,
        // Surfaced individually as well as via `status`, for consumers that need
        // to know whether a position can be withdrawn.
        isUnbonding,
        rangeApr,
        unbondEndTime: periodLock
          ? new Date(periodLock.locks.end_time)
          : undefined,
      };
    })
  );

  return eventualPositionsDetails.filter(
    (p): p is NonNullable<typeof p> => !!p
  );
}

export type UserPosition = Awaited<
  ReturnType<typeof mapGetUserPositions>
>[number];

export async function mapGetUserPositions({
  positions: initialPositions,
  userOsmoAddress,
  forPoolId,
  ...params
}: {
  chainList: Chain[];
  assetLists: AssetList[];
  positions?: LiquidityPosition[];
  userOsmoAddress: string;
  forPoolId?: string;
}) {
  const positionsPromise = initialPositions
    ? Promise.resolve(initialPositions)
    : queryAccountPositions({ ...params, bech32Address: userOsmoAddress }).then(
        ({ positions }) => positions
      );

  const positions = await positionsPromise;

  const filteredPositions = positions.filter(
    (position) => !forPoolId || position.position.pool_id === forPoolId
  );

  const uniquePoolIds = Array.from(
    new Set(filteredPositions.map(({ position }) => position.pool_id))
  );

  // Fetch pools in batch via the sidecar so we can compute each position's
  // status (in/near/out of range) for sorting and display. If the sidecar
  // call fails for a partial set we'll fall back to direct chain RPC per
  // missing pool below; if it fails entirely we bail rather than fan out N
  // chain queries.
  let poolItems: Pool[] = [];
  let sidecarFailed = false;
  try {
    const pools = await getPools({ ...params, poolIds: uniquePoolIds });
    poolItems = pools.items;
  } catch (e) {
    sidecarFailed = true;
    console.warn(
      "mapGetUserPositions: sidecar getPools failed, position status will be unranked",
      e
    );
  }

  const sqrtPriceFromChain = new Map<string, string>();
  if (!sidecarFailed) {
    const missingPoolIds = uniquePoolIds.filter(
      (id) => !poolItems.some((p) => p.id === id)
    );
    await Promise.all(
      missingPoolIds.map(async (poolId) => {
        try {
          const { pool } = await queryPoolChain({
            poolId,
            chainList: params.chainList,
          });
          const concentrated = pool as ConcentratedPoolRawResponse;
          if (concentrated?.current_sqrt_price) {
            sqrtPriceFromChain.set(poolId, concentrated.current_sqrt_price);
          }
        } catch (e) {
          console.warn(
            `mapGetUserPositions: queryPoolChain failed for pool ${poolId}, status will be undefined`,
            e
          );
        }
      })
    );
  }

  const userPositions = await Promise.all(
    filteredPositions.map(async (position_) => {
      const { asset0, asset1, position } = position_;

      const [baseCoin, quoteCoin] = mapRawCoinToPretty(params.assetLists, [
        asset0,
        asset1,
      ]);
      if (!baseCoin || !quoteCoin) {
        throw new Error(
          `Error finding assets for position ${position.position_id}`
        );
      }
      // undefined (unknown) when a coin that should have a price can't be priced
      const currentValue = await calcSumCoinsValueOrUnknown({
        ...params,
        coins: [baseCoin, quoteCoin],
      }).then((value) =>
        value ? new PricePretty(DEFAULT_VS_CURRENCY, value) : undefined
      );
      const rawRewards = [
        ...position_.claimable_spread_rewards,
        ...position_.claimable_incentives,
      ];
      const rewardCoins = mapRawCoinToPretty(params.assetLists, rawRewards);
      const claimableRewardCoins = aggregateCoinsByDenom(rewardCoins);
      // undefined (unknown) when any claimable reward is unlisted or can't be priced
      const claimableRewardsValue =
        rewardCoins.length < rawRewards.length
          ? undefined
          : await calcSumCoinsValueOrUnknown({
              ...params,
              coins: claimableRewardCoins,
            }).then((value) =>
              value ? new PricePretty(DEFAULT_VS_CURRENCY, value) : undefined
            );

      const lowerTick = new Int(position.lower_tick);
      const upperTick = new Int(position.upper_tick);
      const priceRange = await Promise.all([
        getTickPrice({
          tick: lowerTick,
          baseCoin,
          quoteCoin,
        }),
        getTickPrice({
          tick: upperTick,
          baseCoin,
          quoteCoin,
        }),
      ]);

      const isFullRange =
        lowerTick.equals(minTick) && upperTick.equals(maxTick);

      const pool = poolItems.find((p) => p.id === position.pool_id);
      const sqrtPriceStr = pool
        ? (pool.raw as ConcentratedPoolRawResponse).current_sqrt_price
        : sqrtPriceFromChain.get(position.pool_id);
      const status: PositionStatus | undefined = sqrtPriceStr
        ? calcPositionStatus({
            currentPrice: getPriceFromSqrtPrice({
              sqrtPrice: new BigDec(sqrtPriceStr).toDec(),
              baseCoin,
              quoteCoin,
            }),
            lowerPrice: priceRange[0],
            upperPrice: priceRange[1],
            isFullRange,
            // Unbonding doesn't apply to CL positions on this surface; passing
            // false collapses calcPositionStatus to the in/near/out-of-range /
            // fullRange outcomes we sort on.
            isUnbonding: false,
          })
        : isFullRange
          ? "fullRange"
          : undefined;

      return {
        id: position.position_id,
        poolId: position.pool_id,
        position: position_,
        currentCoins: [baseCoin, quoteCoin],
        currentValue,
        claimableRewardCoins,
        claimableRewardsValue,
        isFullRange,
        priceRange,
        liquidity: new Dec(position.liquidity),
        joinTime: new Date(position.join_time),
        status,
      };
    })
  );

  return userPositions.filter((p): p is NonNullable<typeof p> => !!p);
}

export type PositionHistoricalPerformance = Awaited<
  ReturnType<typeof getPositionHistoricalPerformance>
>;

/** Gets a breakdown of current and reward coins, with fiat values, for a single CL position. */
export async function getPositionHistoricalPerformance({
  position: givenPosition,
  ...params
}: {
  assetLists: AssetList[];
  chainList: Chain[];
  /** Position by ID or the returned position object. */
  position: string | LiquidityPosition;
}) {
  const { position } =
    typeof givenPosition === "string"
      ? await queryPositionById({ ...params, id: givenPosition })
      : { position: givenPosition };

  const performance = await queryPositionPerformance({
    positionId: position.position.position_id,
  });

  // There is no performance data for this position
  if (performance.message) {
    console.error(
      `No performance data for position ${position.position.position_id}`
    );
  }

  // get all user CL coins, including claimable rewards
  const [
    principalCoins,
    currentCoins,
    claimableIncentiveCoins,
    claimableSpreadRewardCoins,
    totalIncentiveRewardCoins,
    totalSpreadRewardCoins,
  ] = [
    aggregateCoinsByDenom(
      mapRawCoinToPretty(params.assetLists, performance.principal?.assets ?? [])
    ),
    mapRawCoinToPretty(params.assetLists, [position.asset0, position.asset1]),
    aggregateCoinsByDenom(
      mapRawCoinToPretty(params.assetLists, position.claimable_incentives)
    ),
    aggregateCoinsByDenom(
      mapRawCoinToPretty(params.assetLists, position.claimable_spread_rewards)
    ),
    aggregateCoinsByDenom(
      mapRawCoinToPretty(
        params.assetLists,
        performance?.total_incentives_rewards ?? []
      )
    ),
    aggregateCoinsByDenom(
      mapRawCoinToPretty(
        params.assetLists,
        performance?.total_spread_rewards ?? []
      )
    ),
  ];

  if (currentCoins.length !== 2)
    throw new Error("Unexpected number of current position listed coins");

  const claimableRewardCoins = aggregateCoinsByDenom([
    ...claimableIncentiveCoins,
    ...claimableSpreadRewardCoins,
  ]);
  const totalRewardCoins = aggregateCoinsByDenom([
    ...totalIncentiveRewardCoins,
    ...totalSpreadRewardCoins,
  ]);

  // calculate fiat values; each is undefined (unknown) when a coin that should
  // have a price can't be priced

  const sumValue = (coins: CoinPretty[]) =>
    calcSumCoinsValueOrUnknown({ ...params, coins }).then((value) =>
      value ? new PricePretty(DEFAULT_VS_CURRENCY, value) : undefined
    );

  const [
    currentValue,
    principalValue,
    claimableRewardsValue,
    totalEarnedValue,
  ] = await Promise.all([
    sumValue(currentCoins),
    sumValue(principalCoins),
    sumValue(claimableRewardCoins),
    sumValue(totalRewardCoins),
  ]);

  const roi =
    currentValue && principalValue && claimableRewardsValue && totalEarnedValue
      ? new RatePretty(
          currentValue
            .toDec()
            .add(claimableRewardsValue.toDec())
            .add(totalEarnedValue.toDec())
            .sub(principalValue.toDec())
            .quo(
              // Principal can be 0 if the position is not found
              principalValue.toDec().equals(new Dec(0))
                ? new Dec(1)
                : principalValue.toDec()
            )
        )
      : undefined;

  return {
    currentCoins,
    currentValue,
    principalCoins,
    principalValue,
    claimableRewardCoins,
    claimableRewardsValue,
    totalRewardCoins,
    totalEarnedValue,
    roi,
  };
}

export type ActiveLiquidityPerTickRange = {
  /** Price-correlated tick index. */
  lowerTick: Int;
  upperTick: Int;
  /** Net liquidity, for calculating active liquidity. */
  liquidityAmount: Dec;
};

export async function getLiquidityPerTickRange(params: {
  poolId: string;
  chainList: Chain[];
}): Promise<ActiveLiquidityPerTickRange[]> {
  return queryLiquidityPerTickRange(params).then(({ liquidity }) =>
    liquidity.map(({ liquidity_amount, lower_tick, upper_tick }) => ({
      lowerTick: new Int(lower_tick),
      upperTick: new Int(upper_tick),
      liquidityAmount: new Dec(liquidity_amount),
    }))
  );
}
