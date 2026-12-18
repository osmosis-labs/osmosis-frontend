import { BondDuration } from "@osmosis-labs/server";
import classNames from "classnames";
import { Duration } from "dayjs/plugin/duration";
import { FunctionComponent, useEffect, useMemo, useState } from "react";

import { InputBox } from "~/components/input";
import { tError } from "~/components/localization";
import { useTranslation } from "~/hooks";
import { useConnectWalletModalRedirect } from "~/hooks";
import { useAmountInput } from "~/hooks/input/use-amount-input";
import { useWallet } from "~/hooks/use-wallet";
import { ModalBase, ModalBaseProps } from "~/modals/base";
import { api } from "~/utils/trpc";

export const LockShares: FunctionComponent<
  {
    poolId: string;
    amountConfig: ReturnType<typeof useAmountInput>;
    onLockToken: (duration: Duration) => void;
    bondDurations?: BondDuration[];
  } & ModalBaseProps
> = (props) => {
  const {
    poolId,
    amountConfig: config,
    onLockToken,
    bondDurations: givenBondDurations,
  } = props;
  const { t } = useTranslation();

  const { address: walletAddress, txTypeInProgress } = useWallet();
  const address = walletAddress ?? "";

  const { data: bondDurations_ } =
    api.edge.pools.getSharePoolBondDurations.useQuery(
      {
        poolId: poolId,
        userOsmoAddress: address,
      },
      {
        enabled: !givenBondDurations && Boolean(address),

        // expensive query
        trpc: {
          context: {
            skipBatch: true,
          },
        },
      }
    );
  const bondDurations = useMemo(
    () =>
      (givenBondDurations ?? bondDurations_ ?? []).filter((bd) => bd.bondable),
    [givenBondDurations, bondDurations_]
  );

  // component state
  const [selectedDurationIndex, setSelectedDurationIndex] = useState<
    number | null
  >(null);

  const selectedDuration = bondDurations.find(
    (_, index) => index === selectedDurationIndex
  );
  const selectedApr = selectedDuration?.aggregateApr;

  const { showModalBase, accountActionButton } = useConnectWalletModalRedirect(
    {
      disabled:
        Boolean(config.error) || !selectedDuration || Boolean(txTypeInProgress),
      onClick: () => {
        if (selectedDuration) {
          onLockToken(selectedDuration.duration);
        } else {
          console.warn("No duration selected");
        }
      },
      children:
        (config.error ? t(...tError(config.error)) : false) ||
        t("lockToken.buttonBond") ||
        undefined,
    },
    props.onRequestClose
  );

  // auto select the gauge if there's one
  useEffect(() => {
    // eslint-disable-next-line hooks-compat/set-state-in-effect -- auto-selects the duration when only one loads; the selection stays user state
    if (bondDurations.length === 1) setSelectedDurationIndex(0);
  }, [bondDurations]);

  return (
    <ModalBase
      title={t("lockToken.titleInPool", { poolId })}
      {...props}
      isOpen={props.isOpen && showModalBase}
    >
      <div className="flex flex-col gap-8 md:gap-4">
        <span className="subtitle1 text-center">
          {t("lockToken.selectPeriod")}
        </span>
        <h2 className="text-center md:text-h3 md:font-h3">
          <span>{selectedApr?.maxDecimals(2).toString() ?? "0%"}</span>{" "}
          {t("pool.APR")}
        </h2>
        <div className="flex gap-4 overflow-x-auto p-[3px] md:gap-1">
          {bondDurations.map(({ duration, aggregateApr }, index) => (
            <LockupItem
              key={duration.asMilliseconds()}
              duration={duration.humanize()}
              isSelected={index === selectedDurationIndex}
              onSelect={() => setSelectedDurationIndex(index)}
              apr={aggregateApr?.maxDecimals(2).trim(true).toString()}
            />
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex place-content-between items-center">
            <span className="subtitle1">{t("lockToken.amountToBond")}</span>
            {config.balance && (
              <div className="caption flex gap-1">
                <span>{t("lockToken.availableToken")}</span>
                <span
                  className="cursor-pointer text-wosmongton-300"
                  onClick={() => config.setFraction(1)}
                >
                  {t("pool.sharesAmount", {
                    shares: config.balance
                      .trim(true)
                      .hideDenom(true)
                      .toString(),
                  })}
                </span>
              </div>
            )}
          </div>
          <InputBox
            type="number"
            currentValue={config.inputAmount}
            onInput={(value) => config.setAmount(value)}
            placeholder=""
            rightEntry
          />
        </div>
        {accountActionButton}
      </div>
    </ModalBase>
  );
};

const LockupItem: FunctionComponent<{
  duration: string;
  isSelected: boolean;
  onSelect: () => void;
  apr?: string;
}> = ({ duration, isSelected, onSelect, apr }) => (
  <button
    onClick={onSelect}
    className={classNames(
      "w-full cursor-pointer rounded-xl px-5 py-5 transition-colors md:px-3 md:py-3.5",
      isSelected
        ? "-m-px !border-[3px] border-osmoverse-200 bg-osmoverse-700"
        : "border border-osmoverse-600 hover:-m-px hover:border-2 hover:border-osmoverse-200"
    )}
  >
    <div className="flex w-full flex-col place-content-between text-center">
      <h5>{duration}</h5>
      {apr && (
        <p className="subtitle1 mt-1 text-wosmongton-200 md:m-0">{apr}</p>
      )}
    </div>
  </button>
);
