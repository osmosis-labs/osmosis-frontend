import { useQueryClient } from "@tanstack/react-query";
import React, { PropsWithChildren, useEffect, useState } from "react";
import { toast } from "react-toastify";

import { displayToast, ToastType } from "~/components/alert";
import { Button } from "~/components/ui/button";
import { useTranslation } from "~/hooks";
import { RootStore } from "~/stores/root";
import { getTransferHistoryStore } from "~/stores/transfer-history-instance";
import { type TRPCUtils, useTRPC } from "~/utils/trpc";

export const storeContext = React.createContext<RootStore | null>(null);

/** Once data is invalidated, React Query will automatically refetch data
 *  when the dependent component becomes visible. */
export function refetchUserQueries({ api, queryClient }: TRPCUtils) {
  void queryClient.invalidateQueries(api.edge.assets.getUserAsset.pathFilter());
  void queryClient.invalidateQueries(
    api.edge.assets.getUserAssets.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.assets.getUserMarketAsset.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.assets.getUserAssetsTotal.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.assets.getUserBridgeAsset.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.assets.getUserBridgeAssets.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.staking.getUserDelegations.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.staking.getUserUnbondingDelegations.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.staking.getUserDelegationRewards.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.staking.getUserValidatorPreferences.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.staking.getUserDelegatorValidators.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.local.concentratedLiquidity.getUserPositions.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.local.concentratedLiquidity.getPositionDetails.pathFilter()
  );
  void queryClient.invalidateQueries(api.edge.pools.getSharePool.pathFilter());
  void queryClient.invalidateQueries(api.edge.pools.getPool.pathFilter());
  void queryClient.invalidateQueries(
    api.edge.pools.getUserSharePool.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.pools.getSharePoolBondDurations.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.local.balances.getUserBalances.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.local.bridgeTransfer.getSupportedAssetsBalances.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.edge.assets.getImmersiveBridgeAssets.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.local.orderbooks.getAllOrdersSQS.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.local.portfolio.getPortfolioAssets.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.local.portfolio.getForcedMigrationHoldings.pathFilter()
  );
  void queryClient.invalidateQueries(
    api.local.portfolio.getPortfolioOverTime.pathFilter()
  );
  // Add delay before invalidating transactions since it can take a few seconds
  // for transactions to be indexed in the backend after broadcast
  setTimeout(() => {
    void queryClient.invalidateQueries(
      api.edge.transactions.getTransactions.pathFilter()
    );
  }, 8_000);
}

const EXCEEDS_1CT_NETWORK_FEE_LIMIT_TOAST_ID = "exceeds-1ct-network-fee-limit";

export const StoreProvider = ({ children }: PropsWithChildren) => {
  const api = useTRPC();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const [rootStore] = useState(
    () =>
      new RootStore({
        txEvents: {
          onFulfill: () => refetchUserQueries({ api, queryClient }),

          /**
           * This event is triggered when the network fee limit is exceeded.
           * In this case we prompt the user to change the network fee limit
           * if he wants to continue with the one-click trading session.
           */
          onExceeds1CTNetworkFeeLimit: ({ finish, continueTx }) => {
            displayToast(
              {
                titleTranslationKey: "oneClickTrading.toast.networkFeeTooHigh",
                captionElement: (
                  <div className="flex flex-col items-start">
                    <Button
                      variant="link"
                      className="!h-auto self-start !px-0 !py-0  text-wosmongton-300"
                      onClick={() => {
                        toast.dismiss(EXCEEDS_1CT_NETWORK_FEE_LIMIT_TOAST_ID);
                        continueTx();
                      }}
                    >
                      {t("oneClickTrading.toast.continueWithWallet")}
                    </Button>
                  </div>
                ),
              },
              ToastType.ONE_CLICK_TRADING,
              {
                toastId: EXCEEDS_1CT_NETWORK_FEE_LIMIT_TOAST_ID,
                onClose: () => {
                  finish();
                },
                autoClose: 20_000,
              }
            );
          },
        },
      })
  );

  // Transfer history lives outside the root store; it invalidates the same
  // tRPC queries when a bridge transfer completes.
  useEffect(() => {
    getTransferHistoryStore().setOnAccountTransferSuccess(() =>
      refetchUserQueries({ api, queryClient })
    );
  }, [api, queryClient]);

  return (
    <storeContext.Provider value={rootStore}>{children}</storeContext.Provider>
  );
};

export const useStore = () => {
  const store = React.useContext(storeContext);
  if (!store) {
    throw new Error("You have forgot to use StoreProvider");
  }
  return store;
};
