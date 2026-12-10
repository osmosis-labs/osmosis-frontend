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
  // Bech32 also allows all-uppercase; the API only takes lowercase.
  parse: (value: string) => (isOsmoAddress(value) ? value.toLowerCase() : null),
  serialize: (value: string) => value,
});

/** The `wallet` URL param, so the filtered view is deep-linkable. Every
 *  trades component on a page reads the same param, so they always show the
 *  same filter. */
function useTradesWalletFilter() {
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

  return { wallet: wallet ?? undefined, onSelectWallet, onClearWallet };
}

function toTradesScope(props: TradesScope): TradesScope {
  return props.scope === "pool"
    ? { scope: "pool", poolId: props.poolId }
    : { scope: "asset", coinMinimalDenom: props.coinMinimalDenom };
}

/** Trading activity and trades for a pool or an asset. */
export const TradesSection: FunctionComponent<
  TradesScope & {
    /** Lets a page show the trading activity elsewhere at some widths. */
    aggregatesClassName?: string;
    className?: string;
  }
> = (props) => {
  const tradesScope = toTradesScope(props);
  const { wallet, onSelectWallet, onClearWallet } = useTradesWalletFilter();
  const refetchInterval = TRADES_REFETCH_INTERVAL_MS[tradesScope.scope];

  return (
    <div className={classNames("flex flex-col gap-8", props.className)}>
      <TradesAggregates
        {...tradesScope}
        wallet={wallet}
        onClearWallet={onClearWallet}
        refetchInterval={refetchInterval}
        className={props.aggregatesClassName}
      />
      <TradesStream
        {...tradesScope}
        wallet={wallet}
        onSelectWallet={onSelectWallet}
        refetchInterval={refetchInterval}
      />
    </div>
  );
};

/** Trading activity on its own, for a page sidebar. */
export const TradesAggregatesPanel: FunctionComponent<
  TradesScope & { className?: string }
> = (props) => {
  const tradesScope = toTradesScope(props);
  const { wallet, onClearWallet } = useTradesWalletFilter();

  return (
    <TradesAggregates
      {...tradesScope}
      wallet={wallet}
      onClearWallet={onClearWallet}
      refetchInterval={TRADES_REFETCH_INTERVAL_MS[tradesScope.scope]}
      compact
      className={props.className}
    />
  );
};
