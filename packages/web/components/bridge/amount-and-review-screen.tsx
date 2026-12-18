import type { Bridge, BridgeSupportedAsset } from "@osmosis-labs/bridge";
import { CoinPretty } from "@osmosis-labs/unit";
import { isNil, noop } from "@osmosis-labs/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useMemo, useRef, useState } from "react";
import { getAddress } from "viem";

import { Screen, useScreenManager } from "~/components/screen-manager";
import { OsmosisChainInfo } from "~/config/chain";
import { BridgeScreen } from "~/hooks/bridge";
import { useEvmWalletAccount } from "~/hooks/evm-wallet";
import { useFeatureFlags } from "~/hooks/use-feature-flags";
import { usePhantomWallet } from "~/hooks/use-phantom-wallet";
import { useWallet } from "~/hooks/use-wallet";
import type { BridgeChainWithDisplayInfo } from "~/server/api/routers/bridge-transfer";
import { refetchUserQueries } from "~/stores";
import { useTRPC } from "~/utils/trpc";

import { AmountScreen } from "./amount-screen";
import { ReviewScreen } from "./review-screen";
import { useBridgeQuotes } from "./use-bridge-quotes";
import {
  SupportedAsset,
  useBridgesSupportedAssets,
} from "./use-bridges-supported-assets";

export type SupportedAssetWithAmount = SupportedAsset & { amount: CoinPretty };
export type SupportedBridgeInfo = {
  allBridges: Bridge[];
  quoteBridges: Bridge[];
  externalUrlBridges: Bridge[];
};

interface AmountAndConfirmationScreenProps {
  direction: "deposit" | "withdraw";
  selectedAssetDenom: string | undefined;
  onClose: () => void;
}

export const AmountAndReviewScreen = memo(
  ({
    direction,
    selectedAssetDenom,
    onClose,
  }: AmountAndConfirmationScreenProps) => {
    const api = useTRPC();
    const queryClient = useQueryClient();
    const { setCurrentScreen } = useScreenManager();

    const [fromAsset, setFromAsset] = useState<SupportedAssetWithAmount>();
    const [toAsset, setToAsset] = useState<SupportedAsset>();
    // True once the user deliberately picks a variant from the receive
    // dropdown, which stops the amount screen re-pointing `toAsset` to the
    // recommended variant. It lives here because the amount screen unmounts
    // while the review screen shows, and the pick must survive going back.
    const userHasPickedToAssetRef = useRef(false);
    const [fromChain, setFromChain] = useState<BridgeChainWithDisplayInfo>();
    const [toChain, setToChain] = useState<BridgeChainWithDisplayInfo>();

    const [cryptoAmount, setCryptoAmount] = useState<string>("");
    const [fiatAmount, setFiatAmount] = useState<string>("");

    const [manualToAddress, setManualToAddress] = useState<string>();

    // Wallets
    const { address: evmAddress, connector: evmConnector } =
      useEvmWalletAccount();

    const fromCosmosChainId =
      !isNil(fromChain) && fromChain.chainType === "cosmos"
        ? fromChain.chainId
        : undefined;
    // falls back to Osmosis when there is no cosmos chain; ignored in that case
    const { wallet: fromCosmosWallet, address: fromCosmosWalletAddress } =
      useWallet(fromCosmosChainId);
    const fromChainCosmosAccount = fromCosmosChainId
      ? fromCosmosWallet
      : undefined;
    const fromChainCosmosAddress = fromCosmosChainId
      ? fromCosmosWalletAddress
      : undefined;

    const toCosmosChainId =
      !isNil(toChain) && toChain.chainType === "cosmos"
        ? toChain.chainId
        : undefined;
    // falls back to Osmosis when there is no cosmos chain; ignored in that case
    const { wallet: toCosmosWallet, address: toCosmosWalletAddress } =
      useWallet(toCosmosChainId);
    const toChainCosmosAccount = toCosmosChainId ? toCosmosWallet : undefined;
    const toChainCosmosAddress = toCosmosChainId
      ? toCosmosWalletAddress
      : undefined;

    const featureFlags = useFeatureFlags();
    const { address: phantomAddress } = usePhantomWallet({
      restoreSession: featureFlags.solanaSkipRoutes === true,
    });

    const fromAddress =
      fromChain?.chainType === "evm"
        ? evmAddress
        : fromChain?.chainType === "solana"
          ? phantomAddress
          : fromChainCosmosAddress;
    const toAddress = !isNil(manualToAddress)
      ? manualToAddress
      : toChain?.chainType === "evm"
        ? evmAddress
        : toChainCosmosAddress;

    const fromWalletIcon =
      fromChain?.chainType === "evm"
        ? evmConnector?.icon
        : fromChain?.chainType === "solana"
          ? undefined
          : fromChainCosmosAccount?.walletInfo.logo;
    const toWalletIcon =
      toChain?.chainType === "evm"
        ? evmConnector?.icon
        : toChainCosmosAccount?.walletInfo.logo;

    const { data: assetsInOsmosis, isLoading: isLoadingAssetsInOsmosis } =
      useQuery(
        api.edge.assets.getBridgeAssetWithVariants.queryOptions(
          {
            findMinDenomOrSymbol: selectedAssetDenom ?? "",
          },
          {
            enabled: !isNil(selectedAssetDenom),
            gcTime: 10 * 60 * 1000, // 10 minutes
            staleTime: 10 * 60 * 1000, // 10 minutes
            throwOnError: true,
          }
        )
      );

    /**
     * Only find supported assets for the selected variant
     * when withdrawing.
     */
    const withdrawAsset =
      direction === "withdraw"
        ? assetsInOsmosis?.find(
            (asset) =>
              asset.coinDenom === selectedAssetDenom ||
              asset.coinMinimalDenom === selectedAssetDenom
          )
        : undefined;

    const supportedAssets = useBridgesSupportedAssets({
      assets: withdrawAsset ? [withdrawAsset] : assetsInOsmosis,
      // The full variant family, so the default-selection halt check can see a
      // sibling variant's halt flag even when `assets` is scoped to the single
      // selected variant on withdraw.
      variantAssets: assetsInOsmosis,
      chain: {
        chainId: OsmosisChainInfo.chainId,
        chainType: "cosmos",
      },
      direction,
    });

    const { supportedAssetsByChainId: counterpartySupportedAssetsByChainId } =
      supportedAssets;

    const hasSupportedChains =
      !supportedAssets.isLoading && supportedAssets.supportedChains.length > 0;

    /** Filter for bridges for the current to/from chain/asset selection. */
    const supportedBridgeInfo = useMemo<SupportedBridgeInfo>(() => {
      if (!fromAsset || !toAsset || !fromChain || !toChain)
        return {
          allBridges: [],
          quoteBridges: [],
          externalUrlBridges: [],
        };

      const bridgeInfo = {
        allBridges: new Set<Bridge>(),
        quoteBridges: new Set<Bridge>(),
        externalUrlBridges: new Set<Bridge>(),
      };

      const addToBridgeInfo = (
        bridge: Bridge,
        variants: BridgeSupportedAsset["transferTypes"]
      ) => {
        if (variants.includes("quote")) {
          bridgeInfo.quoteBridges.add(bridge as Bridge);
        }
        if (variants.includes("external-url")) {
          bridgeInfo.externalUrlBridges.add(bridge as Bridge);
        }
        bridgeInfo.allBridges.add(bridge as Bridge);
      };

      if (direction === "deposit") {
        // A refreshed source asset can drop the selected variant for one
        // render, until the amount screen's deposit effect realigns `toAsset`.
        Object.entries(
          fromAsset.supportedVariants[toAsset.address] ?? {}
        ).forEach(([bridge, variants]) =>
          addToBridgeInfo(bridge as Bridge, variants)
        );
      } else if (direction === "withdraw") {
        const counterpartyAssets =
          counterpartySupportedAssetsByChainId[toAsset.chainId];
        counterpartyAssets
          ?.filter(({ address }) => address === toAsset.address)
          .forEach((asset) => {
            Object.entries(asset.supportedVariants[fromAsset.address]).forEach(
              ([bridge, variants]) =>
                addToBridgeInfo(bridge as Bridge, variants)
            );
          });
      }

      return {
        allBridges: Array.from(bridgeInfo.allBridges),
        quoteBridges: Array.from(bridgeInfo.quoteBridges),
        externalUrlBridges: Array.from(bridgeInfo.externalUrlBridges),
      };
    }, [
      direction,
      fromAsset,
      fromChain,
      toAsset,
      toChain,
      counterpartySupportedAssetsByChainId,
    ]);

    const quote = useBridgeQuotes({
      toAddress,
      toChain,
      toAsset: (() => {
        if (!toAsset) return undefined;
        const asset = assetsInOsmosis?.find(
          (a) =>
            a.coinMinimalDenom === toAsset.address ||
            toAsset.denom === a.coinDenom
        );
        return {
          address:
            toChain?.chainType === "evm"
              ? getAddress(toAsset.address)
              : toAsset.address,
          decimals: toAsset.decimals,
          denom: toAsset.denom,
          imageUrl: asset?.coinImageUrl ?? assetsInOsmosis?.[0]?.coinImageUrl,
          isUnstable: !!asset?.isUnstable,
        };
      })(),
      fromAddress,
      fromChain,
      fromAsset: (() => {
        if (!fromAsset) return undefined;
        const asset = assetsInOsmosis?.find(
          (a) =>
            a.coinMinimalDenom === fromAsset.address ||
            fromAsset.denom === a.coinDenom
        );
        return {
          address:
            fromChain?.chainType === "evm"
              ? getAddress(fromAsset.address)
              : fromAsset.address,
          decimals: fromAsset.decimals,
          denom: fromAsset.denom,
          amount: fromAsset.amount,
          imageUrl: asset?.coinImageUrl ?? assetsInOsmosis?.[0]?.coinImageUrl,
          isUnstable: !!asset?.isUnstable,
        };
      })(),
      direction,
      onRequestClose: onClose,
      inputAmount: cryptoAmount,
      bridges: supportedBridgeInfo.quoteBridges,
      onTransfer: () => {
        // Ensures user queries are reset for other chains txs, since
        // only cosmos txs reset queries from root store
        if (
          fromChain?.chainType !== "cosmos" ||
          toChain?.chainType !== "cosmos"
        ) {
          refetchUserQueries({ api, queryClient });
        }

        setToAsset(undefined);
        setFromAsset(undefined);
        setCryptoAmount("0");
        setFiatAmount("0");
      },
    });

    if (!selectedAssetDenom) {
      setCurrentScreen(BridgeScreen.Asset);
      return null;
    }

    return (
      <>
        <Screen screenName={BridgeScreen.Amount}>
          {({ setCurrentScreen }) => (
            <AmountScreen
              direction={direction}
              selectedDenom={selectedAssetDenom!}
              assetsInOsmosis={assetsInOsmosis}
              isLoadingAssetsInOsmosis={isLoadingAssetsInOsmosis}
              bridgesSupportedAssets={supportedAssets}
              supportedBridgeInfo={supportedBridgeInfo}
              hasSupportedChains={hasSupportedChains}
              fromChain={fromChain}
              setFromChain={setFromChain}
              toChain={toChain}
              setToChain={setToChain}
              manualToAddress={manualToAddress}
              setManualToAddress={setManualToAddress}
              toAddress={toAddress}
              fromAsset={fromAsset}
              setFromAsset={setFromAsset}
              toAsset={toAsset}
              setToAsset={setToAsset}
              userHasPickedToAssetRef={userHasPickedToAssetRef}
              cryptoAmount={cryptoAmount}
              setCryptoAmount={setCryptoAmount}
              fiatAmount={fiatAmount}
              setFiatAmount={setFiatAmount}
              quote={quote}
              onConfirm={() => setCurrentScreen(BridgeScreen.Review)}
            />
          )}
        </Screen>
        <Screen screenName={BridgeScreen.Review}>
          {({ goBack }) => (
            <>
              {fromChain &&
                toChain &&
                fromAddress &&
                toAddress &&
                fromAsset &&
                toAsset && (
                  <ReviewScreen
                    direction={direction}
                    selectedDenom={selectedAssetDenom!}
                    fromChain={fromChain}
                    toChain={toChain}
                    fromAsset={fromAsset}
                    toAsset={toAsset}
                    fromAddress={fromAddress}
                    toAddress={toAddress}
                    fromWalletIcon={fromWalletIcon}
                    toWalletIcon={toWalletIcon}
                    quote={quote}
                    onCancel={goBack}
                    onConfirm={() => {
                      quote.onTransfer().catch(noop);
                    }}
                    isManualAddress={!isNil(manualToAddress)}
                  />
                )}
            </>
          )}
        </Screen>
      </>
    );
  }
);
