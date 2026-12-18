import {
  prepareCreateBalancerPoolMsg,
  prepareCreateStableswapPoolMsg,
} from "@osmosis-labs/tx";
import { Dec, DecUtils } from "@osmosis-labs/unit";
import type { NextPage } from "next";
import Head from "next/head";
import { generateNextSeo } from "next-seo/pages";
import { memo, useCallback, useState } from "react";

import { AllPoolsTable } from "~/components/complex/all-pools-table";
import { CollectAllRewardsButton } from "~/components/complex/collect-all-rewards-button";
import { MyPoolsCardsGrid } from "~/components/complex/my-pools-card-grid";
import { MyPositionsSection } from "~/components/complex/my-positions-section";
import { PoolType } from "~/components/complex/pools-table";
import { OsmosisChainInfo } from "~/config/chain";
import {
  useCreatePoolConfig,
  useDimension,
  useTranslation,
  useWalletSelect,
} from "~/hooks";
import { useWallet } from "~/hooks/use-wallet";
import { AddLiquidityModal, CreatePoolModal } from "~/modals";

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
      <Head>
        {generateNextSeo({
          title: t("seo.pools.title"),
          description: t("seo.pools.description"),
        })}
      </Head>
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

export default Pools;
