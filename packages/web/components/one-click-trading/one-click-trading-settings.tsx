import { makeRemoveAuthenticatorMsg } from "@osmosis-labs/tx";
import { OneClickTradingTransactionParams } from "@osmosis-labs/types";
import { Dec, PricePretty } from "@osmosis-labs/unit";
import {
  InsufficientBalanceForFeeError,
  noop,
  runIfFn,
} from "@osmosis-labs/utils";
import classNames from "classnames";
import dayjs from "dayjs";
import Image from "next/image";
import React, {
  Dispatch,
  FunctionComponent,
  SetStateAction,
  useState,
} from "react";
import { useAsync } from "react-use";

import { Icon } from "~/components/assets";
import { Spinner } from "~/components/loaders";
import { SkeletonLoader } from "~/components/loaders/skeleton-loader";
import {
  getSessionPeriodTranslationKey,
  SessionPeriodScreen,
} from "~/components/one-click-trading/screens/session-period-screen";
import { SpendLimitScreen } from "~/components/one-click-trading/screens/spend-limit-screen";
import { Screen, ScreenManager } from "~/components/screen-manager";
import { Button, buttonVariants, GoBackButton } from "~/components/ui/button";
import { Switch } from "~/components/ui/switch";
import { OsmosisChainInfo } from "~/config/chain";
import {
  OneClickTradingParamsChanges,
  useDisclosure,
  useOneClickTradingSession,
  useTranslation,
} from "~/hooks";
import { formatSpendLimit } from "~/hooks/one-click-trading/use-one-click-trading-swap-review";
import { useEstimateTxFees } from "~/hooks/use-estimate-tx-fees";
import { useWalletPrompt } from "~/hooks/use-wallet-prompt";
import { ModalBase, ModalCloseButton } from "~/modals";
import { displayHumanizedTime, humanizeTime } from "~/utils/date";
import { api } from "~/utils/trpc";

type Classes = "root";

enum SettingsScreens {
  Main = "main",
  SpendLimit = "spendLimit",
  SessionPeriod = "sessionPeriod",
}

type BaseOneClickTradingSettingsProps = {
  classes?: Partial<Record<Classes, string>>;
  onGoBack: () => void;
  transaction1CTParams: OneClickTradingTransactionParams | undefined;
  setTransaction1CTParams: Dispatch<
    SetStateAction<OneClickTradingTransactionParams | undefined>
  >;
  onEndSession?: () => void;
  onClose: () => void;
  isLoading?: boolean;
  isSendingTx?: boolean;
  isEndingSession?: boolean;
  hideBackButton?: boolean;
  hasExistingSession?: boolean;
  /** Live 1CT sessions on the account that this browser can't use. */
  orphanedSessions?: OrphanedOneClickTradingSession[];
  onEndOrphanedSession?: (authenticatorId: string) => void;
  endingOrphanedSessionId?: string;
};

export type OrphanedOneClickTradingSession = {
  id: string;
  /** Session end, unix seconds. */
  endUnix: number;
  spendLimit?: PricePretty;
  amountSpent?: PricePretty;
};

type StandaloneProps = BaseOneClickTradingSettingsProps & {
  /**
   * Whether component is in standalone mode.
   * When true or undefined, the component acts as a full settings page with start/edit functionality
   */
  standalone?: true;
  /** Required callback when user clicks start/edit trading button */
  onStartTrading: () => void;
  /** In standalone mode the changes are tracked internally. Initial changes are not accepted */
  externalChanges?: undefined;
  /** Not needed in standalone mode */
  setExternalChanges?: Dispatch<SetStateAction<OneClickTradingParamsChanges>>;
};

type NonStandaloneProps = BaseOneClickTradingSettingsProps & {
  /**
   * Whether component is in standalone mode.
   * When false, the component acts as a settings panel within another component
   */
  standalone: false;
  /** Start trading callback is not allowed in non-standalone mode */
  onStartTrading?: never;
  /** Initial changes to be applied to the settings */
  externalChanges: OneClickTradingParamsChanges;
  /** Callback to set initial changes */
  setExternalChanges: (value: OneClickTradingParamsChanges) => void;
};

type OneClickTradingSettingsProps = StandaloneProps | NonStandaloneProps;

/**
 * Compares the changes between two sets of OneClickTradingTransactionParams.
 * Useful for determining which parameters have changed and need to be updated.
 */
export function compare1CTTransactionParams({
  prevParams,
  nextParams,
}: {
  prevParams?: OneClickTradingTransactionParams;
  nextParams?: OneClickTradingTransactionParams;
}): OneClickTradingParamsChanges {
  const changes: OneClickTradingParamsChanges = [];

  if (prevParams?.spendLimit.toString() !== nextParams?.spendLimit.toString()) {
    changes.push("spendLimit");
  }

  if (prevParams?.sessionPeriod.end !== nextParams?.sessionPeriod.end) {
    changes.push("sessionPeriod");
  }

  if (prevParams?.isOneClickEnabled !== nextParams?.isOneClickEnabled) {
    changes.push("isEnabled");
  }

  if (prevParams?.networkFeeLimit !== nextParams?.networkFeeLimit) {
    changes.push("networkFeeLimit");
  }

  return changes;
}

export const OneClickTradingSettings = ({
  classes,
  onGoBack,
  transaction1CTParams,
  setTransaction1CTParams: setTransaction1CTParamsProp,
  onStartTrading,
  isSendingTx,
  isEndingSession,
  isLoading,
  hideBackButton,
  hasExistingSession,
  onEndSession,
  orphanedSessions = [],
  onEndOrphanedSession,
  endingOrphanedSessionId,
  onClose,
  standalone = true,
  externalChanges = [],
  setExternalChanges,
}: OneClickTradingSettingsProps) => {
  const { t } = useTranslation();
  const walletPrompt = useWalletPrompt({
    isLoading: !!isSendingTx || !!isEndingSession,
  });
  const walletPromptCancel = walletPrompt.onCancel && (
    <Button
      mode="secondary"
      className="w-fit text-h6 font-h6"
      onClick={walletPrompt.onCancel}
    >
      {t("limitOrders.cancel")}
    </Button>
  );

  const [changes, setChanges] = useState<OneClickTradingParamsChanges>([]);

  const [initialChanges, setInitialChanges] =
    useState<OneClickTradingParamsChanges>([]);
  const [initialTransaction1CTParams, setInitialTransaction1CTParams] =
    useState<OneClickTradingTransactionParams>();

  const { isOneClickTradingEnabled, oneClickTradingInfo } =
    useOneClickTradingSession();
  const { data: amountSpentData } =
    api.local.oneClickTrading.getAmountSpent.useQuery(
      {
        authenticatorId: oneClickTradingInfo?.authenticatorId!,
        userOsmoAddress: oneClickTradingInfo?.userOsmoAddress!,
      },
      {
        enabled: !!oneClickTradingInfo && isOneClickTradingEnabled,
      }
    );

  const { value: removeAuthenticatorMsg } = useAsync(async () => {
    if (!oneClickTradingInfo) return;
    return await makeRemoveAuthenticatorMsg({
      id: BigInt(oneClickTradingInfo.authenticatorId),
      sender: oneClickTradingInfo.userOsmoAddress,
    });
  }, [oneClickTradingInfo]);

  const {
    data: estimateRemoveTxData,
    isLoading: isLoadingEstimateRemoveTx,
    error: estimateRemoveTxError,
  } = useEstimateTxFees({
    messages: removeAuthenticatorMsg ? [removeAuthenticatorMsg] : [],
    chainId: OsmosisChainInfo.chainId,
    enabled: !!oneClickTradingInfo && isOneClickTradingEnabled,
  });

  // Scoped to the remove path only: `useEstimateTxFees` above is gated on
  // `oneClickTradingInfo` being present (i.e. an existing session is being
  // ended/edited), so this signal is meaningful for the edit-session button
  // but not for the start-session button. Plumbing fee estimation into the
  // start path requires a deterministic equivalent of
  // `makeCreate1CTSessionMessage` (it currently generates a fresh privKey and
  // a clock-dependent session period on every call), which is out of scope
  // here.
  const hasInsufficientFeeTokensForRemove =
    estimateRemoveTxError instanceof InsufficientBalanceForFeeError;

  // Snapshot the first params to arrive; runs once since the snapshot is then set.
  if (transaction1CTParams && !initialTransaction1CTParams) {
    setInitialTransaction1CTParams(transaction1CTParams);
    setChanges(externalChanges);
    setInitialChanges(externalChanges);
  }

  const {
    isOpen: isDiscardDialogOpen,
    onOpen: onOpenDiscardDialog,
    onClose: onCloseDiscardDialog,
  } = useDisclosure();
  const {
    isOpen: isCloseConfirmDialogOpen,
    onOpen: openCloseConfirmDialog,
    onClose: closeCloseConfirmDialog,
  } = useDisclosure();

  const setTransaction1CTParams = (
    newParamsOrFn:
      | OneClickTradingTransactionParams
      | undefined
      | ((
          prev: OneClickTradingTransactionParams | undefined
        ) => OneClickTradingTransactionParams | undefined)
  ) => {
    setTransaction1CTParamsProp((prevParams) => {
      const nextParams = runIfFn(newParamsOrFn, prevParams);

      if (!initialTransaction1CTParams || !nextParams) {
        console.error("Transaction params are undefined");
        return prevParams;
      }

      setChanges(
        Array.from(
          new Set([
            /**
             * Spreading the changes and then merging with the new changes
             * ensures that the changes from the previous modal open are not overwritten
             *
             * If I have already made a change, and returned to the review order modal,
             * then I start editing again I expect my previous changes to be in the state
             * and the previously changed parameters displayed the same way as current change
             */
            ...changes,
            ...compare1CTTransactionParams({
              prevParams: initialTransaction1CTParams!,
              nextParams: nextParams!,
            }),
          ])
        )
      );

      return nextParams;
    });
  };

  const isDisabled =
    !transaction1CTParams?.isOneClickEnabled || isSendingTx || isLoading;

  const remainingSpendLimit =
    initialTransaction1CTParams?.spendLimit && amountSpentData?.amountSpent
      ? formatSpendLimit(
          initialTransaction1CTParams.spendLimit.sub(
            amountSpentData.amountSpent
          )
        )
      : undefined;

  const changesWithoutIsEnabled = changes.filter((c) => c !== "isEnabled");

  return (
    <>
      <DiscardChangesConfirmationModal
        isOpen={isDiscardDialogOpen}
        onCancel={onCloseDiscardDialog}
        onDiscard={() => {
          setTransaction1CTParams(initialTransaction1CTParams);
          onGoBack();
        }}
      />
      <DiscardChangesConfirmationModal
        isOpen={isCloseConfirmDialogOpen}
        onCancel={closeCloseConfirmDialog}
        onDiscard={onClose!}
      />
      {onClose && (
        <ModalCloseButton
          onClick={() => {
            if (standalone) {
              if (changesWithoutIsEnabled.length > 0) {
                return openCloseConfirmDialog();
              }
            } else {
              setTransaction1CTParams(initialTransaction1CTParams);
              setExternalChanges?.(initialChanges);
            }

            onClose();
          }}
        />
      )}
      <ScreenManager defaultScreen={SettingsScreens.Main}>
        {({ setCurrentScreen }) => (
          <>
            <Screen screenName="main">
              <div className={classNames("flex flex-col gap-6", classes?.root)}>
                {!hideBackButton && (
                  <GoBackButton
                    className="absolute left-7 top-7"
                    onClick={() => {
                      if (standalone && changesWithoutIsEnabled.length > 0) {
                        return onOpenDiscardDialog();
                      }
                      onGoBack();
                    }}
                  />
                )}

                <h1 className="w-full text-center text-h6 font-h6 tracking-wider">
                  {t("oneClickTrading.settings.header")}
                </h1>

                <div className="px-8">
                  <div className="flex gap-4 rounded-xl bg-osmoverse-825 px-4 py-3">
                    <Image
                      src="/images/1ct-small-icon.svg"
                      alt="1ct icon"
                      width={32}
                      height={32}
                      className="self-start"
                    />
                    <p className="text-body2 font-body2 text-osmoverse-300">
                      {t("oneClickTrading.settings.description")}{" "}
                      <a
                        className={buttonVariants({
                          variant: "link",
                          className:
                            "!inline w-auto !px-0 !text-body2 !font-body2 text-wosmongton-300",
                        })}
                        href="https://support.osmosis.zone/tutorials/1clicktrading"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {t("oneClickTrading.introduction.learnMore")} ↗️
                      </a>
                    </p>
                  </div>
                </div>

                {standalone && hasInsufficientFeeTokensForRemove && (
                  <div className="px-8">
                    <div className="flex gap-3 rounded-2xl border border-osmoverse-700 p-4">
                      <Icon
                        id="alert-triangle"
                        width={20}
                        height={20}
                        className="mt-1 min-w-[20px] text-rust-600"
                      />
                      <div className="flex flex-col gap-1">
                        <span className="body2 text-base text-rust-500">
                          {t("errors.insufficientFeeTokens.title")}
                        </span>
                        <span className="subtitle2 text-osmoverse-400">
                          {t("errors.insufficientFeeTokens.body")}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {standalone && orphanedSessions.length > 0 && (
                  <div className="px-8">
                    <div className="flex flex-col gap-3 rounded-2xl border border-osmoverse-700 p-4">
                      <div className="flex gap-3">
                        <Icon
                          id="alert-circle"
                          width={20}
                          height={20}
                          className="mt-1 min-w-[20px] text-osmoverse-300"
                        />
                        <div className="flex flex-col gap-1">
                          <span className="subtitle1 text-white-full">
                            {t("oneClickTrading.settings.otherSessions.title", {
                              count: orphanedSessions.length.toString(),
                            })}
                          </span>
                          <span className="body2 text-osmoverse-300">
                            {t(
                              "oneClickTrading.settings.otherSessions.description"
                            )}
                          </span>
                        </div>
                      </div>
                      <ul className="flex flex-col divide-y divide-osmoverse-700">
                        {orphanedSessions.map((session) => (
                          <li
                            key={session.id}
                            className="flex items-center justify-between gap-3 py-3 last:pb-0"
                          >
                            <div className="flex flex-col gap-1">
                              <span className="subtitle2 text-osmoverse-100">
                                {t(
                                  "oneClickTrading.settings.otherSessions.endsIn",
                                  {
                                    time: displayHumanizedTime({
                                      humanizedTime: humanizeTime(
                                        dayjs.unix(session.endUnix)
                                      ),
                                      t,
                                    }),
                                  }
                                )}
                              </span>
                              {session.spendLimit && session.amountSpent && (
                                <span className="body2 text-osmoverse-300">
                                  {t(
                                    "oneClickTrading.settings.otherSessions.spentToday",
                                    {
                                      spent: formatSpendLimit(
                                        session.amountSpent
                                      ),
                                      limit: formatSpendLimit(
                                        session.spendLimit
                                      ),
                                    }
                                  )}
                                </span>
                              )}
                            </div>
                            <Button
                              variant="link"
                              size="sm"
                              className="h-auto shrink-0 px-0 text-wosmongton-200"
                              disabled={
                                !!endingOrphanedSessionId || isSendingTx
                              }
                              onClick={() => onEndOrphanedSession?.(session.id)}
                            >
                              {endingOrphanedSessionId === session.id ? (
                                <Spinner className="text-wosmongton-200" />
                              ) : (
                                t(
                                  "oneClickTrading.settings.otherSessions.endButton"
                                )
                              )}
                            </Button>
                          </li>
                        ))}
                      </ul>
                      {/* Start, which normally carries the wallet prompt, is
                          hidden while 1-Click Trading is toggled off. */}
                      {endingOrphanedSessionId &&
                        walletPrompt.isOnPhone &&
                        !transaction1CTParams?.isOneClickEnabled && (
                          <div className="flex items-center justify-between gap-3">
                            <p className="caption text-osmoverse-300">
                              {t("signInMobileWallet")}
                            </p>
                            {walletPromptCancel}
                          </div>
                        )}
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-0">
                  {standalone && (
                    <SettingRow
                      title={t("oneClickTrading.settings.enableTitle")}
                      onClick={() => {
                        // Block toggle-off during the
                        // "no fee token with sufficient balance to sign the
                        // remove-authenticator tx" state — otherwise the
                        // SettingRow click immediately fires onEndSession() and
                        // the chain rejects the tx after signing. The inline
                        // warning rendered above explains the disabled state.
                        if (hasInsufficientFeeTokensForRemove) return;
                        if (hasExistingSession) onEndSession?.();
                        setTransaction1CTParams((params) => {
                          if (!params)
                            throw new Error("1CT Params is undefined");

                          const nextValue = !params.isOneClickEnabled;

                          return {
                            ...params,
                            isOneClickEnabled: nextValue,
                          };
                        });
                      }}
                      content={
                        <div className="flex items-center gap-3">
                          {hasExistingSession && isEndingSession && (
                            <div className="flex flex-col items-end">
                              <p className="text-wosmongton-200">
                                {t("oneClickTrading.settings.endingSession")}
                              </p>
                              {walletPrompt.isOnPhone && (
                                <p className="caption text-osmoverse-300">
                                  {t("signInMobileWallet")}
                                </p>
                              )}
                            </div>
                          )}
                          {(isLoading || isEndingSession) && (
                            <Spinner className="text-wosmongton-200" />
                          )}{" "}
                          <Switch
                            disabled={
                              isSendingTx ||
                              isEndingSession ||
                              isLoading ||
                              hasInsufficientFeeTokensForRemove
                            }
                            checked={
                              transaction1CTParams?.isOneClickEnabled ?? false
                            }
                          />
                        </div>
                      }
                      isDisabled={
                        isSendingTx ||
                        isEndingSession ||
                        hasInsufficientFeeTokensForRemove
                      }
                    />
                  )}
                  <SettingRow
                    title={t("oneClickTrading.settings.spendLimitTitle")}
                    onClick={() => setCurrentScreen(SettingsScreens.SpendLimit)}
                    content={
                      <Button
                        variant="link"
                        size="sm"
                        className={classNames(
                          "flex items-center gap-2 px-0 !text-base text-wosmongton-200 transition-none hover:no-underline group-hover:text-white-full",
                          changes.includes("spendLimit") && "text-bullish-400"
                        )}
                        disabled={isDisabled}
                      >
                        <p>
                          {remainingSpendLimit &&
                          isOneClickTradingEnabled &&
                          !changes.includes("spendLimit")
                            ? t("oneClickTrading.spendLimitLeftToday", {
                                amount: remainingSpendLimit,
                              })
                            : t("oneClickTrading.spendLimitPerDay", {
                                amount: `${formatSpendLimit(
                                  transaction1CTParams?.spendLimit
                                )} ${transaction1CTParams?.spendLimit.fiatCurrency.currency.toUpperCase()}`,
                              })}
                        </p>
                        <Icon
                          id="chevron-right"
                          width={18}
                          height={18}
                          className="text-osmoverse-500 group-hover:text-white-full"
                        />
                      </Button>
                    }
                    isDisabled={isDisabled}
                  />
                  <SettingRow
                    title={t("oneClickTrading.settings.sessionPeriodTitle")}
                    onClick={() =>
                      setCurrentScreen(SettingsScreens.SessionPeriod)
                    }
                    content={
                      <Button
                        variant="link"
                        size="sm"
                        className={classNames(
                          "flex items-center gap-2 px-0 !text-base text-wosmongton-200 transition-none hover:no-underline group-hover:text-white-full",
                          changes.includes("sessionPeriod") &&
                            "text-bullish-400"
                        )}
                        disabled={isDisabled}
                      >
                        <p>
                          {transaction1CTParams
                            ? t(
                                getSessionPeriodTranslationKey(
                                  transaction1CTParams.sessionPeriod.end
                                )
                              )
                            : ""}
                        </p>
                        <Icon
                          id="chevron-right"
                          width={18}
                          height={18}
                          className="text-osmoverse-500 group-hover:text-white-full"
                        />
                      </Button>
                    }
                    isDisabled={isDisabled}
                  />
                </div>

                {standalone &&
                  hasExistingSession &&
                  changes.filter((c) => c !== "isEnabled").length > 0 &&
                  (!isSendingTx || !isEndingSession) && (
                    <div className="flex gap-3 px-8">
                      <Button
                        className="w-full text-h6 font-h6"
                        onClick={onStartTrading}
                        isLoading={isSendingTx || isEndingSession}
                        loadingText={walletPrompt.label}
                        disabled={hasInsufficientFeeTokensForRemove}
                      >
                        {hasInsufficientFeeTokensForRemove
                          ? t("errors.insufficientFeeTokens.buttonLabel")
                          : t("oneClickTrading.settings.editSessionButton")}
                      </Button>
                      {walletPromptCancel}
                    </div>
                  )}

                {standalone &&
                  !hasExistingSession &&
                  transaction1CTParams?.isOneClickEnabled && (
                    <div className="flex gap-3 px-8">
                      <Button
                        className="w-full text-h6 font-h6"
                        onClick={onStartTrading}
                        isLoading={isSendingTx}
                        loadingText={walletPrompt.label}
                      >
                        {t("oneClickTrading.settings.startButton")}
                      </Button>
                      {walletPromptCancel}
                    </div>
                  )}

                {standalone &&
                  isOneClickTradingEnabled &&
                  !hasInsufficientFeeTokensForRemove &&
                  (isLoadingEstimateRemoveTx || !!estimateRemoveTxData) && (
                    <div className="flex flex-col gap-2">
                      <SkeletonLoader
                        className="h-5 self-center"
                        isLoaded={!isLoadingEstimateRemoveTx}
                      >
                        <p className="text-center text-caption font-caption text-osmoverse-300">
                          {t("oneClickTrading.settings.feeToDisable")} ~
                          {estimateRemoveTxData?.gasAmount.toString() ??
                            "0.000000 OSMO"}{" "}
                          (
                          {estimateRemoveTxData?.gasUsdValueToPay ? (
                            <>
                              {estimateRemoveTxData.gasUsdValueToPay
                                .toDec()
                                .lte(new Dec(0.001))
                                ? `< ${estimateRemoveTxData.gasUsdValueToPay.symbol}0.001`
                                : estimateRemoveTxData.gasUsdValueToPay.toString()}
                            </>
                          ) : (
                            "(< $0.00)"
                          )}
                          )
                        </p>
                      </SkeletonLoader>
                    </div>
                  )}
              </div>
            </Screen>

            <Screen screenName={SettingsScreens.SpendLimit}>
              <div
                className={classNames(
                  "flex h-full flex-col gap-12",
                  classes?.root
                )}
              >
                <SpendLimitScreen
                  transaction1CTParams={transaction1CTParams!}
                  setTransaction1CTParams={setTransaction1CTParams}
                  subtitle={
                    isOneClickTradingEnabled && remainingSpendLimit
                      ? t("oneClickTrading.spendLimitLeftToday", {
                          amount: remainingSpendLimit,
                        })
                      : undefined
                  }
                />
              </div>
            </Screen>

            <Screen screenName={SettingsScreens.SessionPeriod}>
              <div
                className={classNames(
                  "flex w-full flex-col gap-12",
                  classes?.root
                )}
              >
                <SessionPeriodScreen
                  transaction1CTParams={transaction1CTParams!}
                  setTransaction1CTParams={setTransaction1CTParams}
                />
              </div>
            </Screen>
          </>
        )}
      </ScreenManager>
    </>
  );
};

interface SettingRowProps {
  title: string;
  content: React.ReactNode;
  onClick: () => void;
  isDisabled?: boolean;
}

const SettingRow = ({
  title,
  content,
  isDisabled,
  onClick,
}: SettingRowProps) => {
  return (
    <div
      className={classNames(
        "group flex cursor-pointer items-center justify-between border-b border-osmoverse-700 px-8 py-3.5 last:border-none",
        isDisabled && "pointer-events-none opacity-50"
      )}
      onClick={isDisabled ? noop : onClick}
    >
      <p className="text-subtitle1 font-subtitle1">{title}</p>
      <div>{content}</div>
    </div>
  );
};

const DiscardChangesConfirmationModal: FunctionComponent<{
  onDiscard: () => void;
  onCancel: () => void;
  isOpen: boolean;
}> = ({ onDiscard, onCancel, isOpen }) => {
  const { t } = useTranslation();

  return (
    <ModalBase
      isOpen={isOpen}
      onRequestClose={onCancel}
      hideCloseButton
      className="max-h-[90vh] w-full !max-w-[360px] overflow-hidden px-6 py-6 sm:max-h-[80vh]"
    >
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <h1 className="text-center text-h6 font-h6">
            {t("oneClickTrading.settings.discardChanges.title")}
          </h1>
          <p className="text-center text-body2 font-body2 text-osmoverse-200">
            {t("oneClickTrading.settings.discardChanges.message")}
          </p>
        </div>

        <div className="flex gap-3">
          <Button onClick={onCancel} variant="link" className="!w-full">
            {t("oneClickTrading.settings.discardChanges.cancelButton")}
          </Button>
          <Button onClick={onDiscard} variant="destructive" className="!w-full">
            {t("oneClickTrading.settings.discardChanges.discardButton")}
          </Button>
        </div>
      </div>
    </ModalBase>
  );
};
