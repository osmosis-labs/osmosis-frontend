import { fromBech32 } from "@cosmjs/encoding";
import classNames from "classnames";
import { createParser, useQueryState } from "nuqs";
import { FunctionComponent, useCallback } from "react";

import { TradesAggregates } from "~/components/trades/trades-aggregates";
import { TradesStream } from "~/components/trades/trades-stream";
import {
  TRADES_REFETCH_INTERVAL_MS,
  type TradesScope,
} from "~/components/trades/types";

/** Accepts osmo account (20 byte) and contract (32 byte) addresses, since
 *  contract-routed swaps carry the contract as the trade's wallet. Anything
 *  else in the URL is ignored rather than sent to SQS. */
function isOsmoAddress(value: string) {
  try {
    const { prefix, data } = fromBech32(value);
    return prefix === "osmo" && (data.length === 20 || data.length === 32);
  } catch {
    return false;
  }
}

const walletParser = createParser({
  parse: (value: string) => (isOsmoAddress(value) ? value : null),
  serialize: (value: string) => value,
});

/** Trading activity and trades for a pool or an asset. Owns the `wallet` URL
 *  param once and passes it to both children, so the filtered view is
 *  deep-linkable and both sections always show the same filter. */
export const TradesSection: FunctionComponent<
  TradesScope & { className?: string }
> = (props) => {
  const tradesScope: TradesScope =
    props.scope === "pool"
      ? { scope: "pool", poolId: props.poolId }
      : { scope: "asset", coinMinimalDenom: props.coinMinimalDenom };
  const [wallet, setWallet] = useQueryState("wallet", walletParser);

  const onSelectWallet = useCallback(
    (address: string) => {
      setWallet(address);
    },
    [setWallet]
  );
  const onClearWallet = useCallback(() => {
    setWallet(null);
  }, [setWallet]);

  const refetchInterval = TRADES_REFETCH_INTERVAL_MS[tradesScope.scope];

  return (
    <div className={classNames("flex flex-col gap-8", props.className)}>
      <TradesAggregates
        {...tradesScope}
        wallet={wallet ?? undefined}
        onClearWallet={onClearWallet}
        refetchInterval={refetchInterval}
      />
      <TradesStream
        {...tradesScope}
        wallet={wallet ?? undefined}
        onSelectWallet={onSelectWallet}
        refetchInterval={refetchInterval}
      />
    </div>
  );
};
