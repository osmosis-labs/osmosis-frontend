import type { UserPosition } from "@osmosis-labs/server";
import { prepareMigrateConcentratedLiquidityPositionMsg } from "@osmosis-labs/tx";
import { CoinPretty, Dec, Int } from "@osmosis-labs/unit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/router";
import { FunctionComponent, useCallback, useMemo, useState } from "react";

import { Icon, PoolAssetsIcon } from "~/components/assets";
import type { PoolAssetInfo } from "~/components/assets/types";
import { OsmosisChainInfo } from "~/config/chain";
import {
  USDC_ALLOYED_DENOM,
  USDC_CANONICAL_SYMBOL,
  USDC_NOBLE_DENOM,
  USDC_TRANSMUTER_POOL_ID,
} from "~/config/position-migration";
import { useConnectWalletModalRedirect, useTranslation } from "~/hooks";
import { useWallet } from "~/hooks/use-wallet";
import { ModalBase, ModalBaseProps } from "~/modals/base";
import {
  formatWalletDrawCap,
  getRangeMaxWithdrawAmounts,
  isMigrationRevalidationCurrent,
  MigrationRevalidation,
} from "~/utils/position-migrations";
import { useTRPC } from "~/utils/trpc";

/**
 * Moves a concentrated liquidity position to an equivalent pool, keeping the
 * same price range.
 *
 * The withdraw and the create share one transaction, so if the create cannot
 * be filled on acceptable terms the whole thing reverts and the original
 * position is left untouched. Whatever does not fit the new position's ratio
 * at the destination price is returned to the wallet rather than swapped.
 */
export const MigrateConcentratedPositionModal: FunctionComponent<
  {
    position: UserPosition;
    toPoolId: string;
    /** Live price difference between the pools when the modal opened. */
    divergencePercent: Dec;
    /** The size-tier tolerance this position was judged against. */
    appliedTolerancePercent: number;
    /**
     * Live eligibility as the polled pool data sees it. The modal stays
     * mounted when this flips false mid-flow (only the divergence can drift;
     * anything structural unmounts it upstream), so the confirm is held
     * instead of the modal vanishing under the user.
     */
    isEligible: boolean;
    /**
     * True while the polled pool data is mid-refetch: the numbers shown are
     * about to change, so the confirm is held until they settle.
     */
    isPoolDataRefetching: boolean;
    /**
     * Re-runs the full eligibility check against freshly fetched pool state.
     * Called at confirm time: the render-time eligibility can be minutes old,
     * and the simulations that size the transaction would otherwise accept
     * whatever the pools have drifted to as their baseline.
     */
    revalidate: () => Promise<MigrationRevalidation | undefined>;
  } & ModalBaseProps
> = (props) => {
  const api = useTRPC();
  const {
    position,
    toPoolId,
    divergencePercent,
    appliedTolerancePercent,
    isEligible,
    isPoolDataRefetching,
    revalidate,
  } = props;

  const currentDivergence = divergencePercent.toString(3);
  const {
    id: positionId,
    poolId,
    currentCoins,
    position: { position: rawPosition, asset0, asset1 },
  } = position;

  // Name the movement in pair symbols: the source side as the assetlist
  // renders it (USDC.noble), the destination as the canonical USDC, the same
  // presentation the variant-to-alloy converter uses.
  const nobleCoin = currentCoins?.find(
    (coin) => coin.currency.coinMinimalDenom === USDC_NOBLE_DENOM
  );
  const baseCoin = currentCoins?.find(
    (coin) => coin.currency.coinMinimalDenom !== USDC_NOBLE_DENOM
  );
  const baseSymbol = baseCoin?.currency.coinDenom ?? "";
  const fromUsdcSymbol = nobleCoin?.currency.coinDenom ?? "USDC.noble";

  /* The disclosed maximum wallet draw. A snapshot of the position's current
     composition would understate it - both pools can move together without
     tripping the divergence gate, and the transaction is sized from a fresh
     simulation taken later - so this uses the range-edge maxima instead:
     amounts a full withdrawal can never exceed at any price, and therefore a
     true ceiling on the sized spends. */
  const maxWalletDraw = useMemo(() => {
    const amounts = getRangeMaxWithdrawAmounts({
      liquidity: rawPosition.liquidity,
      lowerTick: new Int(rawPosition.lower_tick),
      upperTick: new Int(rawPosition.upper_tick),
    });
    if (!amounts) return undefined;
    const currencyFor = (denom: string) =>
      currentCoins?.find((coin) => coin.currency.coinMinimalDenom === denom)
        ?.currency;
    const sides = [
      { currency: currencyFor(asset0.denom), amount: amounts.maxAmount0 },
      { currency: currencyFor(asset1.denom), amount: amounts.maxAmount1 },
    ];
    if (sides.some((side) => !side.currency)) return undefined;
    const coins = sides.map(
      (side) => new CoinPretty(side.currency!, side.amount)
    );
    const noble = coins.find(
      (coin) => coin.currency.coinMinimalDenom === USDC_NOBLE_DENOM
    );
    const base = coins.find(
      (coin) => coin.currency.coinMinimalDenom !== USDC_NOBLE_DENOM
    );
    if (!noble || !base) return undefined;
    return { base, noble, isInformative: amounts.isInformative };
  }, [
    rawPosition.liquidity,
    rawPosition.lower_tick,
    rawPosition.upper_tick,
    asset0.denom,
    asset1.denom,
    currentCoins,
  ]);

  const { data: toPoolData } = useQuery(
    api.local.pools.getPool.queryOptions({
      poolId: toPoolId,
    })
  );
  const toCoin = (predicate: (denom: string) => boolean) =>
    toPoolData?.reserveCoins.find((coin) =>
      predicate(coin.currency.coinMinimalDenom)
    )?.currency;
  const toUsdcCurrency = toCoin((d) => d === USDC_ALLOYED_DENOM);
  const toBaseCurrency = toCoin((d) => d !== USDC_ALLOYED_DENOM);

  const asIcon = (c?: {
    coinDenom: string;
    coinMinimalDenom: string;
    coinImageUrl?: string;
  }) =>
    c
      ? {
          coinDenom: c.coinDenom,
          coinMinimalDenom: c.coinMinimalDenom,
          coinImageUrl: c.coinImageUrl,
        }
      : undefined;
  const fromAssets = [
    asIcon(baseCoin?.currency),
    asIcon(nobleCoin?.currency),
  ].filter(Boolean) as PoolAssetInfo[];
  const toAssets = [asIcon(toBaseCurrency), asIcon(toUsdcCurrency)].filter(
    Boolean
  ) as PoolAssetInfo[];

  const { t } = useTranslation();
  const { chainId } = OsmosisChainInfo;
  const {
    wallet: account,
    address: accountAddress,
    txTypeInProgress,
    signAndBroadcast,
    transactionContext,
  } = useWallet(chainId);
  const queryClient = useQueryClient();

  /* For a full-range or ultra-wide position the range-edge maxima are
     astronomical noise, so the risk figure shown is position-scaled instead
     (see drawCapForWideRange below), clamped by the wallet balance of each
     denom - the draw can never exceed what the wallet holds at execution
     (bank-enforced). Balances poll on the same cadence as the pools, and the
     row placeholders with the confirm held until they load: an unloaded
     balance must never read as a zero cap with a live action. */
  const needsBalanceBound =
    maxWalletDraw !== undefined && !maxWalletDraw.isInformative;
  const { data: walletBalances } = useQuery(
    api.local.balances.getUserBalances.queryOptions(
      { bech32Address: accountAddress ?? "" },
      {
        enabled: Boolean(accountAddress) && needsBalanceBound,
        refetchInterval: 15_000,
      }
    )
  );
  const balancesReady = !needsBalanceBound || walletBalances !== undefined;
  const balanceCoin = (currency: CoinPretty["currency"]) =>
    new CoinPretty(
      currency,
      walletBalances?.find((bal) => bal.denom === currency.coinMinimalDenom)
        ?.amount ?? "0"
    );

  /* The tightest true bound on the draw is the sized message amounts, which
     are ~99.5% of the position's own sides at confirm time - a fixed ceiling
     written into what the user signs, never exceeded. At render that is
     approximated by the position's current sides plus 5% headroom for price
     drift between the 15-second polls (a full-range position's side moves
     only ~half as fast as price, so this covers ~10% moves), and clamped by
     the wallet balance, which the draw can also never exceed. Shown as
     approximate: an extreme move inside the final window can outrun the
     headroom, and the notice's "never more than it holds" remains the hard
     statement. */
  const drawCapForWideRange = (side: CoinPretty | undefined) => {
    if (!side) return undefined;
    const padded = new CoinPretty(
      side.currency,
      new Int(side.toCoin().amount)
        .mul(new Int(105))
        .add(new Int(99))
        .div(new Int(100))
    );
    const balance = balanceCoin(side.currency);
    return new Int(balance.toCoin().amount).lt(new Int(padded.toCoin().amount))
      ? balance
      : padded;
  };

  const [isMigrating, setIsMigrating] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const router = useRouter();

  /* Post-migration routing: stay wherever the user is, except when they are
     looking at the source pool's own page and this was their last position
     in it - an emptied pool page is a dead end, so return to the pools page
     and its positions/pools sections. Checked against a fresh positions
     fetch rather than inferred, and any failure to decide simply stays put:
     navigation is a convenience and must never read as a migration error. */
  const routeAwayIfPoolEmptied = useCallback(async () => {
    if (router.pathname !== "/pool/[id]" || router.query.id !== poolId) return;
    const address = accountAddress;
    if (!address) return;
    try {
      const positions = await queryClient.query(
        api.local.concentratedLiquidity.getUserPositions.queryOptions(
          { userOsmoAddress: address, forPoolId: poolId },
          { staleTime: 0 }
        )
      );
      if (Array.isArray(positions) && positions.length === 0)
        // Awaited so a rejected navigation lands in this catch instead of
        // escaping as an unhandled rejection.
        await router.push("/pools");
    } catch {
      // Stay put.
    }
  }, [api, router, poolId, accountAddress, queryClient]);

  const migrate = useCallback(async () => {
    if (!account) return;

    setIsMigrating(true);
    setError(undefined);

    try {
      /* The eligibility that opened this modal is stale by now. Re-check
         against uncached chain state before doing anything else: without
         this, the sizing simulations would just accept the drifted state as
         their baseline. The same check runs once more inside the send, right
         before the transaction is signed, because the simulations themselves
         take seconds. */
      const fresh = await revalidate();
      if (!fresh?.eligibility.isEligible) {
        setError(t("clPositions.migrateRevalidationFailed"));
        return;
      }
      const freshMinAmountTolerance = fresh.minAmountTolerance;

      await prepareMigrateConcentratedLiquidityPositionMsg(
        transactionContext,
        positionId,
        toPoolId,
        new Int(rawPosition.lower_tick),
        new Int(rawPosition.upper_tick),
        freshMinAmountTolerance,
        {
          fromDenom: USDC_NOBLE_DENOM,
          toDenom: USDC_ALLOYED_DENOM,
          transmuterPoolId: USDC_TRANSMUTER_POOL_ID,
        },
        async () => {
          const finalCheck = await revalidate();
          if (
            !isMigrationRevalidationCurrent(finalCheck, freshMinAmountTolerance)
          )
            throw new Error(t("clPositions.migrateRevalidationFailed"));
        },
        undefined,
        (tx) => {
          if (!tx.code) {
            // Both pools' tick data and the user's position list change.
            queryClient.invalidateQueries(
              api.local.concentratedLiquidity.pathFilter()
            );
            props.onRequestClose();
            void routeAwayIfPoolEmptied();
          }
        }
      ).then((prepared) => signAndBroadcast(...prepared));
    } catch (e) {
      // Surfaced rather than only logged: a refusal here is the safety
      // mechanism working, and the user needs to know the position was not
      // moved.
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsMigrating(false);
    }
  }, [
    account,
    revalidate,
    transactionContext,
    positionId,
    toPoolId,
    rawPosition.lower_tick,
    rawPosition.upper_tick,
    t,
    api,
    queryClient,
    props,
    routeAwayIfPoolEmptied,
    signAndBroadcast,
  ]);

  const { showModalBase, accountActionButton } = useConnectWalletModalRedirect(
    {
      disabled:
        isMigrating ||
        Boolean(txTypeInProgress) ||
        // Held while the divergence sits outside the allowance, the polled
        // pool data is mid-refetch, or the balances backing the disclosed
        // draw cap have not loaded; all three resolve on their own and the
        // stat block shows which one the user is looking at.
        !isEligible ||
        isPoolDataRefetching ||
        !balancesReady ||
        // The disclosure row hides when the draw bound cannot be computed;
        // per its contract, a bound that cannot be shown refuses the action
        // rather than proceeding undisclosed.
        !maxWalletDraw,
      onClick: migrate,
      children: t("clPositions.migrateLiquidity"),
    },
    props.onRequestClose
  );

  return (
    <ModalBase
      {...props}
      isOpen={props.isOpen && showModalBase}
      title={t("clPositions.migrateLiquidity")}
    >
      <div className="flex flex-col gap-6 pt-8">
        {fromAssets.length === 2 && toAssets.length === 2 && (
          <div className="flex items-center justify-center gap-3">
            <div className="flex items-center gap-2">
              <PoolAssetsIcon size="sm" assets={fromAssets} />
              <span className="subtitle1 text-osmoverse-100">
                {baseSymbol}/{fromUsdcSymbol}
              </span>
            </div>
            <Icon id="arrow-right" height={20} width={20} />
            <div className="flex items-center gap-2">
              <PoolAssetsIcon size="sm" assets={toAssets} />
              <span className="subtitle1 text-osmoverse-100">
                {baseSymbol}/{USDC_CANONICAL_SYMBOL}
              </span>
            </div>
          </div>
        )}
        <div className="flex flex-col gap-3">
          <span className="body2 text-osmoverse-200">
            {t("clPositions.migrateDescription", {
              baseSymbol,
              fromUsdcSymbol,
              toUsdcSymbol: USDC_CANONICAL_SYMBOL,
              fromPoolId: poolId,
              toPoolId,
            })}
          </span>
          <span className="caption text-osmoverse-300">
            {t("clPositions.migrateReason")}
          </span>
          <span className="caption text-osmoverse-300">
            {t("clPositions.migrateDustNotice")}
          </span>
          <span className="caption text-osmoverse-300">
            {t("clPositions.migrateIncentivesNotice")}
          </span>
          <span className="caption text-osmoverse-300">
            {t("clPositions.migrateRiskNotice")}
          </span>
        </div>

        {error && (
          <div className="flex items-center gap-3 rounded-2xl bg-osmoverse-900 px-4 py-3">
            <Icon id="alert-circle" height={16} width={16} />
            <span className="caption text-rust-300">{error}</span>
          </div>
        )}

        <div className="flex flex-col gap-2 rounded-2xl bg-osmoverse-900 px-4 py-3">
          <div className="flex items-center justify-between">
            <span className="body2 text-osmoverse-300">
              {t("clPositions.migrateCurrentDifference")}
            </span>
            <span
              className={
                isEligible
                  ? "subtitle1 text-white-full"
                  : "subtitle1 text-rust-300"
              }
            >
              {currentDivergence}%
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="body2 text-osmoverse-300">
              {t("clPositions.migrateAllowedDifference")}
            </span>
            <span className="subtitle1 text-white-full">
              {appliedTolerancePercent}%
            </span>
          </div>
          {maxWalletDraw && (
            <div className="flex items-center justify-between">
              {/* The ranged figure is a true maximum (range-edge ceiling);
                  the wide-range figure is an estimate, and its label must
                  not claim otherwise. */}
              <span className="body2 text-osmoverse-300">
                {t(
                  maxWalletDraw.isInformative
                    ? "clPositions.migrateMaxWalletDraw"
                    : "clPositions.migrateMaxWalletDrawEstimate"
                )}
              </span>
              {/* Range-edge maxima, deliberately NOT clamped to a wallet
                  balance: a polled balance is only ever a snapshot, and
                  funds arriving after it would let the transaction cover a
                  larger shortfall than a clamped figure promised. The two
                  bounds that hold without trust are these maxima (the sized
                  spends cannot exceed them at any price) and, worded in the
                  risk notice, that the draw can never exceed what the wallet
                  actually holds at execution - the bank module enforces that
                  one. Joined with a localized "or", never a slash - a slash
                  reads as a pool pair, and only one side can fall short in a
                  given move. Rendered by a formatter that can only round
                  this cap up, never truncate or shrink it down. */}
              <span className="subtitle1 text-white-full">
                {maxWalletDraw.isInformative
                  ? t("clPositions.migrateMaxWalletDrawValue", {
                      base: formatWalletDrawCap(maxWalletDraw.base, 6),
                      noble: formatWalletDrawCap(maxWalletDraw.noble, 2),
                    })
                  : // A full-range or ultra-wide position makes the edge
                    // maxima astronomical noise; show the position-scaled
                    // bound instead: the sized message amounts are a fixed
                    // ceiling at ~the position's own sides, approximated by
                    // the polled composition plus drift headroom and clamped
                    // by the wallet balance.
                    balancesReady && walletBalances && baseCoin && nobleCoin
                    ? t("clPositions.migrateMaxWalletDrawWideRange", {
                        base: formatWalletDrawCap(
                          drawCapForWideRange(baseCoin)!,
                          6
                        ),
                        noble: formatWalletDrawCap(
                          drawCapForWideRange(nobleCoin)!,
                          2
                        ),
                      })
                    : "..."}
              </span>
            </div>
          )}
        </div>

        {accountActionButton}
      </div>
    </ModalBase>
  );
};
