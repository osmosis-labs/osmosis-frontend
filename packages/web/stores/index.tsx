import React, { PropsWithChildren, useEffect, useState } from "react";
import { toast } from "react-toastify/unstyled";

import { displayToast, ToastType } from "~/components/alert";
import { Button } from "~/components/ui/button";
import { useTranslation } from "~/hooks";
import { RootStore } from "~/stores/root";
import { getTransferHistoryStore } from "~/stores/transfer-history-instance";
import { api } from "~/utils/trpc";

export const storeContext = React.createContext<RootStore | null>(null);

/** Once data is invalidated, React Query will automatically refetch data
 *  when the dependent component becomes visible. */
export function refetchUserQueries(apiUtils: ReturnType<typeof api.useUtils>) {
  apiUtils.edge.assets.getUserAsset.invalidate();
  apiUtils.edge.assets.getUserAssets.invalidate();
  apiUtils.edge.assets.getUserMarketAsset.invalidate();
  apiUtils.edge.assets.getUserAssetsTotal.invalidate();
  apiUtils.edge.assets.getUserBridgeAsset.invalidate();
  apiUtils.edge.assets.getUserBridgeAssets.invalidate();
  apiUtils.edge.staking.getUserDelegations.invalidate();
  apiUtils.edge.staking.getUserUnbondingDelegations.invalidate();
  apiUtils.edge.staking.getUserDelegationRewards.invalidate();
  apiUtils.edge.staking.getUserValidatorPreferences.invalidate();
  apiUtils.edge.staking.getUserDelegatorValidators.invalidate();
  apiUtils.local.concentratedLiquidity.getUserPositions.invalidate();
  apiUtils.local.concentratedLiquidity.getPositionDetails.invalidate();
  apiUtils.edge.pools.getSharePool.invalidate();
  apiUtils.edge.pools.getPool.invalidate();
  apiUtils.edge.pools.getUserSharePool.invalidate();
  apiUtils.edge.pools.getSharePoolBondDurations.invalidate();
  apiUtils.local.balances.getUserBalances.invalidate();
  apiUtils.local.bridgeTransfer.getSupportedAssetsBalances.invalidate();
  apiUtils.edge.assets.getImmersiveBridgeAssets.invalidate();
  apiUtils.local.orderbooks.getAllOrdersSQS.invalidate();
  apiUtils.local.portfolio.getPortfolioAssets.invalidate();
  apiUtils.local.portfolio.getForcedMigrationHoldings.invalidate();
  apiUtils.local.portfolio.getPortfolioOverTime.invalidate();
  // Add delay before invalidating transactions since it can take a few seconds
  // for transactions to be indexed in the backend after broadcast
  setTimeout(() => {
    apiUtils.edge.transactions.getTransactions.invalidate();
  }, 8_000);
}

const EXCEEDS_1CT_NETWORK_FEE_LIMIT_TOAST_ID = "exceeds-1ct-network-fee-limit";

export const StoreProvider = ({ children }: PropsWithChildren) => {
  const apiUtils = api.useUtils();
  const { t } = useTranslation();
  const [rootStore] = useState(
    () =>
      new RootStore({
        txEvents: {
          onFulfill: () => refetchUserQueries(apiUtils),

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
      refetchUserQueries(apiUtils)
    );
  }, [apiUtils]);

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
