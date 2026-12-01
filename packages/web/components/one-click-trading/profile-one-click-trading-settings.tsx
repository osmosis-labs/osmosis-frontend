import dayjs from "dayjs";
import { useMemo } from "react";

import { displayErrorRemovingSessionToast } from "~/components/alert/one-click-trading-toasts";
import { isRejectedTxErrorMessage } from "~/components/alert/prettify";
import { OneClickTradingSettings } from "~/components/one-click-trading/one-click-trading-settings";
import { useOneClickTradingParams, useOneClickTradingSession } from "~/hooks";
import { useCreateOneClickTradingSession } from "~/hooks/mutations/one-click-trading";
import { getOrphanedOneClickTradingSessions } from "~/hooks/mutations/one-click-trading/use-create-one-click-trading-session";
import {
  useRemoveOneClickTradingSession,
  useRemoveOrphanedOneClickTradingSessions,
} from "~/hooks/mutations/one-click-trading/use-remove-one-click-trading-session";
import { useWallet } from "~/hooks/use-wallet";
import { api } from "~/utils/trpc";

export const ProfileOneClickTradingSettings = ({
  onGoBack,
  onClose,
}: {
  onGoBack: () => void;
  onClose: () => void;
}) => {
  const { oneClickTradingInfo, isOneClickTradingEnabled, isLoadingInfo } =
    useOneClickTradingSession();
  const { address } = useWallet();

  const shouldFetchSessionAuthenticator = !!address && !!oneClickTradingInfo;
  const {
    data: sessionAuthenticator,
    isLoading: isLoadingSessionAuthenticator,
  } = api.local.oneClickTrading.getSessionAuthenticator.useQuery(
    {
      userOsmoAddress: address ?? "",
      publicKey: oneClickTradingInfo?.publicKey ?? "",
    },
    {
      enabled: shouldFetchSessionAuthenticator,
      gcTime: 15_000, // 15 seconds
      staleTime: 15_000, // 15 seconds
      retry: false,
    }
  );

  /**
   * With no usable session in this browser, look for live 1CT sessions on the
   * account that this browser can't use (site data cleared, another device),
   * so the user can end them.
   */
  const shouldFetchOrphanedSessions = !!address && !isOneClickTradingEnabled;
  const { data: accountAuthenticators } =
    api.local.oneClickTrading.getAuthenticators.useQuery(
      { userOsmoAddress: address ?? "" },
      {
        enabled: shouldFetchOrphanedSessions,
        staleTime: 15_000,
        retry: false,
      }
    );
  const orphanedSessions = useMemo(() => {
    if (!shouldFetchOrphanedSessions || !accountAuthenticators) return [];
    return getOrphanedOneClickTradingSessions({
      authenticators: accountAuthenticators.authenticators,
      currentPublicKey: oneClickTradingInfo?.publicKey,
      nowUnixSeconds: dayjs().unix(),
    }).live;
  }, [
    accountAuthenticators,
    oneClickTradingInfo?.publicKey,
    shouldFetchOrphanedSessions,
  ]);
  const removeOrphanedSessions = useRemoveOrphanedOneClickTradingSessions({
    queryOptions: {
      onError: (e) => {
        if (!isRejectedTxErrorMessage({ message: (e as Error)?.message })) {
          displayErrorRemovingSessionToast();
        }
      },
    },
  });

  const create1CTSession = useCreateOneClickTradingSession({
    queryOptions: {
      onSuccess: () => {
        onGoBack();
      },
    },
  });
  const removeSession = useRemoveOneClickTradingSession();

  const {
    transaction1CTParams,
    setTransaction1CTParams,
    spendLimitTokenDecimals,
    reset: reset1CTParams,
  } = useOneClickTradingParams({
    oneClickTradingInfo,
    defaultIsOneClickEnabled: isOneClickTradingEnabled ? true : false,
  });

  return (
    <OneClickTradingSettings
      transaction1CTParams={transaction1CTParams}
      setTransaction1CTParams={setTransaction1CTParams}
      isLoading={
        isLoadingInfo ||
        (shouldFetchSessionAuthenticator
          ? isLoadingSessionAuthenticator
          : false)
      }
      isSendingTx={create1CTSession.isPending}
      onStartTrading={() => {
        create1CTSession.mutate(
          {
            spendLimitTokenDecimals,
            transaction1CTParams,
            /**
             * If the user has an existing session, remove it and add the new one.
             */
            additionalAuthenticatorsToRemove: sessionAuthenticator
              ? [BigInt(sessionAuthenticator.id)]
              : undefined,
          },
          {
            onSuccess: () => {
              onGoBack();
            },
          }
        );
      }}
      onGoBack={() => {
        reset1CTParams();
        onGoBack();
      }}
      onClose={onClose}
      hasExistingSession={isOneClickTradingEnabled}
      onEndSession={() => {
        const rollback = () => {
          if (!transaction1CTParams) return;
          setTransaction1CTParams({
            ...transaction1CTParams,
            isOneClickEnabled: true,
          });
        };

        if (!oneClickTradingInfo) {
          displayErrorRemovingSessionToast();
          rollback();
          throw new Error("oneClickTradingInfo is undefined");
        }

        removeSession.mutate(
          {
            authenticatorId: oneClickTradingInfo?.authenticatorId,
          },
          {
            onSuccess: () => {
              onGoBack();
            },
            onError: (e) => {
              const error = e as Error;
              rollback();
              if (!isRejectedTxErrorMessage({ message: error?.message })) {
                displayErrorRemovingSessionToast();
              }
            },
          }
        );
      }}
      isEndingSession={removeSession.isPending}
      orphanedSessionEndUnix={
        orphanedSessions.length > 0
          ? Math.max(...orphanedSessions.map(({ endUnix }) => endUnix))
          : undefined
      }
      onEndOrphanedSessions={() =>
        removeOrphanedSessions.mutate({
          authenticatorIds: orphanedSessions.map(({ id }) => id),
        })
      }
      isEndingOrphanedSessions={removeOrphanedSessions.isPending}
    />
  );
};
