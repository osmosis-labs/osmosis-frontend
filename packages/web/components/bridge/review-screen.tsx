import {
  Disclosure,
  DisclosureButton,
  DisclosurePanel,
} from "@headlessui/react";
import { CoinPretty, PricePretty } from "@osmosis-labs/unit";
import { isNil, shorten } from "@osmosis-labs/utils";
import { useQuery } from "@tanstack/react-query";
import Image from "next/image";
import Link from "next/link";
import { FunctionComponent, useEffect, useState } from "react";
import { useMeasure } from "react-use";

import { Icon } from "~/components/assets";
import { ChainLogo } from "~/components/assets/chain-logo";
import { LossAcknowledgementCheckbox } from "~/components/loss-acknowledgement/checkbox";
import { Tooltip } from "~/components/tooltip";
import { Button } from "~/components/ui/button";
import { EntityImage } from "~/components/ui/entity-image";
import { useTranslation, useWindowSize } from "~/hooks";
import { useClipboard } from "~/hooks/use-clipboard";
import type { BridgeChainWithDisplayInfo } from "~/server/api/routers/bridge-transfer";
import { formatPretty } from "~/utils/formatter";
import { useTRPC } from "~/utils/trpc";

import { QueryRemainingTime } from "./query-remaining-time";
import {
  BridgeProviderDropdownRow,
  EstimatedTimeRow,
  ExpandDetailsControlContent,
  NetworkFeeRow,
  ProviderFeesRow,
  QuoteDetailRow,
  TotalFeesRow,
} from "./quote-detail";
import { BridgeQuote } from "./use-bridge-quotes";
import { SupportedAsset } from "./use-bridges-supported-assets";

interface ConfirmationScreenProps {
  direction: "deposit" | "withdraw";
  selectedDenom: string;

  fromChain: BridgeChainWithDisplayInfo;
  toChain: BridgeChainWithDisplayInfo;

  fromAsset: SupportedAsset;
  toAsset: SupportedAsset;

  fromAddress: string;
  toAddress: string;

  fromWalletIcon: string | undefined;
  toWalletIcon: string | undefined;

  quote: BridgeQuote;

  isManualAddress: boolean;

  onCancel: () => void;
  onConfirm: () => void;
}

export const ReviewScreen: FunctionComponent<ConfirmationScreenProps> = ({
  direction,
  selectedDenom,

  fromChain,
  toChain,

  fromAsset,
  toAsset,

  fromAddress,
  toAddress,

  fromWalletIcon,
  toWalletIcon,

  quote,

  onCancel,
  onConfirm,

  isManualAddress,
}) => {
  const api = useTRPC();
  const { t } = useTranslation();

  // A high-loss warning intentionally *enables* the confirm button
  // (warn-and-accept, no hard block) — but only once the acknowledgement
  // checkbox below is ticked and its basis is still fresh
  // (`warningNeedsAcknowledgement`). `highLossWarningActive` is true only
  // when the warning owns `errorBoxMessage` (no higher-precedence error is
  // active), so unacknowledgeable errors can never be unlocked through the
  // checkbox.
  const hasLossWarning = quote.highLossWarningActive;

  // Consent is per visit to this screen, not per quote identity. The
  // acknowledgement lives in `useBridgeQuotes`, owned by the parent, so it
  // outlives this screen's unmount: without this reset, a tick made before
  // going back to the amount screen is still live on return, because an
  // unchanged quote gives `shouldResetAcknowledgement` nothing to re-arm.
  // Mount-scoped, so it can never clear a tick made on this screen.
  useEffect(() => {
    quote.setLossAcknowledged(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the last good quote so a failed background refetch dims the details
  // instead of unrendering them, leaving the user stranded (MTN-351). Scoped to
  // this component's lifecycle: a fresh visit to Review always starts from a
  // live quote (you cannot reach Review without one), so this never surfaces a
  // stale quote from a different transfer. Stored in state (not a ref) and
  // updated during render with a convergence guard, the same pattern as
  // `useLossAcknowledgement`.
  const [lastGoodQuote, setLastGoodQuote] = useState(quote.selectedQuote);
  if (quote.selectedQuote && quote.selectedQuote !== lastGoodQuote) {
    setLastGoodQuote(quote.selectedQuote);
  }
  const displayedQuote = quote.selectedQuote ?? lastGoodQuote;
  // The live quote is gone (the selected provider has no successful quote —
  // every provider errored, or a pinned one did) but we still have the previous
  // terms to show while the 30s refetch keeps retrying.
  const isQuoteOutdated = !quote.selectedQuote && Boolean(displayedQuote);
  // Distinguish "the provider you pinned is unavailable, but others still work"
  // from "nothing quotes this amount". In auto mode the hook switches to the
  // best remaining provider, so an outdated state that still has other
  // successful quotes means the user pinned the now-unavailable one — point them
  // at the provider options rather than only the amount.
  const hasAlternativeQuotes = (quote.successfulQuotes?.length ?? 0) > 0;
  const outdatedHeading = hasAlternativeQuotes
    ? t("transfer.quoteProviderUnavailableTitle")
    : t("transfer.noQuotesAvailableTitle");
  const outdatedDescription = hasAlternativeQuotes
    ? t("transfer.quoteProviderUnavailableDescription")
    : t("transfer.noQuotesAvailableDescription");

  const { data: assetsInOsmosis } = useQuery(
    api.edge.assets.getBridgeAssetWithVariants.queryOptions(
      {
        findMinDenomOrSymbol: selectedDenom!,
      },
      {
        enabled: !isNil(selectedDenom),
        gcTime: 10 * 60 * 1000, // 10 minutes
        staleTime: 10 * 60 * 1000, // 10 minutes
      }
    )
  );

  // Find the asset variant or default to the first asset in the list for display metadata
  const fromVariantAsset =
    assetsInOsmosis?.find(
      (asset) => asset.coinMinimalDenom === fromAsset.address
    ) ?? assetsInOsmosis?.[0];
  const toVariantAsset =
    assetsInOsmosis?.find(
      (asset) => asset.coinMinimalDenom === toAsset.address
    ) ?? assetsInOsmosis?.[0];

  return (
    <div className="flex w-full flex-col gap-1 p-4 md:py-2 md:px-0">
      <div className="pb-6 text-center text-h5 font-h5 1.5lg:pb-3 md:text-h6 md:font-h6">
        {t(
          direction === "withdraw"
            ? "transfer.confirmWithdrawTo"
            : "transfer.confirmDepositTo",
          { chain: toChain.prettyName }
        )}
      </div>
      <p className="body1 1.5lg:caption pb-6 text-center text-osmoverse-400 md:pb-3">
        {t(
          direction === "withdraw"
            ? "transfer.reviewWithdrawP"
            : "transfer.reviewDepositP"
        )}
      </p>
      {/* Dim the last good quote while it is outdated so it reads as "not
          current" without disappearing; the expired warning below explains it
          and Confirm stays disabled (MTN-351). */}
      <div
        className={`flex flex-col gap-1 transition-opacity ${
          isQuoteOutdated ? "opacity-60" : ""
        }`}
      >
        {displayedQuote && (
          <AssetBox
            type="from"
            assetImageUrl={fromVariantAsset?.coinImageUrl ?? "/"}
            chain={fromChain}
            address={fromAddress}
            walletImageUrl={fromWalletIcon}
            value={displayedQuote.quote.input.fiatValue}
            coin={displayedQuote.quote.input.amount}
          />
        )}
        <TransferDetails
          {...quote}
          selectedQuote={displayedQuote}
          fromDisplayChain={fromChain}
        />
        {displayedQuote && (
          <AssetBox
            type="to"
            assetImageUrl={toVariantAsset?.coinImageUrl ?? "/"}
            chain={toChain}
            address={toAddress}
            walletImageUrl={toWalletIcon}
            value={displayedQuote.expectedOutputFiat}
            coin={displayedQuote.expectedOutput}
            isManualAddress={isManualAddress}
          />
        )}
      </div>
      <div className="caption pt-6 text-center text-osmoverse-400 md:pt-4">
        {t("transfer.risks")}{" "}
        <Link
          href="/disclaimer#providers-and-bridge-disclaimer"
          target="_blank"
          className="mx-auto text-xs font-semibold text-wosmongton-300 hover:text-rust-200"
        >
          {t("transfer.learnMore")}
        </Link>
      </div>
      {/* Multi-transaction route: explain the extra signature up front, then
          narrate the phase while the transfer is mid-flight. */}
      {quote.multiTx && (
        <div className="flex gap-3 rounded-[20px] border-2 border-osmoverse-700 p-5 py-3 mt-3">
          <Icon id="info" className="h-6 w-6 shrink-0 text-wosmongton-300" />
          <div className="flex flex-col">
            <h1 className="body2">
              {t("transfer.multiTxTitle", {
                steps: String(quote.multiTx.totalSteps),
              })}
            </h1>
            <p className="body2 text-osmoverse-300">
              {quote.multiTxPhase === "waiting-arrival"
                ? t("transfer.multiTxWaitingForFunds", {
                    chain: quote.multiTx.intermediatePrettyName,
                  })
                : quote.multiTxPhase === "step2-signing"
                  ? t("transfer.multiTxSignFinal", {
                      chain: quote.multiTx.intermediatePrettyName,
                    })
                  : t("transfer.multiTxDescription", {
                      chain: quote.multiTx.intermediatePrettyName,
                    })}
            </p>
            {quote.multiTx.finalStepGasWarning &&
              quote.multiTx.finalStepGasFeeDenom &&
              !quote.multiTxPhase && (
                <p className="body2 text-rust-300">
                  {t("transfer.multiTxGasWarning", {
                    denom: quote.multiTx.finalStepGasFeeDenom,
                    chain: quote.multiTx.intermediatePrettyName,
                  })}
                </p>
              )}
          </div>
        </div>
      )}
      {/* Render whatever message the hook set: `errorBoxMessage` already carries
          the most specific copy (insufficient fees, account not found, invalid
          address, withdrawals unavailable, no quotes, the pinned-option-
          unavailable text, …), so prefer it. Fall back to the plain outdated
          copy only for the transient gap where the quote is outdated but the
          hook has set no message yet (e.g. a refetch still in flight). The terms
          above stay on screen, dimmed, and Confirm is disabled. The loss
          checkbox renders only when a high-loss warning owns the slot. */}
      {(isQuoteOutdated || quote.errorBoxMessage) && (
        <div className="flex flex-col gap-3 pt-3">
          <div className="flex animate-[fadeIn_0.25s] gap-3 rounded-[20px] border-2 border-rust-600 p-5 py-3">
            <Icon id="alert-triangle" className="h-6 w-6 text-rust-600" />
            <div className="flex flex-col">
              <h1 className="body2">
                {quote.errorBoxMessage?.heading ?? outdatedHeading}
              </h1>
              <p className="body2 text-osmoverse-300">
                {quote.errorBoxMessage?.description ?? outdatedDescription}
              </p>
            </div>
          </div>
          {!isQuoteOutdated && hasLossWarning && (
            <LossAcknowledgementCheckbox
              label={t("transfer.lossAcknowledgement")}
              checked={quote.hasAcknowledgedLoss}
              onCheckedChange={quote.setLossAcknowledged}
            />
          )}
        </div>
      )}
      <div className="flex w-full items-center gap-3 py-3 md:py-2">
        {/* A multi-tx flow must not offer an exit mid-flow: after the first
            transaction broadcasts, leaving this screen only strands the user
            between steps (the transfer itself continues). isTxPending covers
            the wallet-prompt/broadcast window; multiTxPhase covers the
            arrival wait and the second signature; approval is part of the
            same commitment. */}
        {!quote.isTxPending &&
          !quote.isApprovingToken &&
          !quote.multiTxPhase && (
            <Button
              className="w-full md:h-12"
              variant="secondary"
              onClick={onCancel}
              disabled={quote.isTxPending}
            >
              <div className="md:subtitle1 text-h6 font-h6">
                {t("transfer.cancel")}
              </div>
            </Button>
          )}
        <Button
          className="w-full md:h-12"
          variant={hasLossWarning ? "destructive" : "default"}
          onClick={onConfirm}
          disabled={
            (!quote.userCanAdvance && !hasLossWarning) ||
            (hasLossWarning && quote.warningNeedsAcknowledgement) ||
            quote.isTxPending ||
            quote.isApprovingToken ||
            Boolean(quote.multiTxPhase)
          }
        >
          <div className="md:subtitle1 text-h6 font-h6">
            {quote?.txButtonText ?? t("transfer.confirm")}
          </div>
        </Button>
      </div>
    </div>
  );
};

const AssetBox: FunctionComponent<{
  type: "from" | "to";
  assetImageUrl: string;
  address: string;
  chain: BridgeChainWithDisplayInfo;
  walletImageUrl: string | undefined;
  value: PricePretty | undefined;
  coin: CoinPretty;
  isManualAddress?: boolean;
}> = ({
  type,
  assetImageUrl,
  chain,
  address,
  walletImageUrl,
  value,
  coin,
  isManualAddress,
}) => {
  const { t } = useTranslation();
  const { isMobile } = useWindowSize();

  const { hasCopied, onCopy } = useClipboard(address, 3000);

  const ChainAndWallet = isMobile ? (
    <div className="caption flex gap-2 p-3 text-osmoverse-300">
      {t(type === "from" ? "transfer.from" : "transfer.to")}
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <ChainLogo
            prettyName={chain.prettyName}
            color={chain.color}
            logoUri={chain.logoUri}
            size="xs"
          />{" "}
          <span>{chain.prettyName}</span>
        </div>
        <div className="flex items-center gap-2">
          {isManualAddress || !walletImageUrl ? (
            <Icon id="wallet" className="text-wosmongton-200" />
          ) : (
            <Image
              alt="wallet image"
              src={walletImageUrl}
              width={16}
              height={16}
            />
          )}
          <Tooltip
            maxWidth="500px"
            content={hasCopied ? t("copied") : address}
            hideOnClick={false}
          >
            <button
              onClick={() => {
                onCopy();
              }}
              className="text-wosmongton-200"
            >
              {shorten(address, { prefixLength: 12 })}
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  ) : (
    <div className="flex place-content-between items-center px-6 py-3 text-osmoverse-300">
      <div className="flex items-center gap-2">
        {t(type === "from" ? "transfer.from" : "transfer.to")}{" "}
        <ChainLogo
          prettyName={chain.prettyName}
          color={chain.color}
          logoUri={chain.logoUri}
        />{" "}
        <span>{chain.prettyName}</span>
      </div>
      <div className="flex items-center gap-2">
        {walletImageUrl ? (
          <Image
            alt="wallet image"
            src={walletImageUrl}
            width={24}
            height={24}
          />
        ) : (
          <Icon id="wallet" className="text-wosmongton-200" />
        )}
        <Tooltip
          maxWidth="500px"
          content={hasCopied ? t("copied") : address}
          hideOnClick={false}
        >
          <button
            onClick={() => {
              onCopy();
            }}
            className="body1 text-wosmongton-200"
          >
            {shorten(address)}
          </button>
        </Tooltip>
      </div>
    </div>
  );

  return (
    <div className="flex w-full flex-col rounded-2xl border border-osmoverse-700">
      <div className="flex place-content-between items-center p-6 md:p-3">
        <div className="flex items-center gap-4 md:gap-2">
          <div className="h-8 w-8 shrink-0 overflow-hidden rounded-full md:h-12 md:w-12">
            <EntityImage
              logoURIs={{
                png: assetImageUrl,
              }}
              name={coin.denom}
              symbol={coin.denom}
              width={isMobile ? 32 : 48}
              height={isMobile ? 32 : 48}
            />
          </div>
          <div className="md:flex md:flex-col md:gap-1">
            <div className="md:body2 text-h6 font-h6">
              {t(type === "from" ? "transfer.transfer" : "transfer.receive", {
                denom: isMobile ? "" : coin.denom,
              })}
            </div>
            {isMobile && (
              <div className="caption text-osmoverse-300">{coin.denom}</div>
            )}
          </div>
        </div>
        <div className="text-right md:flex md:flex-col md:gap-1">
          <div className="subtitle1 md:body2">
            {value ? (
              <>
                {type === "to" && "~"}{" "}
                {value.inequalitySymbol(false).toString()}
              </>
            ) : (
              formatPretty(coin, {
                maxDecimals: 6,
              })
            )}
          </div>
          <div className="body1 md:caption text-osmoverse-300">
            {value ? (
              <>
                {type === "to" && "~"}{" "}
                {formatPretty(coin, {
                  maxDecimals: 6,
                })}
              </>
            ) : (
              coin.denom
            )}
          </div>
        </div>
      </div>
      <div className="h-[1px] w-full self-center bg-osmoverse-700" />
      {ChainAndWallet}
    </div>
  );
};

/** Assumes the first provider in the list is the selected provider. */
const TransferDetails: FunctionComponent<
  BridgeQuote & { fromDisplayChain: BridgeChainWithDisplayInfo }
> = (quote) => {
  const [detailsRef, { height: detailsHeight, y: detailsOffset }] =
    useMeasure<HTMLDivElement>();
  const { t } = useTranslation();
  const { isMobile } = useWindowSize();
  const {
    selectedQuote,
    fromDisplayChain,
    selectedQuoteUpdatedAt,
    refetchInterval,
    isRefetchingQuote,
    isTxPending,
  } = quote;

  if (!selectedQuote) return null;

  const { estimatedTime } = selectedQuote;
  const estTime = estimatedTime.humanize();
  // The speed is picked on the amount screen; review only shows the choice.
  const speedLabel = quote.fastTransfer
    ? t(
        quote.fastTransfer.isFastSelected
          ? "transfer.fastSpeed"
          : "transfer.standardSpeed"
      )
    : undefined;
  const collapsedHeight = isMobile ? 46 : 74;
  const expandedPadding = isMobile ? 10 : 0;

  return (
    <Disclosure defaultOpen={quote.highLossWarningActive}>
      {({ open }) => (
        <div
          className="flex flex-col gap-3 overflow-hidden px-6 transition-height duration-300 ease-inOutBack md:px-3"
          style={{
            height: open
              ? detailsHeight +
                detailsOffset +
                collapsedHeight +
                expandedPadding // collapsed height
              : collapsedHeight,
          }}
        >
          <DisclosureButton className="md:caption flex place-content-between items-center py-3 md:py-2">
            {open ? (
              <div className="subtitle1">{t("transfer.transferDetails")}</div>
            ) : (
              <div className="flex items-center gap-3 text-osmoverse-300 md:gap-1.5">
                {selectedQuoteUpdatedAt && (
                  <QueryRemainingTime
                    className="flex !h-12 !w-12 items-center justify-center rounded-full md:!h-8 md:!w-8"
                    dataUpdatedAt={selectedQuoteUpdatedAt}
                    refetchInterval={refetchInterval}
                    isPaused={isRefetchingQuote || isTxPending}
                    strokeWidth={2}
                  >
                    <Icon id="down-arrow" className="md:h-4 md:w-4" />
                  </QueryRemainingTime>
                )}
                <div className="flex items-center gap-1">
                  <Icon id="stopwatch" className="h-4 w-4 text-osmoverse-400" />
                  <p className="first-letter:capitalize">
                    {estTime}
                    {speedLabel && ` · ${speedLabel}`}
                  </p>
                </div>
              </div>
            )}
            <ExpandDetailsControlContent
              warnUserOfPriceImpact={quote.warnUserOfPriceImpact}
              warnUserOfSlippage={quote.warnUserOfSlippage}
              warnUserOfUnknownSwapImpact={quote.warnUserOfUnknownSwapImpact}
              selectedQuoteUpdatedAt={quote.selectedQuoteUpdatedAt}
              refetchInterval={quote.refetchInterval}
              selectedQuote={selectedQuote}
              isRemainingTimePaused={isRefetchingQuote || isTxPending}
              open={open}
              // A high-loss quote opens this panel by default, so the countdown
              // has to survive expansion — a drifted quote silently unticks the
              // acknowledgement below. Rendered here rather than beside the
              // title so it does not grow the header past `collapsedHeight`.
              showRemainingTime={open}
            />
          </DisclosureButton>
          <DisclosurePanel ref={detailsRef} className="flex flex-col gap-3">
            <BridgeProviderDropdownRow
              successfulQuotes={quote.successfulQuotes}
              setSelectedBridgeProvider={quote.setSelectedBridgeProvider}
              isRefetchingQuote={quote.isRefetchingQuote}
              selectedQuote={selectedQuote}
            />
            {speedLabel && (
              <QuoteDetailRow
                label={t("transfer.transferSpeed")}
                isLoading={quote.isRefetchingQuote}
              >
                <p className="text-osmoverse-100">{speedLabel}</p>
              </QuoteDetailRow>
            )}
            <EstimatedTimeRow
              isRefetchingQuote={quote.isRefetchingQuote}
              selectedQuote={selectedQuote}
            />
            <ProviderFeesRow
              isRefetchingQuote={quote.isRefetchingQuote}
              selectedQuote={selectedQuote}
            />
            <NetworkFeeRow
              isRefetchingQuote={quote.isRefetchingQuote}
              selectedQuote={selectedQuote}
              fromChainName={fromDisplayChain.prettyName}
            />
            <TotalFeesRow
              isRefetchingQuote={quote.isRefetchingQuote}
              selectedQuote={selectedQuote}
            />
          </DisclosurePanel>
        </div>
      )}
    </Disclosure>
  );
};
