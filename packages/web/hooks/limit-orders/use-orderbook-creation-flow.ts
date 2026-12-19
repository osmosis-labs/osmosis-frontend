import { Int } from "@osmosis-labs/unit";
import { getAssetFromAssetList } from "@osmosis-labs/utils";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { POOL_CREATION_FEE_COIN } from "~/components/complex/pool/create";
import { OsmosisChainInfo } from "~/config/chain";
import { ClientAssetLists as AssetLists } from "~/config/generated/client-asset-lists";
import { useWalletSelect } from "~/hooks";
import { useTranslation } from "~/hooks/language";
import { useCreateOrderbook } from "~/hooks/limit-orders/use-create-orderbook";
import { useOrderbookRatioGuard } from "~/hooks/limit-orders/use-orderbook-ratio-guard";
import { useWallet } from "~/hooks/use-wallet";
import { useTRPC } from "~/utils/trpc";

/**
 * The confirm-modal flow shared by every orderbook-creation entry point (the
 * Limit tab and the Pay With / Receive dropdown): modal and fee-acknowledgement
 * state, the wallet handoff, the confirm-time ratio guard, and a balance
 * precheck against the pool creation fee. Callers render
 * `CreateOrderbookModal` with `modalProps` and decide what success means for
 * their UI via `onCreated`.
 *
 * Denoms must be resolved minimal denoms (never URL symbols): they end up in
 * the instantiate message. Decimals come from the same asset-list entry as
 * the denom, so the ratio guard can never pair one asset's denom with another
 * asset's decimals.
 */
export function useOrderbookCreationFlow({
  baseDenom,
  quoteDenom,
  onCreated,
}: {
  baseDenom: string;
  quoteDenom: string;
  onCreated?: () => void;
}) {
  const api = useTRPC();
  const { t } = useTranslation();
  const { address, isWalletConnected } = useWallet();
  const { onOpenWalletSelect } = useWalletSelect();

  const [isOpen, setIsOpen] = useState(false);
  const [acknowledgeFee, setAcknowledgeFee] = useState(false);

  const baseAsset = useMemo(
    () =>
      baseDenom
        ? getAssetFromAssetList({
            assetLists: AssetLists,
            coinMinimalDenom: baseDenom,
          })
        : undefined,
    [baseDenom]
  );
  const quoteAsset = useMemo(
    () =>
      quoteDenom
        ? getAssetFromAssetList({
            assetLists: AssetLists,
            coinMinimalDenom: quoteDenom,
          })
        : undefined,
    [quoteDenom]
  );

  const {
    createOrderbook,
    isCreating,
    error: createError,
    resetError,
  } = useCreateOrderbook({ baseDenom, quoteDenom });

  const { isBlocked: isRatioBlocked, isRatioTooLow } = useOrderbookRatioGuard({
    baseDenom,
    quoteDenom,
    baseDecimals: baseAsset?.decimals,
    quoteDecimals: quoteAsset?.decimals,
  });

  const { data: balances, isFetching: isFetchingBalances } = useQuery(
    api.local.balances.getUserBalances.queryOptions(
      { bech32Address: address ?? "" },
      { enabled: isOpen && !!address }
    )
  );
  const hasInsufficientFeeBalance = useMemo(() => {
    if (!balances) return false;
    const held =
      balances.find((b) => b.denom === POOL_CREATION_FEE_COIN.denom)?.amount ??
      "0";
    return new Int(held).lt(new Int(POOL_CREATION_FEE_COIN.amount));
  }, [balances]);

  // Every way the modal closes (dismiss, wallet handoff, success) goes through
  // here so the acknowledgement and any previous attempt's error never carry
  // over to the next open.
  const close = () => {
    setIsOpen(false);
    setAcknowledgeFee(false);
    resetError();
  };

  // Anything still loading keeps the confirm disabled (fail closed); settled
  // blocks get a reason the modal shows instead of closing silently.
  const isConfirmPending =
    isWalletConnected &&
    (!baseAsset ||
      !quoteAsset ||
      (isRatioBlocked && !isRatioTooLow) ||
      !balances ||
      isFetchingBalances);
  const blockedReason = isRatioTooLow
    ? t("limitOrders.unavailable", { denom: baseAsset?.symbol ?? baseDenom })
    : isWalletConnected && hasInsufficientFeeBalance
      ? t("errors.insufficientBal")
      : undefined;

  const confirm = async () => {
    if (!isWalletConnected) {
      // Hand the user to the wallet selector rather than silently closing.
      close();
      onOpenWalletSelect({
        walletOptions: [
          { walletType: "cosmos", chainId: OsmosisChainInfo.chainId },
        ],
      });
      return;
    }
    // Re-checked at click time: the modal can sit open while prices and
    // balances load or move, and only a settled, passing verdict may sign.
    if (isConfirmPending || blockedReason) return;
    try {
      await createOrderbook();
      close();
      onCreated?.();
    } catch {
      // createOrderbook sets the error the modal shows; keep it open.
    }
  };

  return {
    isOpen,
    open: () => setIsOpen(true),
    close,
    modalProps: {
      isOpen,
      onRequestClose: close,
      isCreating,
      error: createError,
      acknowledgeFee,
      onAcknowledgeFee: setAcknowledgeFee,
      onConfirm: confirm,
      isConfirmPending,
      blockedReason,
    },
  };
}
