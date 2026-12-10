import { fromBech32 } from "@cosmjs/encoding";
import { createParser, useQueryState } from "nuqs";
import { FunctionComponent, useCallback } from "react";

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

/** Trades for a pool or an asset. Owns the `wallet` URL param once and passes
 *  it to its children, so the filtered view is deep-linkable. */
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

  const refetchInterval = TRADES_REFETCH_INTERVAL_MS[tradesScope.scope];

  return (
    <TradesStream
      {...tradesScope}
      className={props.className}
      wallet={wallet ?? undefined}
      onSelectWallet={onSelectWallet}
      refetchInterval={refetchInterval}
    />
  );
};
