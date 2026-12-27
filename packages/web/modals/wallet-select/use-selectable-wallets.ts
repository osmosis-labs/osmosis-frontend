import { useMemo } from "react";
import { Mutable } from "utility-types";
import { Connector } from "wagmi";

import { AvailableCosmosWallets } from "~/config/generated/cosmos-kit-wallet-list";
import { useEnsureEvmConnectors } from "~/config/wagmi";
import { CosmosWalletRegistry } from "~/config/wallet-registry";
import { useConnectEvmWallet } from "~/hooks/evm-wallet";

export const WagmiWalletConnectType = "walletConnect";
const WagmiMetamaskSdkType = "metaMask";

export function getDisplayableEvmConnector<T extends Connector>(wallet: T): T {
  const newWallet = { ...wallet } as Mutable<T>;

  if (wallet.name === "MetaMask") {
    newWallet.icon = "/logos/metamask.svg";
  }

  // wagmi stores the connector passed to `connect`, which is already this
  // displayable copy, so the account connector can come through here twice.
  if (
    wallet.type === WagmiMetamaskSdkType &&
    !wallet.name.endsWith(" Mobile")
  ) {
    newWallet.name = newWallet.name + " Mobile";
  }

  if (wallet.name === "WalletConnect") {
    newWallet.icon = "/logos/walletconnect.svg";
  }

  if (wallet.name === "Coinbase Wallet") {
    newWallet.icon = "/logos/coinbase.svg";

    if (wallet.type === "injected") {
      newWallet.name = "Coinbase Extension";
    }
  }

  if (wallet.name === "Keplr") {
    newWallet.name = "Keplr EVM";
    newWallet.icon = "/wallets/keplr.svg";
  }

  return newWallet;
}

export const useSelectableWallets = ({
  isMobile,
  includedWallets,
}: {
  isMobile: boolean;
  includedWallets: ("cosmos" | "evm")[];
}) => {
  const includeEvm = includedWallets.includes("evm");
  useEnsureEvmConnectors(includeEvm);
  const { connectors } = useConnectEvmWallet();

  const evmWallets = useMemo(() => {
    if (!includeEvm) return [];

    return (
      connectors
        .reduce(
          (acc, wallet) => {
            const walletToAdd = { ...wallet, walletType: "evm" as const };
            return [...acc, getDisplayableEvmConnector(walletToAdd)];
          },
          [] as (Connector & { walletType: "evm" })[]
        )
        // type === "injected" should come first
        .sort((a, b) => {
          if (a.type === "injected" && b.type !== "injected") return -1;
          if (a.type !== "injected" && b.type === "injected") return 1;
          return 0;
        })
    );
  }, [connectors, includeEvm]);

  const cosmosWallets = useMemo(() => {
    if (!includedWallets.includes("cosmos")) return [];
    return (
      CosmosWalletRegistry
        // If mobile, filter out browser wallets
        .reduce(
          (acc, wallet, _index, array) => {
            if (isMobile) {
              /**
               * If an extension wallet is found in mobile, this means that we are inside an app browser.
               * Therefore, we should only show that compatible extension wallet.
               * */
              if (acc.length > 0 && acc[0].name.endsWith("-extension")) {
                return acc;
              }

              const _window = window as Record<string, any>;
              const mobileWebModeName = "mobile-web";

              /**
               * If on mobile and `cdc_wallet` is in `window`, it means that the user enters
               * the frontend from Crypto.com's app in app browser. So, there is no need
               * to use wallet connect, as it resembles the extension's usage.
               */
              if (
                _window?.cdc_wallet?.cosmos &&
                _window?.cdc_wallet?.cosmos.mode === mobileWebModeName
              ) {
                return array
                  .filter(
                    (wallet) =>
                      wallet.name === AvailableCosmosWallets.CryptocomWallet
                  )
                  .map((wallet) => ({ ...wallet, mobileDisabled: false }));
              }

              /**
               * If on mobile and `keplr` is in `window`, it means that the user enters
               * the frontend from Keplr's app in app browser. So, there is no need
               * to use wallet connect, as it resembles the extension's usage.
               */
              if (
                _window?.keplr &&
                _window?.keplr?.mode === mobileWebModeName
              ) {
                return array
                  .filter(
                    (wallet) => wallet.name === AvailableCosmosWallets.Keplr
                  )
                  .map((wallet) => ({ ...wallet, mobileDisabled: false }));
              }

              /**
               * If on mobile and `huallet` is in `window`, also show Huallet. Its provider
               * does not tell its in-app browser from the extension in a narrow window or
               * in Firefox for Android, so keep the wallet connect options.
               */
              if (_window?.huallet) {
                return array.filter(
                  (wallet) =>
                    wallet.name === AvailableCosmosWallets.Huallet ||
                    wallet.name.endsWith("mobile")
                );
              }

              /**
               * If user is in a normal mobile browser, show only wallet connect
               */
              return wallet.name.endsWith("mobile") ? [...acc, wallet] : acc;
            }

            return [...acc, wallet];
          },
          [] as (typeof CosmosWalletRegistry)[number][]
        )
        .map((wallet) => ({
          ...wallet,
          walletType: "cosmos" as const,
        }))
    );
  }, [includedWallets, isMobile]);

  return { evmWallets, cosmosWallets };
};
