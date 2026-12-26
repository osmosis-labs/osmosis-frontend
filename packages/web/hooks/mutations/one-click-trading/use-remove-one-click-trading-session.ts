import type { DeliverTxResponse } from "@osmosis-labs/tx";
import { makeRemoveAuthenticatorMsg } from "@osmosis-labs/tx";
import { useMutation, UseMutationOptions } from "@tanstack/react-query";

import { displayToast, ToastType } from "~/components/alert";
import { isRejectedTxErrorMessage } from "~/components/alert/prettify";
import { OsmosisChainInfo } from "~/config/chain";
import { useWallet } from "~/hooks/use-wallet";
import { api } from "~/utils/trpc";

type UseRemoveOneClickTradingMutationOptions = Omit<
  UseMutationOptions<void, unknown, { authenticatorId: string }, unknown>,
  "mutationFn"
>;

export async function onEnd1CTSession({
  walletApi,
  authenticatorId,
}: {
  walletApi: Pick<
    ReturnType<typeof useWallet>,
    | "getOneClickTradingInfo"
    | "setOneClickTradingInfo"
    | "setShouldUseOneClickTrading"
  >;
  authenticatorId: string;
}) {
  const oneClickTradingInfo = await walletApi.getOneClickTradingInfo();

  if (oneClickTradingInfo?.authenticatorId === authenticatorId) {
    await walletApi.setOneClickTradingInfo(undefined);
    await walletApi.setShouldUseOneClickTrading({ nextValue: false });
    displayToast(
      {
        titleTranslationKey: "oneClickTrading.toast.oneClickTradingDisabled",
        captionTranslationKey: "oneClickTrading.toast.sessionEnded",
      },
      ToastType.ONE_CLICK_TRADING
    );
  }
}

/**
 * Whether a failed remove tx failed because the session is already gone, for
 * example ended from another browser. Checked against a fresh authenticator
 * list, because the chain's "does not exist" error doesn't reach the client
 * through every path (fee simulation errors are replaced with a generic one).
 */
async function isSessionAlreadyEnded({
  error,
  authenticatorId,
  userOsmoAddress,
  apiUtils,
}: {
  error: unknown;
  authenticatorId: string;
  userOsmoAddress: string;
  apiUtils: ReturnType<typeof api.useUtils>;
}) {
  if (isRejectedTxErrorMessage({ message: (error as Error)?.message })) {
    return false;
  }
  const { authenticators } =
    await apiUtils.local.oneClickTrading.getAuthenticators.fetch(
      { userOsmoAddress },
      { staleTime: 0 }
    );
  return !authenticators.some(({ id }) => id === authenticatorId);
}

/**
 * Ends 1-Click Trading sessions that aren't stored in this browser (for
 * example after site data was cleared, or a session started on another
 * device). The local session, if any, is untouched.
 */
export const useRemoveOrphanedOneClickTradingSessions = ({
  queryOptions,
}: {
  queryOptions?: Omit<
    UseMutationOptions<void, unknown, { authenticatorIds: string[] }, unknown>,
    "mutationFn"
  >;
} = {}) => {
  const { signAndBroadcast, getChainWallet } = useWallet();
  const apiUtils = api.useUtils();

  return useMutation({
    ...queryOptions,
    mutationFn: async ({
      authenticatorIds,
    }: {
      authenticatorIds: string[];
    }) => {
      const userOsmoAddress = getChainWallet(OsmosisChainInfo.chainId).address;

      if (!userOsmoAddress) {
        throw new Error("User Osmo address not found");
      }
      if (authenticatorIds.length === 0) return;

      const msgs = await Promise.all(
        authenticatorIds.map((id) =>
          makeRemoveAuthenticatorMsg({
            id: BigInt(id),
            sender: userOsmoAddress,
          })
        )
      );

      const authenticatorsQuery =
        apiUtils.local.oneClickTrading.getAuthenticators;

      try {
        await new Promise<DeliverTxResponse>((resolve, reject) => {
          signAndBroadcast(
            "addOrRemoveAuthenticators",
            msgs,
            "",
            undefined,
            { preferNoSetFee: true },
            {
              onFulfill: (tx) => {
                if (tx.code === 0) {
                  resolve(tx);
                } else {
                  reject(new Error("Transaction failed"));
                }
              },
            }
          ).catch((error) => {
            reject(error);
          });
        });
      } catch (error) {
        // With several ids, one missing id fails the whole tx and the others
        // are still onchain, so only a single-id removal counts as done.
        const alreadyEnded =
          authenticatorIds.length === 1 &&
          (await isSessionAlreadyEnded({
            error,
            authenticatorId: authenticatorIds[0],
            userOsmoAddress,
            apiUtils,
          }));
        if (!alreadyEnded) throw error;
      }

      // REST nodes can trail the RPC node that confirmed this tx, so refetching
      // now can bring the ended session back. Drop it from the cache and let the
      // next mount or focus refetch the list.
      authenticatorsQuery.setData(
        { userOsmoAddress },
        (previous) =>
          previous && {
            authenticators: previous.authenticators.filter(
              ({ id }) => !authenticatorIds.includes(id)
            ),
          }
      );
      await authenticatorsQuery.invalidate(
        { userOsmoAddress },
        { refetchType: "none" }
      );
    },
  });
};

export const useRemoveOneClickTradingSession = ({
  queryOptions,
}: {
  queryOptions?: UseRemoveOneClickTradingMutationOptions;
} = {}) => {
  const walletApi = useWallet();
  const { signAndBroadcast, getChainWallet } = walletApi;
  const apiUtils = api.useUtils();

  return useMutation({
    ...queryOptions,
    mutationFn: async ({ authenticatorId }: { authenticatorId: string }) => {
      const userOsmoAddress = getChainWallet(OsmosisChainInfo.chainId).address;

      if (!userOsmoAddress) {
        throw new Error("User Osmo address not found");
      }

      const msg = await makeRemoveAuthenticatorMsg({
        id: BigInt(authenticatorId),
        sender: userOsmoAddress,
      });

      try {
        await new Promise<DeliverTxResponse>((resolve, reject) => {
          signAndBroadcast(
            "addOrRemoveAuthenticators",
            [msg],
            "",
            undefined,
            { preferNoSetFee: true },
            {
              onFulfill: (tx) => {
                if (tx.code === 0) {
                  resolve(tx);
                } else {
                  reject(new Error("Transaction failed"));
                }
              },
            }
          ).catch((error) => {
            reject(error);
          });
        });
      } catch (error) {
        // Ended from another browser: clear the local session too, or this
        // browser keeps showing 1-Click Trading as on and can't turn it off.
        if (
          !(await isSessionAlreadyEnded({
            error,
            authenticatorId,
            userOsmoAddress,
            apiUtils,
          }))
        ) {
          throw error;
        }
      }

      await onEnd1CTSession({ walletApi, authenticatorId });
    },
  });
};
