import { fromBech32 } from "@cosmjs/encoding";
import classNames from "classnames";
import dynamic from "next/dynamic";
import { createParser, useQueryState } from "nuqs";
import {
  FunctionComponent,
  ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  TRADES_REFETCH_INTERVAL_MS,
  type TradesScope,
} from "~/components/trades/types";

const TradesAggregates = dynamic(
  () =>
    import("~/components/trades/trades-aggregates").then(
      (module) => module.TradesAggregates
    ),
  { ssr: false }
);
const TradesStream = dynamic(
  () =>
    import("~/components/trades/trades-stream").then(
      (module) => module.TradesStream
    ),
  { ssr: false }
);

/** While the page above is still loading it is short, so the placeholder can
 *  sit in view for a second or more before being pushed below the fold. That
 *  must not count as the reader reaching it, so until the reader scrolls, the
 *  placeholder must stay in view this long (e.g. a tall screen that shows the
 *  section without scrolling). */
const UNSCROLLED_IN_VIEW_MS = 3000;

/** Renders its children once their place on the page scrolls into view. The
 *  trades sections sit below the fold, so visitors who never scroll to them
 *  load none of their code and send none of their polling requests. A
 *  placeholder hidden by `className` at some widths is never observed as
 *  visible, so it never loads there. */
const WhenInView: FunctionComponent<{
  className?: string;
  children: ReactNode;
}> = ({ className, children }) => {
  const placeholder = useRef<HTMLDivElement>(null);
  const [isInView, setIsInView] = useState(false);

  useEffect(() => {
    if (isInView || !placeholder.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isIntersecting = false;
    let hasScrolled = false;
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      isIntersecting = entries[entries.length - 1].isIntersecting;
      if (!isIntersecting) return;
      if (hasScrolled) setIsInView(true);
      else timer = setTimeout(() => setIsInView(true), UNSCROLLED_IN_VIEW_MS);
    });
    const onScroll = () => {
      hasScrolled = true;
      if (isIntersecting) setIsInView(true);
    };
    observer.observe(placeholder.current);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
      clearTimeout(timer);
    };
  }, [isInView]);

  if (isInView) return <>{children}</>;
  return <div ref={placeholder} className={classNames("h-px", className)} />;
};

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
    <WhenInView className={props.className}>
      <div className={classNames("flex flex-col gap-8", props.className)}>
        <TradesAggregates
          {...tradesScope}
          wallet={wallet}
          className={props.aggregatesClassName}
        />
        <TradesStream
          {...tradesScope}
          wallet={wallet}
          onSelectWallet={onSelectWallet}
          onClearWallet={onClearWallet}
          refetchInterval={refetchInterval}
        />
      </div>
    </WhenInView>
  );
};

/** Trading activity on its own, for a page sidebar. */
export const TradesAggregatesPanel: FunctionComponent<
  TradesScope & { className?: string }
> = (props) => {
  const tradesScope = toTradesScope(props);
  const { wallet } = useTradesWalletFilter();

  return (
    <WhenInView className={props.className}>
      <TradesAggregates
        {...tradesScope}
        wallet={wallet}
        compact
        className={props.className}
      />
    </WhenInView>
  );
};
