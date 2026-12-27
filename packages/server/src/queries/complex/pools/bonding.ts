import { AssetList, Chain } from "@osmosis-labs/types";
import { CoinPretty, PricePretty, RatePretty } from "@osmosis-labs/unit";
import type { Duration } from "dayjs/plugin/duration";

import { dayjs } from "../../../utils/dayjs";
import { captureErrorAndReturn } from "../../../utils/error";
import { calcSumCoinsValueOrUnknown } from "../assets";
import { DEFAULT_VS_CURRENCY } from "../assets/config";
import { getUserLocks } from "../osmosis";
import {
  getActiveGauges,
  getCachedPoolIncentivesMap,
  getIncentivizedPools,
  getLockableDurations,
} from "./incentives";
import {
  getGammShareUnderlyingCoins,
  getShareDenomPoolId,
  makeGammShareCurrency,
} from "./share";

/** Bond duration that corresponds to locked pool shares. */
export type BondDuration = {
  duration: Duration;
  /** Bondable if there's any active gauges for this duration. */
  bondable: boolean;
  /** User locked shares. */
  userShares: CoinPretty;
  /** Undefined when a coin behind the shares that should have a price has none. */
  userLockedShareValue?: PricePretty;
  userLocks: {
    lockId: string;
  }[];
  userUnlockingShares?: { shares: CoinPretty; endTime?: Date };
  /** Undefined when pool APRs are unavailable (data-services outage), so they aren't shown as 0%. */
  aggregateApr?: RatePretty;
  swapFeeApr?: RatePretty;
  incentivesBreakdown: {
    apr: RatePretty;
    type: "osmosis" | "boost";
  }[];
};

export async function getSharePoolBondDurations({
  poolId,
  bech32Address,
  ...params
}: {
  assetLists: AssetList[];
  chainList: Chain[];
  poolId: string;
  bech32Address?: string;
}): Promise<BondDuration[]> {
  // External gauges only add durations to bond to. If they can't be loaded, those
  // durations are left out; the user's own locks must still be returned.
  const activeGaugesPromise = getActiveGauges(params)
    .then((activeGauges) =>
      activeGauges.filter(
        (gauge) =>
          gauge.distribute_to.lock_query_type === "ByDuration" &&
          getShareDenomPoolId(gauge.distribute_to.denom) === poolId
      )
    )
    .catch((e) => captureErrorAndReturn(e, []));
  // Pool APRs come from the data services. When they're unavailable the durations are
  // still returned, with their APRs unknown rather than 0%.
  let aprsUnavailable = false;
  const poolIncentivesPromise = getCachedPoolIncentivesMap()
    .then((map) => map.get(poolId))
    .catch((e) => {
      aprsUnavailable = true;
      return captureErrorAndReturn(e, undefined);
    });
  const internalIncentivesPromise = getIncentivizedPools(params).then(
    (incentivizedPools) => incentivizedPools.find((p) => p.pool_id === poolId)
  );
  const userPoolLocksPromise = bech32Address
    ? getUserLocks({ ...params, bech32Address }).then((locks) =>
        locks.filter((userLock) =>
          userLock.coins.some(
            (coin) => getShareDenomPoolId(coin.denom) === poolId
          )
        )
      )
    : Promise.resolve([]);

  const [poolGauges, poolIncentives, internalIncentives, userPoolLocks] =
    await Promise.all([
      activeGaugesPromise,
      poolIncentivesPromise,
      internalIncentivesPromise,
      userPoolLocksPromise,
    ]);

  const lockableDurations = getLockableDurations();
  const longestDuration = lockableDurations[lockableDurations.length - 1];

  /** Set of all available durations. */
  const durationsMsSet = new Set<number>();

  // internal gauges
  if (internalIncentives) {
    durationsMsSet.add(internalIncentives.lockable_duration.asMilliseconds());
  }

  // external gauges
  poolGauges.forEach((gauge) => {
    durationsMsSet.add(gauge.distribute_to.duration.asMilliseconds());
  });

  // user locks
  userPoolLocks.forEach((userLock) => {
    durationsMsSet.add(userLock.duration.asMilliseconds());
  });

  return await Promise.all(
    Array.from(durationsMsSet)
      .sort((a, b) => a - b)
      .map(async (durationMs) => {
        const isLongestDuration =
          durationMs === longestDuration.asMilliseconds();
        const durationGauges = poolGauges.filter(
          (gauge) =>
            gauge.distribute_to.duration.asMilliseconds() === durationMs
        );
        const userDurationLocks = userPoolLocks.filter(
          (userLock) => userLock.duration.asMilliseconds() === durationMs
        );

        // get user locked shares
        let userShares: CoinPretty = new CoinPretty(
          makeGammShareCurrency(poolId),
          0
        );
        const userLockedLockIds: string[] = [];
        const userLockedLocks = userDurationLocks.filter(
          (userLock) => !userLock.isCurrentlyUnlocking
        );
        if (userLockedLocks.length) {
          userLockedLocks.forEach((userDurationLock) => {
            userDurationLock.coins.forEach((coin) => {
              if (getShareDenomPoolId(coin.denom) === poolId) {
                const lockedShares = new CoinPretty(
                  userShares.currency,
                  coin.amount
                );
                userShares = userShares.add(lockedShares);
              }
            });
            userLockedLockIds.push(userDurationLock.ID);
          });
        }
        let userLockedShareValue: PricePretty | undefined = new PricePretty(
          DEFAULT_VS_CURRENCY,
          0
        );
        if (userShares.toDec().isPositive()) {
          const underlyingCoins = await getGammShareUnderlyingCoins({
            ...params,
            ...userShares.toCoin(),
          }).catch((e) => captureErrorAndReturn(e, undefined));
          // a failed lookup is an unknown value, not an empty position worth $0
          const userSharesValue = underlyingCoins
            ? await calcSumCoinsValueOrUnknown({
                ...params,
                coins: underlyingCoins,
              })
            : undefined;
          userLockedShareValue = userSharesValue
            ? new PricePretty(DEFAULT_VS_CURRENCY, userSharesValue)
            : undefined;
        }

        // get user unlocking shares
        let userUnlockingShares:
          | { shares: CoinPretty; endTime?: Date }
          | undefined = undefined;
        const userUnlockingLocks = userDurationLocks
          .filter((userLock) => userLock.isCurrentlyUnlocking)
          .sort((a, b) => (a.endTime > b.endTime ? 1 : -1));

        if (userUnlockingLocks.length) {
          // get most recent lock to unlock
          const mostRecentUnlock = userUnlockingLocks[0];
          userUnlockingShares = {
            shares: new CoinPretty(
              makeGammShareCurrency(poolId),
              // should just contain shares, but still find them
              mostRecentUnlock.coins.find(
                (coin) => getShareDenomPoolId(coin.denom) === poolId
              )?.amount ?? "0"
            ),
            endTime: mostRecentUnlock.endTime,
          };
        }

        // get incentives APRs
        const incentivesBreakdown: BondDuration["incentivesBreakdown"] = [];
        if (isLongestDuration) {
          // internal mint incentives
          if (poolIncentives?.aprBreakdown?.osmosis?.upper) {
            incentivesBreakdown.push({
              apr: poolIncentives?.aprBreakdown?.osmosis.upper,
              type: "osmosis",
            });
          }
          // external incentives
          if (poolIncentives?.aprBreakdown?.boost?.upper) {
            incentivesBreakdown.push({
              apr: poolIncentives?.aprBreakdown?.boost.upper,
              type: "boost",
            });
          }
        }
        const swapFeeApr = aprsUnavailable
          ? undefined
          : (poolIncentives?.aprBreakdown?.swapFee?.upper ?? new RatePretty(0));
        const aggregateApr = swapFeeApr
          ? incentivesBreakdown
              .reduce((sum, { apr }) => sum.add(apr), new RatePretty(0))
              .add(swapFeeApr)
          : undefined;

        return {
          duration: dayjs.duration(durationMs),
          bondable: Boolean(durationGauges),
          /** Locked shares */
          userShares,
          userLockedShareValue,
          userLocks: userLockedLockIds.map((lockId) => ({ lockId })),
          userUnlockingShares,
          aggregateApr,
          swapFeeApr,
          incentivesBreakdown,
        };
      })
  );
}
