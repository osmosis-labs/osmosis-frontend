import {
  prepareCreateBalancerPoolMsg,
  prepareCreateStableswapPoolMsg,
} from "@osmosis-labs/tx";
import { Dec, DecUtils } from "@osmosis-labs/unit";
import { dehydrate, QueryClient } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import type { GetStaticProps, NextPage } from "next";
import { NextSeo } from "next-seo";
import { memo, useCallback, useState } from "react";

import { AllPoolsTable } from "~/components/complex/all-pools-table";
import { CollectAllRewardsButton } from "~/components/complex/collect-all-rewards-button";
import { MyPoolsCardsGrid } from "~/components/complex/my-pools-card-grid";
import { MyPositionsSection } from "~/components/complex/my-positions-section";
import {
  DEFAULT_ALL_POOLS_QUERY_INPUT,
  PoolType,
} from "~/components/complex/pools-table";
import { OsmosisChainInfo } from "~/config/chain";
import {
  useCreatePoolConfig,
  useDimension,
  useTranslation,
  useWalletSelect,
} from "~/hooks";
import { useWallet } from "~/hooks/use-wallet";
import { AddLiquidityModal, CreatePoolModal } from "~/modals";
import { api } from "~/utils/trpc";

const Pools: NextPage = memo(function () {
  const { t } = useTranslation();

  const { chainId } = OsmosisChainInfo;
  const {
    wallet: account,
    address,
    txTypeInProgress,
    signAndBroadcast,
    transactionContext,
  } = useWallet();
  const { onOpenWalletSelect } = useWalletSelect();

  const [myPoolsRef, { height: myPoolsHeight }] =
    useDimension<HTMLDivElement>();

  const [myPositionsRef, { height: myPositionsHeight }] =
    useDimension<HTMLDivElement>();

  // create pool dialog
  const [isCreatingPool, setIsCreatingPool] = useState(false);
  const openCreatePool = useCallback(() => {
    if (!address) {
      onOpenWalletSelect({
        walletOptions: [{ walletType: "cosmos", chainId }],
        // Auto-open the create-pool modal once the wallet connects, so a
        // disconnected user who clicks Create Pool doesn't have to click again.
        onConnect: () => setIsCreatingPool(true),
      });
      return;
    }
    setIsCreatingPool(true);
  }, [address, chainId, onOpenWalletSelect]);
  const closeCreatePool = useCallback(() => setIsCreatingPool(false), []);

  const createPoolConfig = useCreatePoolConfig(address ?? "");

  // pool quick action modals
  const [addLiquidityModalPool, setAddLiquidityModalPool] = useState<{
    id: string;
    /** Known pool type, when available, to render the correct add-liquidity UI without waiting on a refetch. */
    type?: PoolType;
  } | null>(null);

  const quickActionProps = {
    quickAddLiquidity: useCallback(
      (poolId: string, poolType: PoolType) =>
        setAddLiquidityModalPool({ id: poolId, type: poolType }),
      []
    ),
  };

  const onCreatePool = useCallback(async () => {
    try {
      if (createPoolConfig.poolType === "weighted") {
        await prepareCreateBalancerPoolMsg(
          transactionContext,
          createPoolConfig.swapFee,
          createPoolConfig.assets.map((asset) => {
            if (!asset.percentage)
              throw new Error(
                "Pool config with poolType of weighted doesn't include asset percentage"
              );

            return {
              weight: new Dec(asset.percentage)
                .mul(DecUtils.getTenExponentNInPrecisionRange(4))
                .truncate()
                .toString(),
              token: {
                amount: asset.amountConfig.amount,
                currency: asset.amountConfig.sendCurrency,
              },
            };
          }),
          undefined,
          () => {
            setIsCreatingPool(false);
          }
        ).then((prepared) => signAndBroadcast(...prepared));
      } else if (createPoolConfig.poolType === "stable") {
        const scalingFactorController =
          createPoolConfig.scalingFactorControllerAddress
            ? createPoolConfig.scalingFactorControllerAddress
            : undefined;
        await prepareCreateStableswapPoolMsg(
          transactionContext,
          createPoolConfig.swapFee,
          createPoolConfig.assets.map((asset) => {
            if (!asset.scalingFactor)
              throw new Error(
                "Pool config with poolType of stable doesn't include scaling factors"
              );

            return {
              scalingFactor: asset.scalingFactor,
              token: {
                amount: asset.amountConfig.amount,
                currency: asset.amountConfig.sendCurrency,
              },
            };
          }),
          scalingFactorController,
          undefined,
          () => {
            setIsCreatingPool(false);
          }
        ).then((prepared) => signAndBroadcast(...prepared));
      }
    } catch (e) {
      setIsCreatingPool(false);
      console.error(e);
    }
  }, [
    createPoolConfig.poolType,
    createPoolConfig.swapFee,
    createPoolConfig.assets,
    createPoolConfig.scalingFactorControllerAddress,
    transactionContext,
    signAndBroadcast,
  ]);

  return (
    <main className="m-auto max-w-container px-8 pt-8 md:px-3 md:pt-4">
      <NextSeo
        title={t("seo.pools.title")}
        description={t("seo.pools.description")}
      />
      <CreatePoolModal
        isOpen={isCreatingPool}
        onRequestClose={closeCreatePool}
        title={t("pools.createPool.title")}
        createPoolConfig={createPoolConfig}
        isSendingMsg={!account || txTypeInProgress !== ""}
        onCreatePool={onCreatePool}
        onUseExistingPool={useCallback((poolId: string) => {
          setIsCreatingPool(false);
          setAddLiquidityModalPool({ id: poolId });
        }, [])}
      />
      {addLiquidityModalPool && (
        <AddLiquidityModal
          title={t("addLiquidity.titleInPool", {
            poolId: addLiquidityModalPool.id,
          })}
          poolId={addLiquidityModalPool.id}
          poolType={addLiquidityModalPool.type}
          isOpen={true}
          onRequestClose={() => setAddLiquidityModalPool(null)}
        />
      )}
      {address && (
        <>
          <section className="pb-[3.75rem]" ref={myPositionsRef}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h5>{t("clPositions.yourPositions")}</h5>
              <CollectAllRewardsButton className="subtitle1 w-fit" size="md" />
            </div>
            <MyPositionsSection />
          </section>
          <section className="pb-[3.75rem]" ref={myPoolsRef}>
            <h5 className="md:px-3">{t("pools.myPools")}</h5>
            <MyPoolsCardsGrid />
          </section>
        </>
      )}
      <section>
        <AllPoolsTable
          topOffset={address ? myPositionsHeight + myPoolsHeight : 0}
          onCreatePool={openCreatePool}
          {...quickActionProps}
        />
      </section>
    </main>
  );
});

const ISR_PREFETCH_TIMEOUT_MS = 4_000;

export const getStaticProps: GetStaticProps = async () => {
  try {
    const [
      { getPools, superjson },
      { timeout },
      { AssetLists },
      { ChainList },
    ] = await Promise.all([
      import("@osmosis-labs/server"),
      import("@osmosis-labs/utils"),
      import("~/config/generated/asset-lists"),
      import("~/config/generated/chain-list"),
    ]);

    const firstPage = await timeout(
      () =>
        getPools({
          assetLists: AssetLists,
          chainList: ChainList,
          minLiquidityUsd: DEFAULT_ALL_POOLS_QUERY_INPUT.minLiquidityUsd,
          types: DEFAULT_ALL_POOLS_QUERY_INPUT.types,
          incentives: DEFAULT_ALL_POOLS_QUERY_INPUT.incentiveTypes,
          pagination: {
            cursor: 0,
            limit: DEFAULT_ALL_POOLS_QUERY_INPUT.limit,
          },
          sort: DEFAULT_ALL_POOLS_QUERY_INPUT.sort,
        }),
      ISR_PREFETCH_TIMEOUT_MS,
      "poolsIsrFirstPage"
    )();

    if (!firstPage.items.length) {
      return { props: {}, revalidate: 60 };
    }

    const queryClient = new QueryClient();
    queryClient.setQueryData(
      getQueryKey(
        api.edge.pools.getPools,
        DEFAULT_ALL_POOLS_QUERY_INPUT,
        "infinite"
      ),
      {
        pages: [firstPage],
        pageParams: [0],
      }
    );

    return {
      props: {
        trpcState: superjson.serialize(dehydrate(queryClient)),
      },
      revalidate: 60,
    };
  } catch {
    return {
      props: {},
      revalidate: 60,
    };
  }
};

export default Pools;
