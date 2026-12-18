import { BridgeChain } from "@osmosis-labs/bridge";
import {
  BitcoinCashChainInfo,
  BitcoinChainInfo,
  DogecoinChainInfo,
  LitecoinChainInfo,
  SolanaChainInfo,
  TonChainInfo,
  XrplChainInfo,
} from "@osmosis-labs/utils";
import { useQuery } from "@tanstack/react-query";

import { useTRPC } from "~/utils/trpc";

export const useTransactionChain = ({ chain }: { chain: BridgeChain }) => {
  const api = useTRPC();
  const { data: cosmosChain } = useQuery(
    api.edge.chains.getCosmosChain.queryOptions(
      {
        findChainNameOrId: chain!.chainId.toString(),
      },
      {
        enabled: chain?.chainType === "cosmos",
        throwOnError: false,
      }
    )
  );
  const { data: evmChain } = useQuery(
    api.edge.chains.getEvmChain.queryOptions(
      {
        chainId: Number(chain!.chainId),
      },
      {
        enabled: chain?.chainType === "evm",
        throwOnError: false,
      }
    )
  );

  const { chainPrettyName, chainLogoUri } = (() => {
    if (chain?.chainType === "cosmos") {
      return {
        chainPrettyName: cosmosChain?.prettyName,
        chainLogoUri:
          cosmosChain?.logo_URIs?.png ?? cosmosChain?.logo_URIs?.svg,
        // chainColor: cosmosChain?.logo_URIs?.theme?.primary_color_hex,
      };
    } else if (chain?.chainType === "evm") {
      return {
        chainPrettyName: evmChain?.name,
        chainLogoUri: evmChain?.relativeLogoUrl,
        // chainColor: evmChain?.color,
      };
    } else if (chain?.chainType === "bitcoin") {
      return {
        chainPrettyName: BitcoinChainInfo.prettyName,
        chainLogoUri: BitcoinChainInfo.logoUri,
        // chainColor: BitcoinChainInfo.color,
      };
    } else if (chain?.chainType === "doge") {
      return {
        chainPrettyName: DogecoinChainInfo.prettyName,
        chainLogoUri: DogecoinChainInfo.logoUri,
        // chainColor: DogecoinChainInfo.color,
      };
    } else if (chain?.chainType === "litecoin") {
      return {
        chainPrettyName: LitecoinChainInfo.prettyName,
        chainLogoUri: LitecoinChainInfo.logoUri,
        // chainColor: LitecoinChainInfo.color,
      };
    } else if (chain?.chainType === "bitcoin-cash") {
      return {
        chainPrettyName: BitcoinCashChainInfo.prettyName,
        chainLogoUri: BitcoinCashChainInfo.logoUri,
        // chainColor: BitcoinCashChainInfo.color,
      };
    } else if (chain?.chainType === "xrpl") {
      return {
        chainPrettyName: XrplChainInfo.prettyName,
        chainLogoUri: XrplChainInfo.logoUri,
        // chainColor: XrplChainInfo.color,
      };
    } else if (chain?.chainType === "ton") {
      return {
        chainPrettyName: TonChainInfo.prettyName,
        chainLogoUri: TonChainInfo.logoUri,
        // chainColor: TonChainInfo.color,
      };
    } else if (chain?.chainType === "solana") {
      return {
        chainPrettyName: SolanaChainInfo.prettyName,
        chainLogoUri: SolanaChainInfo.logoUri,
        // chainColor: SolanaChainInfo.color,
      };
    }
    return {
      chainPrettyName: undefined,
      chainLogoUri: undefined,
      // chainColor: undefined,
    };
  })();

  return {
    chainPrettyName,
    chainLogoUri,
    chainColor: undefined,
    cosmosChain,
    evmChain,
  };
};
