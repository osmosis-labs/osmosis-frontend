import type { OneClickTradingInfo } from "@osmosis-labs/tx";
import { makeRemoveAuthenticatorMsg } from "@osmosis-labs/tx";
import { OneClickTradingTransactionParams } from "@osmosis-labs/types";
import { Dec, PricePretty } from "@osmosis-labs/unit";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo } from "react";
import { useAsync, useLocalStorage } from "react-use";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { makeCreate1CTSessionMessage } from "~/hooks/mutations/one-click-trading";
import {
  OneClickTradingParamsChanges,
  useOneClickTradingParams,
} from "~/hooks/one-click-trading/use-one-click-trading-params";
import { useOneClickTradingSession } from "~/hooks/one-click-trading/use-one-click-trading-session";
import { useWallet } from "~/hooks/use-wallet";
import { trimPlaceholderZeros } from "~/utils/number";
import { useTRPC } from "~/utils/trpc";

const use1CTSwapReviewStore = create<{
  transaction1CTParams?: OneClickTradingTransactionParams;
  spendLimitTokenDecimals?: number;
  changes?: OneClickTradingParamsChanges;
  setTransaction1CTParams: (
    transaction1CTParams: OneClickTradingTransactionParams | undefined
  ) => void;
  setSpendLimitTokenDecimals: (
    spendLimitTokenDecimals: number | undefined
  ) => void;
  setChanges: (changes: OneClickTradingParamsChanges | undefined) => void;
}>((set) => ({
  spendLimitTokenDecimals: undefined,
  transaction1CTParams: undefined,
  changes: undefined,
  setTransaction1CTParams: (transaction1CTParams) =>
    set({ transaction1CTParams }),
  setSpendLimitTokenDecimals: (spendLimitTokenDecimals) =>
    set({ spendLimitTokenDecimals }),
  setChanges: (changes) => set({ changes }),
}));

export function useOneClickTradingSwapReview({
  enabled,
}: {
  enabled: boolean;
}) {
  const [previousIsOneClickEnabled, setPreviousIsOneClickEnabled] =
    useLocalStorage("previous-one-click-enabled", false);

  const {
    isOneClickTradingEnabled: isEnabled,
    isOneClickTradingExpired: isExpired,
    oneClickTradingInfo,
    isLoadingInfo,
  } = useOneClickTradingSession();

  const {
    transaction1CTParams: transactionParams,
    setTransaction1CTParams: setTransactionParams,
    spendLimitTokenDecimals,
    reset: resetParams,
    changes,
    setChanges,
  } = useOneClickTradingParams({
    oneClickTradingInfo,
    // An active session always reads as on, whatever the stored choice says.
    defaultIsOneClickEnabled: isEnabled ? true : previousIsOneClickEnabled,
  });

  const { wouldExceedSpendLimit, remainingSpendLimit } =
    useOneClickRemainingSpendLimit({
      enabled: isEnabled,
      transactionParams,
      oneClickTradingInfo,
    });

  const isLoading = isLoadingInfo;

  useEffect(() => {
    if (enabled) {
      use1CTSwapReviewStore
        .getState()
        .setTransaction1CTParams(transactionParams);
    }
  }, [transactionParams, enabled]);

  useEffect(() => {
    if (enabled) {
      use1CTSwapReviewStore
        .getState()
        .setSpendLimitTokenDecimals(spendLimitTokenDecimals);
    }
  }, [enabled, spendLimitTokenDecimals]);

  useEffect(() => {
    if (enabled) {
      use1CTSwapReviewStore.getState().setChanges(changes);
    }
  }, [enabled, changes]);

  useEffect(() => {
    if (!enabled) {
      const state = use1CTSwapReviewStore.getState();
      resetParams();
      state.setTransaction1CTParams(undefined);
      state.setSpendLimitTokenDecimals(undefined);
      state.setChanges(undefined);
    }
  }, [enabled, resetParams]);

  return {
    isEnabled,
    isExpired,
    isLoading,
    changes,
    setChanges,
    transactionParams,
    wouldExceedSpendLimit,
    remainingSpendLimit,
    setTransactionParams,
    resetParams,
    setPreviousIsOneClickEnabled,
  };
}

export function use1CTSwapReviewMessages() {
  const api = useTRPC();
  const queryClient = useQueryClient();

  const { address } = useWallet();

  const { transaction1CTParams, spendLimitTokenDecimals, changes } =
    use1CTSwapReviewStore(
      useShallow((state) => ({
        transaction1CTParams: state.transaction1CTParams,
        spendLimitTokenDecimals: state.spendLimitTokenDecimals,
        changes: state.changes,
      }))
    );

  const { oneClickTradingInfo, isOneClickTradingEnabled, isLoadingInfo } =
    useOneClickTradingSession();

  const shouldFetchExistingSessionAuthenticator =
    !!address && !!oneClickTradingInfo;

  const enabledFetchingSessionAuthenticator =
    isOneClickTradingEnabled && shouldFetchExistingSessionAuthenticator;

  const {
    data: sessionAuthenticator,
    isLoading: isLoadingSessionAuthenticator,
    error: sessionAuthenticatorError,
  } = useQuery(
    api.local.oneClickTrading.getSessionAuthenticator.queryOptions(
      {
        userOsmoAddress: address ?? "",
        publicKey: oneClickTradingInfo?.publicKey ?? "",
      },
      {
        enabled: enabledFetchingSessionAuthenticator,
        gcTime: 15_000, // 15 seconds
        staleTime: 15_000, // 15 seconds
        retry: false,
      }
    )
  );

  const shouldSend1CTTx = useMemo(() => {
    if (isOneClickTradingEnabled && (changes ?? []).length === 0) return false;
    if (transaction1CTParams?.isOneClickEnabled) return true;
    return false;
  }, [transaction1CTParams, changes, isOneClickTradingEnabled]);

  const { value: oneClickMessages, loading: isLoadingOneClickMessages } =
    useAsync(async () => {
      if (
        !transaction1CTParams ||
        !spendLimitTokenDecimals ||
        !address ||
        !shouldSend1CTTx
      )
        return undefined;

      if (transaction1CTParams.isOneClickEnabled) {
        const result = await makeCreate1CTSessionMessage({
          trpcUtils: { api, queryClient },
          transaction1CTParams,
          spendLimitTokenDecimals,
          userOsmoAddress: address,
          /**
           * If the user has an existing session, remove it and add the new one.
           */
          additionalAuthenticatorsToRemove: sessionAuthenticator
            ? [BigInt(sessionAuthenticator.id)]
            : undefined,
        });
        return { type: "create-1ct-session" as const, ...result };
      }

      return {
        type: "remove-1ct-session" as const,
        authenticatorId: oneClickTradingInfo!.authenticatorId,
        msgs: [
          await makeRemoveAuthenticatorMsg({
            id: BigInt(oneClickTradingInfo!.authenticatorId),
            sender: address,
          }),
        ],
      };
    }, [
      address,
      api,
      queryClient,
      oneClickTradingInfo,
      sessionAuthenticator,
      shouldSend1CTTx,
      spendLimitTokenDecimals,
      transaction1CTParams,
    ]);
  const isLoading = shouldSend1CTTx
    ? isLoadingOneClickMessages ||
      (shouldFetchExistingSessionAuthenticator &&
      !sessionAuthenticatorError &&
      enabledFetchingSessionAuthenticator
        ? isLoadingSessionAuthenticator
        : false) ||
      isLoadingInfo
    : false;

  return {
    oneClickMessages,
    shouldSend1CTTx,
    isLoadingOneClickMessages: isLoading,
  };
}

function useOneClickRemainingSpendLimit({
  enabled = true,
  transactionParams,
  oneClickTradingInfo,
}: {
  enabled?: boolean;
  transactionParams?: OneClickTradingTransactionParams;
  oneClickTradingInfo?: OneClickTradingInfo;
}) {
  const api = useTRPC();
  const { data: amountSpentData } = useQuery(
    api.local.oneClickTrading.getAmountSpent.queryOptions(
      {
        authenticatorId: oneClickTradingInfo?.authenticatorId ?? "",
        userOsmoAddress: oneClickTradingInfo?.userOsmoAddress ?? "",
      },
      {
        enabled: enabled && !!oneClickTradingInfo,
      }
    )
  );

  const remainingSpendLimit = useMemo(
    () =>
      transactionParams?.spendLimit && amountSpentData?.amountSpent
        ? formatSpendLimit(
            transactionParams.spendLimit.sub(amountSpentData.amountSpent)
          )
        : undefined,
    [transactionParams, amountSpentData]
  );

  const wouldExceedSpendLimit = useCallback(
    ({
      wantToSpend,
      maybeWouldSpendTotal,
    }: {
      wantToSpend: Dec;
      maybeWouldSpendTotal?: Dec;
    }) => {
      if (!enabled) return false;
      if (wantToSpend.isZero()) return false;

      const spendLimit = transactionParams?.spendLimit?.toDec() ?? new Dec(0);
      const amountSpent = amountSpentData?.amountSpent?.toDec() ?? new Dec(0);
      /**
       * If we have simulation results then we use the exact amount that would be spent
       * if not we provide a fallback by adding already spent amount and the next spending
       * (the fallback ignores the fact that for some tokens, the value is not included in the spend limit)
       */
      const wouldSpend = maybeWouldSpendTotal ?? amountSpent.add(wantToSpend);

      return wouldSpend.gt(spendLimit);
    },
    [amountSpentData?.amountSpent, enabled, transactionParams?.spendLimit]
  );

  return {
    amountSpent: amountSpentData?.amountSpent,
    remainingSpendLimit,
    wouldExceedSpendLimit,
  };
}

export function formatSpendLimit(price: PricePretty | undefined) {
  return `${price?.symbol}${trimPlaceholderZeros(
    price?.toDec().toString(2) ?? ""
  )}`;
}
