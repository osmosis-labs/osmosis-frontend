import { getAssetFromAssetList } from "@osmosis-labs/utils";
import { useQuery } from "@tanstack/react-query";
import classNames from "classnames";
import { parseAsString, parseAsStringLiteral, useQueryState } from "nuqs";
import { useEffect, useMemo, useRef } from "react";

import {
  ATOM_BASE_DENOM,
  deferQueryCorrection,
  getAllowedQuoteDenom,
  TRADE_PAIR_QUERY_OPTIONS,
  USDC_BASE_DENOM,
} from "~/components/place-limit-tool/defaults";
import { GenericDisclaimer } from "~/components/tooltip/generic-disclaimer";
import { ClientAssetLists as AssetLists } from "~/config/generated/client-asset-lists";
import { useTranslation } from "~/hooks";
import {
  clearJustCreatedOrderbook,
  wasOrderbookJustCreated,
} from "~/hooks/limit-orders/use-create-orderbook";
import { useOrderbookSelectableDenoms } from "~/hooks/limit-orders/use-orderbook";
import { useOrderbookCreationFlow } from "~/hooks/limit-orders/use-orderbook-creation-flow";
import { useOrderbookRatioGuard } from "~/hooks/limit-orders/use-orderbook-ratio-guard";
import { CreateOrderbookModal } from "~/modals/create-orderbook";
import { useTRPC } from "~/utils/trpc";

interface UITradeType {
  id: "market" | "limit";
  title: string;
  disabled: boolean;
}

interface OrderTypeSelectorProps {
  initialQuoteDenom?: string;
  initialBaseDenom?: string;
}

export const TRADE_TYPES = ["market", "limit"] as const;

export const OrderTypeSelector = ({
  initialQuoteDenom = USDC_BASE_DENOM,
  initialBaseDenom = ATOM_BASE_DENOM,
}: OrderTypeSelectorProps) => {
  const api = useTRPC();
  const { t } = useTranslation();

  const [type, setType] = useQueryState(
    "type",
    parseAsStringLiteral(TRADE_TYPES).withDefault("market")
  );
  const [base] = useQueryState(
    "from",
    parseAsString
      .withDefault(initialBaseDenom)
      .withOptions(TRADE_PAIR_QUERY_OPTIONS)
  );
  const [quote, setQuote] = useQueryState(
    "quote",
    parseAsString
      .withDefault(initialQuoteDenom)
      .withOptions(TRADE_PAIR_QUERY_OPTIONS)
  );
  const [tab] = useQueryState("tab");

  // The "from"/"quote" URL params hold either a symbol (?from=ATOM) or a
  // minimal denom (?from=ibc/...). Every orderbook decision must key on
  // minimal denoms: a raw symbol here made hasOrderbook and the server-side
  // verification miss existing orderbooks (offering creation for pairs that
  // already have one) and would have put the literal symbol into the
  // instantiate message. Unresolvable params stay undefined and creation is
  // not offered (fail closed).
  const baseListAsset = useMemo(
    () =>
      getAssetFromAssetList({
        assetLists: AssetLists,
        coinMinimalDenom: base,
        symbol: base,
      }),
    [base]
  );
  const quoteListAsset = useMemo(
    () =>
      getAssetFromAssetList({
        assetLists: AssetLists,
        coinMinimalDenom: quote,
        symbol: quote,
      }),
    [quote]
  );
  const baseMinimalDenom = baseListAsset?.coinMinimalDenom;
  const quoteMinimalDenom = quoteListAsset?.coinMinimalDenom;

  const { selectableQuoteDenoms, isLoading } = useOrderbookSelectableDenoms();

  // Only orderbooks quoted in an allowlisted quote can be picked here, so
  // switching to limit never lands on a quote the quote picker would refuse.
  const selectableQuotes = useMemo(() => {
    return baseMinimalDenom
      ? (selectableQuoteDenoms[baseMinimalDenom] ?? []).filter(
          (asset) => !!getAllowedQuoteDenom(asset.coinMinimalDenom, tab)
        )
      : [];
  }, [baseMinimalDenom, selectableQuoteDenoms, tab]);
  // A base whose only orderbooks use quotes off the allowlist counts as
  // having none, so limit falls back to market or offers creation instead of
  // staying on a pair it cannot place.
  const hasOrderbook = selectableQuotes.length > 0;

  // Registry entries and creation messages are keyed on resolved minimal
  // denoms; the empty-string fallback matches nothing and the creation hook
  // refuses it, so an unresolvable pair fails closed everywhere.
  const resolvedBase = baseMinimalDenom ?? "";
  const resolvedQuote = quoteMinimalDenom ?? "";

  // Prevents the !hasOrderbook reset effect from firing immediately after
  // creation while the getPools cache is still catching up. Holds the pair
  // it was created for — a plain boolean would leak the suppression onto
  // other bases if the user switches tokens before the cache refreshes.
  const justCreatedPairRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      hasOrderbook &&
      justCreatedPairRef.current === `${resolvedBase}:${resolvedQuote}`
    ) {
      // Cache has caught up — safe to allow the reset effect again.
      justCreatedPairRef.current = null;
    }
    const quoteSelectable = selectableQuotes.some(
      (asset) => asset.coinMinimalDenom === quoteMinimalDenom
    );
    if (quoteSelectable) {
      // Canonical pools list reflects the pair — re-arm the quote reset.
      clearJustCreatedOrderbook(resolvedBase, resolvedQuote);
    }
    if (type === "limit" && !hasOrderbook && !isLoading) {
      if (
        justCreatedPairRef.current === `${resolvedBase}:${resolvedQuote}` ||
        wasOrderbookJustCreated(resolvedBase, resolvedQuote)
      )
        return;
      return deferQueryCorrection(() => setType("market"));
    } else if (
      type === "limit" &&
      !quoteSelectable &&
      selectableQuotes.length > 0 &&
      // Suppress while a just-created orderbook (from either the Limit tab or
      // the Pay With / Receive dropdown) is waiting for the canonical pools
      // list to catch up, or the user's fresh selection would be undone.
      !wasOrderbookJustCreated(resolvedBase, resolvedQuote)
    ) {
      return deferQueryCorrection(() =>
        setQuote(selectableQuotes[0].coinMinimalDenom)
      );
    }
  }, [
    hasOrderbook,
    setType,
    type,
    selectableQuotes,
    setQuote,
    quoteMinimalDenom,
    resolvedBase,
    resolvedQuote,
    isLoading,
  ]);

  /**
   * Switch to a quote the base's orderbooks support in the same update as
   * the order type, so the limit tool never renders with an unsupported
   * quote. The effect above only catches cases this click doesn't cover.
   */
  const selectType = (id: UITradeType["id"]) => {
    if (
      id === "limit" &&
      selectableQuotes.length > 0 &&
      !selectableQuotes.some(
        (asset) => asset.coinMinimalDenom === quoteMinimalDenom
      )
    ) {
      setQuote(selectableQuotes[0].coinMinimalDenom);
    }
    setType(id);
  };

  const { data: baseAsset } = useQuery(
    api.edge.assets.getUserAsset.queryOptions({
      findMinDenomOrSymbol: base,
    })
  );

  const { data: quoteAsset } = useQuery(
    api.edge.assets.getUserAsset.queryOptions({
      findMinDenomOrSymbol: quote,
    })
  );

  // Shared with the quote dropdown's creatable rows so both entry points apply
  // the same fail-closed verdict (loading, refetching, errored or missing
  // prices all block).
  const { isBlocked: is18DecimalMismatch } = useOrderbookRatioGuard({
    baseDenom: resolvedBase,
    quoteDenom: resolvedQuote,
    baseDecimals: baseListAsset?.decimals,
    quoteDecimals: quoteListAsset?.decimals,
  });

  // Verify whether this is a real missing orderbook vs. an endpoint failure.
  // Use fetchStatus instead of isLoading — isLoading is true even when the query
  // is disabled (no data yet), which would permanently grey out the tab for tokens
  // that do have an orderbook. fetchStatus === "fetching" is only true when a
  // request is actually in-flight.
  const {
    data: orderbookVerification,
    isLoading: isVerifying,
    fetchStatus: verifyFetchStatus,
  } = useQuery(
    api.edge.orderbooks.verifyOrderbookCreation.queryOptions(
      { baseDenom: resolvedBase, quoteDenom: resolvedQuote },
      {
        enabled:
          !isLoading &&
          !hasOrderbook &&
          !!baseMinimalDenom &&
          !!quoteMinimalDenom,
      }
    )
  );

  const isVerifyingInFlight = isVerifying && verifyFetchStatus === "fetching";

  const uiTradeTypes: UITradeType[] = useMemo(
    () => [
      {
        id: "market",
        title: t("limitOrders.market"),
        disabled: false,
      },
      {
        id: "limit",
        title: t("limitOrders.limit"),
        disabled: isLoading || isVerifyingInFlight || !hasOrderbook,
      },
    ],
    [hasOrderbook, isLoading, isVerifyingInFlight, t]
  );

  // The 18-decimal ratio guard can only run once both assets' metadata has
  // loaded; until then its verdict is unknown, so the create affordance must
  // stay hidden or a fast click lands before the guard can say no (and the
  // tooltip would show the raw minimal denom instead of the symbol).
  const isPairMetadataLoading =
    baseAsset === undefined || quoteAsset === undefined;

  const showCreateOption =
    !isLoading &&
    !isPairMetadataLoading &&
    // Both params resolved to listed assets, so the creation message and all
    // gating below key on real minimal denoms.
    !!baseMinimalDenom &&
    !!quoteMinimalDenom &&
    !hasOrderbook &&
    !isVerifyingInFlight &&
    !is18DecimalMismatch &&
    orderbookVerification !== undefined &&
    !orderbookVerification.orderbookExists &&
    orderbookVerification.endpointFunctional &&
    // A pair created this session counts as existing even while the
    // verification data is still catching up, or the UI would invite a
    // duplicate pool-creation tx.
    !wasOrderbookJustCreated(resolvedBase, resolvedQuote);

  const creationFlow = useOrderbookCreationFlow({
    baseDenom: resolvedBase,
    quoteDenom: resolvedQuote,
    onCreated: () => {
      // Optimistically activate limit tab — orderbook exists on-chain even if
      // SQS / server cache hasn't caught up yet. The ref suppresses the
      // !hasOrderbook reset effect until the cache refreshes.
      justCreatedPairRef.current = `${resolvedBase}:${resolvedQuote}`;
      setType("limit");
    },
  });

  return (
    <>
      <div className="flex w-max items-center gap-px rounded-3xl border border-osmoverse-700">
        {uiTradeTypes.map(({ disabled, id, title }) => {
          const isSelected = type === id;
          const isLimitWithCreate = id === "limit" && showCreateOption;

          const button = (
            <button
              type="button"
              onClick={() => {
                if (isLimitWithCreate) {
                  creationFlow.open();
                } else {
                  selectType(id);
                }
              }}
              className={classNames(
                "sm:body2 -m-px rounded-[22px] px-4 py-3 transition-colors sm:px-3 sm:py-1.5",
                {
                  "hover:bg-osmoverse-850": !isSelected,
                  "bg-osmoverse-700": isSelected,
                  // Greyed out but pointer-events enabled when create option available
                  "opacity-50": disabled && !isLimitWithCreate,
                  "pointer-events-none": disabled && !isLimitWithCreate,
                  "cursor-pointer opacity-50": isLimitWithCreate,
                }
              )}
              disabled={disabled && !isLimitWithCreate}
            >
              <p
                className={classNames("font-semibold", {
                  "text-wosmongton-100": !isSelected,
                })}
              >
                {title}
              </p>
            </button>
          );

          if (isLimitWithCreate) {
            return (
              <GenericDisclaimer
                key={`order-type-selector-${id}`}
                title={t("limitOrders.noOrderbookExists", {
                  denom: baseAsset?.coinDenom ?? base,
                })}
                body={t("limitOrders.clickToCreateOrderbook")}
                containerClassName="!w-fit"
              >
                {button}
              </GenericDisclaimer>
            );
          }

          return (
            <GenericDisclaimer
              disabled={!disabled}
              title={t("limitOrders.unavailable", {
                denom: baseAsset?.coinDenom ?? base,
              })}
              key={`order-type-selector-${id}`}
              containerClassName={classNames("!w-fit", {
                // Also hide while the base asset's metadata loads: the label
                // would otherwise fall back to the raw minimal denom.
                hidden: isLoading || baseAsset === undefined,
              })}
            >
              {button}
            </GenericDisclaimer>
          );
        })}
      </div>

      <CreateOrderbookModal
        {...creationFlow.modalProps}
        baseDenom={base}
        baseSymbol={baseAsset?.coinDenom ?? base}
        quoteDenom={quote}
        quoteSymbol={quoteAsset?.coinDenom ?? quote}
        baseCoinImageUrl={baseAsset?.coinImageUrl}
        quoteCoinImageUrl={quoteAsset?.coinImageUrl}
      />
    </>
  );
};
