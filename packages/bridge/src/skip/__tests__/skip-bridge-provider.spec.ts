import { type CacheEntry } from "@osmosis-labs/server";
import { estimateGasFee, simulateCosmosTxBody } from "@osmosis-labs/tx";
import { Dec } from "@osmosis-labs/unit";
import { NativeEVMTokenConstantAddress } from "@osmosis-labs/utils";
import { LRUCache } from "lru-cache";
import { http, HttpResponse } from "msw";
import { createPublicClient } from "viem";

import { MockAssetLists } from "../../__tests__/mock-asset-lists";
import { server } from "../../__tests__/msw";
import {
  BridgeFeeExceedsBudgetMessage,
  BridgeRouteExpiredMessage,
} from "../../errors";
import {
  BridgeChain,
  BridgeProviderContext,
  BridgeTransactionRequest,
  CosmosBridgeTransactionRequest,
  EvmBridgeTransactionRequest,
  GetBridgeQuoteParams,
} from "../../interface";
import { raiseMinAssetToDestinationInput, SkipBridgeProvider } from "..";
import { SkipMsg, SkipMsgsRequest } from "../types";
import {
  ETH_BaseToOsmosisAllEth_GoFastMsgs,
  ETH_BaseToOsmosisAllEth_GoFastRoute,
  ETH_EthereumToOsmosis_Msgs,
  ETH_EthereumToOsmosis_Route,
  ETH_OsmosisToEthereum_DestinationSwap_Msgs,
  ETH_OsmosisToEthereum_DestinationSwap_Route,
  ETH_OsmosisToEthereum_Msgs,
  ETH_OsmosisToEthereum_Route,
  GoFastSkipAssets,
  SkipAssets,
  SkipChains,
  USDC_EthereumToOsmosisAlloy_MultiTxMsgs,
  USDC_EthereumToOsmosisAlloy_MultiTxRoute,
} from "./mocks";

jest.mock("viem", () => ({
  ...jest.requireActual("viem"),
  createPublicClient: jest.fn().mockImplementation(() => ({
    estimateGas: jest.fn().mockResolvedValue(BigInt("21000")),
    request: jest.fn().mockResolvedValue("0x4a817c800"),
    getGasPrice: jest.fn().mockResolvedValue(BigInt("20000000000")),
    estimateFeesPerGas: jest.fn().mockResolvedValue({
      maxFeePerGas: BigInt("40000000000"),
      maxPriorityFeePerGas: BigInt("1000000000"),
    }),
    readContract: jest.fn().mockResolvedValue(BigInt("100")),
    // Senders are key-held accounts unless a test says otherwise.
    getCode: jest.fn().mockResolvedValue(undefined),
  })),
  encodeFunctionData: jest.fn().mockReturnValue("0xabcdef"),
  encodePacked: jest.fn().mockReturnValue("0xabcdef"),
  keccak256: jest.fn().mockReturnValue("0xabcdef"),
}));

jest.mock("@osmosis-labs/tx", () => ({
  ...jest.requireActual("@osmosis-labs/tx"),
  estimateGasFee: jest.fn(),
  simulateCosmosTxBody: jest.fn(),
}));

jest.mock("@cosmjs/proto-signing", () => ({
  ...jest.requireActual("@cosmjs/proto-signing"),
  Registry: jest.fn().mockReturnValue({
    encodeAsAny: jest.fn().mockReturnValue("any"),
  }),
}));

beforeEach(() => {
  server.use(
    http.get("https://api.skip.build/v2/fungible/assets", () => {
      return HttpResponse.json(SkipAssets);
    }),
    http.get("https://api.skip.build/v2/info/chains", () => {
      return HttpResponse.json(SkipChains);
    })
  );
  jest.clearAllMocks();
});

describe("SkipBridgeProvider", () => {
  let provider: SkipBridgeProvider;
  let ctx: BridgeProviderContext;

  beforeEach(() => {
    ctx = {
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({
        max: 500,
      }),
      assetLists: MockAssetLists,
      // not used
      chainList: [],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
    };
    provider = new SkipBridgeProvider(ctx);
  });

  it("should get a quote - ETH.axl from Osmosis to Ethereum", async () => {
    server.use(
      http.post("https://api.skip.build/v2/fungible/route", () =>
        HttpResponse.json(ETH_OsmosisToEthereum_Route)
      ),
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(ETH_OsmosisToEthereum_Msgs)
      )
    );

    // Mock gas fee estimation of IBC transfer
    (estimateGasFee as jest.Mock).mockResolvedValue({
      gas: "420000",
      amount: [
        {
          denom: "uosmo",
          amount: "1232",
        },
      ],
    });

    const quote = await provider.getQuote({
      fromAmount: "10000000000000000000",
      fromAsset: {
        denom: "ETH",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
      },
      fromChain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      toAsset: {
        denom: "WETH",
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        decimals: 18,
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      fromAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
      toAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
      slippage: 1,
    });

    expect(quote).toBeDefined();
    expect(quote).toMatchObject({
      input: {
        amount: "10000000000000000000",
        denom: "ETH",
        coinGeckoId: "axlweth",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
      },
      expectedOutput: {
        amount: "9992274579512577377",
        denom: "WETH",
        coinGeckoId: "weth",
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        decimals: 18,
        priceImpact: "0",
      },
      fromChain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      transferFee: {
        amount: "7725420487422623",
        denom: "WETH",
        coinGeckoId: undefined,
        chainId: 1,
        address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
        decimals: 18,
        // Cosmos-source: no explicit fee_behavior and not EVM-source,
        // so the fee is treated as deducted from the transferred amount
        isAdditive: false,
      },
      estimatedTime: 30,
      transactionRequest: {
        type: "cosmos",
        msgs: [
          {
            typeUrl: "/ibc.applications.transfer.v1.MsgTransfer",
            value: {
              sourcePort: "transfer",
              sourceChannel: "channel-208",
              token: {
                denom:
                  "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
                amount: "10000000000000000000",
              },
              sender: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
              receiver:
                "axelar1dv4u5k73pzqrxlzujxg3qp8kvc3pje7jtdvu72npnt5zhq05ejcsn5qme5",
              timeoutHeight: {
                revisionNumber: "1",
                revisionHeight: "1000",
              },
              timeoutTimestamp: 1718978568036848600,
              memo: '{"destination_chain":"Ethereum","destination_address":"0xD397883c12b71ea39e0d9f6755030205f31A1c96","payload":[0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,120,99,236,5,177,35,136,92,118,9,176,92,53,223,119,127,63,24,2,88],"type":2,"fee":{"amount":"7725420487422623","recipient":"axelar1aythygn6z5thymj6tmzfwekzh05ewg3l7d6y89"}}',
            },
          },
        ],
        gasFee: {
          amount: "1232",
          denom: "uosmo",
          gas: "420000",
        },
      },
      estimatedGasFee: {
        amount: "1232",
        denom: "OSMO",
        coinGeckoId: "osmosis",
        decimals: 6,
        address: "uosmo",
        gas: "420000",
      },
    });
  });

  it("converts Skip's swap price impact percentage to a negative fraction", async () => {
    server.use(
      http.post("https://api.skip.build/v2/fungible/route", () =>
        HttpResponse.json({
          ...ETH_OsmosisToEthereum_Route,
          swap_price_impact_percent: "4.7392",
        })
      ),
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(ETH_OsmosisToEthereum_Msgs)
      )
    );
    (estimateGasFee as jest.Mock).mockResolvedValue({
      gas: "420000",
      amount: [{ denom: "uosmo", amount: "1232" }],
    });

    const quote = await provider.getQuote({
      fromAmount: "10000000000000000000",
      fromAsset: {
        denom: "ETH",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
      },
      fromChain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      toAsset: {
        denom: "WETH",
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        decimals: 18,
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      fromAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
      toAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
    });

    // A 4.7392% loss, as the fraction the high-impact gate reads.
    expect(quote.expectedOutput.priceImpact).toBe("-0.047392000000000000");
  });

  it("should get a quote - ETH.axl from Ethereum to Osmosis", async () => {
    server.use(
      http.post("https://api.skip.build/v2/fungible/route", () =>
        HttpResponse.json(ETH_EthereumToOsmosis_Route)
      ),
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(ETH_EthereumToOsmosis_Msgs)
      )
    );

    const quote = await provider.getQuote({
      fromAmount: "10000000000000000000",
      toAsset: {
        denom: "ETH",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
      },
      toChain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      fromAsset: {
        denom: "WETH",
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        decimals: 18,
      },
      fromChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      toAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
      fromAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
      slippage: 1,
    });

    expect(quote).toBeDefined();
    expect(quote).toEqual({
      input: {
        amount: "10000000000000000000",
        denom: "WETH",
        coinGeckoId: "weth",
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        decimals: 18,
      },
      expectedOutput: {
        amount: "10000000000000000000",
        denom: "ETH",
        coinGeckoId: "axlweth",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
        priceImpact: "0",
      },
      toChain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      fromChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      transferFee: {
        amount: "73924361079993",
        denom: "ETH",
        chainId: 1,
        coinGeckoId: undefined,
        address: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
        decimals: 18,
        // EVM-source with no explicit fee_behavior in the route's
        // estimated_fees: assumed additive per Skip's documented fee model
        isAdditive: true,
      },
      estimatedTime: 30,
      viaAxelar: true,
      transactionRequest: {
        type: "evm",
        to: "0xD397883c12b71ea39e0d9f6755030205f31A1c96",
        data: "0xd421c10500000000000000000000000000000000000000000000000000000000000000c00000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000016000000000000000000000000000000000000000000000000000000000000001a00000000000000000000000000000000000000000000000008ac7230489e800000000000000000000000000000000000000000000000000000000433bdb484cb900000000000000000000000000000000000000000000000000000000000000076f736d6f73697300000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000002b6f736d6f313037767975657236777a6665376e727273756a7070613070767833356676706c7034743774780000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000006000000007b7d000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000045745544800000000000000000000000000000000000000000000000000000000",
        value: "0x433bdb484cb9",
        approvalTransactionRequest: {
          to: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
          data: "0xabcdef",
        },
      },
      estimatedGasFee: {
        // 21000 gas * 40 gwei maxFeePerGas — the wallet's worst-case
        // (EIP-1559) price, not the legacy 20 gwei gasPrice
        amount: "840000000000000",
        denom: "ETH",
        decimals: 18,
        address: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
      },
    });
  });

  // the Axelar BRIDGE fee entry Skip returns for the
  // ETH_EthereumToOsmosis_Route mock (fee_behavior varies per test)
  const axelarBridgeFee = {
    fee_type: "BRIDGE",
    bridge_id: "AXELAR",
    // matches the axelar_transfer op's fee_amount in the route mock
    amount: "73924361079993",
    usd_amount: "0.26",
    origin_asset: {
      denom: "ethereum-native",
      chain_id: "1",
      origin_denom: "ethereum-native",
      origin_chain_id: "1",
      trace: "",
      is_cw20: false,
      is_evm: true,
      is_svm: false,
      symbol: "ETH",
      name: "Ethereum",
      decimals: 18,
      coingecko_id: "ethereum",
    },
    chain_id: "1",
    tx_index: 0,
  };

  const ethereumToOsmosisQuoteParams: GetBridgeQuoteParams = {
    fromAmount: "10000000000000000000",
    toAsset: {
      denom: "ETH",
      address:
        "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
      decimals: 18,
    },
    toChain: {
      chainId: "osmosis-1",
      chainName: "osmosis",
      chainType: "cosmos",
    },
    fromAsset: {
      denom: "WETH",
      address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
      decimals: 18,
    },
    fromChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
    toAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
    fromAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
    slippage: 1,
  };

  const useEthereumToOsmosisRouteWithFeeBehavior = (fee_behavior: string) =>
    server.use(
      http.post("https://api.skip.build/v2/fungible/route", () =>
        HttpResponse.json({
          ...ETH_EthereumToOsmosis_Route,
          estimated_fees: [{ ...axelarBridgeFee, fee_behavior }],
        })
      ),
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(ETH_EthereumToOsmosis_Msgs)
      )
    );

  it("flags the transfer fee as additive when Skip reports FEE_BEHAVIOR_ADDITIONAL", async () => {
    useEthereumToOsmosisRouteWithFeeBehavior("FEE_BEHAVIOR_ADDITIONAL");

    const quote = await provider.getQuote(ethereumToOsmosisQuoteParams);

    expect(quote.transferFee.isAdditive).toBe(true);
  });

  it("trusts an explicit FEE_BEHAVIOR_DEDUCTED over the EVM additive default", async () => {
    useEthereumToOsmosisRouteWithFeeBehavior("FEE_BEHAVIOR_DEDUCTED");

    const quote = await provider.getQuote(ethereumToOsmosisQuoteParams);

    expect(quote.transferFee.isAdditive).toBe(false);
  });

  it("falls back to additive on EVM sources when fee_behavior is FEE_BEHAVIOR_UNSPECIFIED", async () => {
    useEthereumToOsmosisRouteWithFeeBehavior("FEE_BEHAVIOR_UNSPECIFIED");

    const quote = await provider.getQuote(ethereumToOsmosisQuoteParams);

    expect(quote.transferFee.isAdditive).toBe(true);
  });

  it("ignores non-bridge fee_behavior entries when flagging the transfer fee", async () => {
    server.use(
      http.post("https://api.skip.build/v2/fungible/route", () =>
        HttpResponse.json({
          ...ETH_OsmosisToEthereum_Route,
          estimated_fees: [
            {
              // an additive relay fee must not mark the (deducted)
              // Cosmos-source bridge fee as additive
              fee_type: "SMART_RELAY",
              bridge_id: "IBC",
              amount: "100",
              usd_amount: "0.01",
              origin_asset: {
                denom: "uosmo",
                chain_id: "osmosis-1",
                origin_denom: "uosmo",
                origin_chain_id: "osmosis-1",
                trace: "",
                is_cw20: false,
                is_evm: false,
                is_svm: false,
                symbol: "OSMO",
                name: "Osmosis",
                decimals: 6,
                coingecko_id: "osmosis",
              },
              chain_id: "osmosis-1",
              tx_index: 0,
              fee_behavior: "FEE_BEHAVIOR_ADDITIONAL",
            },
          ],
        })
      ),
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(ETH_OsmosisToEthereum_Msgs)
      )
    );

    (estimateGasFee as jest.Mock).mockResolvedValue({
      gas: "420000",
      amount: [{ denom: "uosmo", amount: "1232" }],
    });

    const quote = await provider.getQuote({
      fromAmount: "10000000000000000000",
      fromAsset: {
        denom: "ETH",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
      },
      fromChain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      toAsset: {
        denom: "WETH",
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        decimals: 18,
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      fromAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
      toAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
      slippage: 1,
    });

    expect(quote.transferFee.isAdditive).toBe(false);
  });

  describe("Axelar fee asset without decimals", () => {
    const [axelarOperation] = ETH_OsmosisToEthereum_Route.operations.filter(
      (operation) => "axelar_transfer" in operation
    ) as { axelar_transfer: { fee_asset: Record<string, unknown> } }[];
    const { decimals: _, ...feeAsset } =
      axelarOperation.axelar_transfer.fee_asset;

    const quoteParams: Parameters<SkipBridgeProvider["getQuote"]>[0] = {
      fromAmount: "10000000000000000000",
      fromAsset: {
        denom: "ETH",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
      },
      fromChain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      toAsset: {
        denom: "WETH",
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        decimals: 18,
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      fromAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
      toAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
      slippage: 1,
    };

    beforeEach(() => {
      server.use(
        http.post("https://api.skip.build/v2/fungible/route", () =>
          HttpResponse.json({
            ...ETH_OsmosisToEthereum_Route,
            operations: ETH_OsmosisToEthereum_Route.operations.map(
              (operation) =>
                "axelar_transfer" in operation
                  ? {
                      ...operation,
                      axelar_transfer: {
                        ...operation.axelar_transfer,
                        fee_asset: feeAsset,
                      },
                    }
                  : operation
            ),
          })
        ),
        http.post("https://api.skip.build/v2/fungible/msgs", () =>
          HttpResponse.json(ETH_OsmosisToEthereum_Msgs)
        )
      );

      (estimateGasFee as jest.Mock).mockResolvedValue({
        gas: "420000",
        amount: [{ denom: "uosmo", amount: "1232" }],
      });
    });

    it("fills the decimals from Skip's asset registry", async () => {
      const quote = await provider.getQuote(quoteParams);

      expect(quote.transferFee).toMatchObject({
        amount: "7725420487422623",
        decimals: 18,
      });
      expect(quote.transferFee.isUnknown).toBeUndefined();
    });

    it("fails the quote when the registry can't supply them", async () => {
      const unlisted = "0x000000000000000000000000000000000000dEaD";
      server.use(
        http.post("https://api.skip.build/v2/fungible/route", () =>
          HttpResponse.json({
            ...ETH_OsmosisToEthereum_Route,
            operations: ETH_OsmosisToEthereum_Route.operations.map(
              (operation) =>
                "axelar_transfer" in operation
                  ? {
                      ...operation,
                      axelar_transfer: {
                        ...operation.axelar_transfer,
                        fee_asset: { ...feeAsset, denom: unlisted },
                      },
                    }
                  : operation
            ),
          })
        )
      );

      // never quoted with a guessed exponent or an unreservable zero fee
      await expect(provider.getQuote(quoteParams)).rejects.toThrow(
        "Cannot resolve decimals for Axelar fee asset"
      );
    });
  });

  it("should handle unsupported asset error", async () => {
    // the global fixture serves a POPULATED chain-1 registry that simply
    // lacks the requested asset: that is what "unsupported" means. (An
    // empty chain asset list is the degraded-registry shape and is
    // rejected by the cache guard instead.)
    const params: GetBridgeQuoteParams = {
      fromAmount: "1000",
      fromAsset: {
        denom: "asset1",
        address: "0x123",
        decimals: 18,
      },
      fromChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      toAsset: {
        denom: "asset2",
        address: "0x456",
        decimals: 18,
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      fromAddress: "0xabc",
      toAddress: "0xdef",
      slippage: 1,
    };

    await expect(provider.getQuote(params)).rejects.toThrow(
      "Unsupported asset asset1 on Ethereum"
    );
  });

  it("should create a transaction", async () => {
    const messages: SkipMsg[] = [
      {
        evm_tx: {
          to: "0x123",
          data: "abcdef",
          value: "1000",
          chain_id: "1",
          required_erc20_approvals: [],
        },
      },
    ];

    const txRequest = (await provider.createTransaction(
      "1",
      "0xabc",
      messages
    )) as EvmBridgeTransactionRequest;

    expect(txRequest).toBeDefined();
    expect(txRequest.type).toBe("evm");
    expect(txRequest.to).toBe("0x123");
    expect(txRequest.data).toBe("0xabcdef");
    expect(txRequest.value).toBe("0x3e8"); // 1000 in hex
  });

  it("should estimate gas cost - EVM transactions", async () => {
    const params: GetBridgeQuoteParams = {
      fromAmount: "1000",
      fromAsset: {
        denom: "asset1",
        address: "0x123",
        decimals: 18,
      },
      fromChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      toAsset: {
        denom: "asset2",
        address: "0x456",
        decimals: 18,
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      fromAddress: "0xabc",
      toAddress: "0xdef",
      slippage: 1,
    };

    const txData: BridgeTransactionRequest = {
      type: "evm",
      to: "0x123",
      data: "0xabcdef",
      value: "0x3e8",
    };

    const gasCost = await provider.estimateGasFee(params, txData);

    expect(gasCost).toBeDefined();
    expect(gasCost?.amount).toBeDefined();
    expect(gasCost?.denom).toBe("ETH");

    // The sender's balance is overridden so estimation succeeds even when
    // the wallet can't currently fund value + fee (max-amount inputs).
    const client = (createPublicClient as jest.Mock).mock.results.at(-1)?.value;
    expect(client.estimateGas).toHaveBeenCalledWith(
      expect.objectContaining({
        stateOverride: [
          {
            address: "0xabc",
            balance: BigInt("0x3e8") + BigInt("1000000000000000000"),
          },
        ],
      })
    );
  });

  it("should estimate gas cost - Cosmos transactions", async () => {
    const params: GetBridgeQuoteParams = {
      fromAmount: "1000",
      fromAsset: {
        denom: "asset1",
        address: "ibc/123",
        decimals: 6,
      },
      fromChain: {
        chainId: "osmosis-1",
        chainName: "Osmosis",
        chainType: "cosmos",
      },
      toAsset: {
        denom: "asset2",
        address: "0x456",
        decimals: 6,
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      fromAddress: "osmo1ABC123",
      toAddress: "0xdef",
      slippage: 1,
    };

    const txData: BridgeTransactionRequest = {
      type: "cosmos",
      msgs: [
        {
          typeUrl: "/ibc.applications.transfer.v1.MsgTransfer",
          value: {
            // mock data
            source_channel: "channel-123",
            source_port: "port-123",
            sender: "osmo1ABC123",
            receiver: "0xdef",
            denom: "asset1",
            amount: "1000",
          },
        },
      ],
    };

    (estimateGasFee as jest.Mock).mockResolvedValue({
      gas: "1000",
      amount: [
        {
          denom: "uosmo",
          amount: "1000",
        },
      ],
    });

    const gasCost = await provider.estimateGasFee(params, txData);

    expect(gasCost).toBeDefined();
    expect(gasCost?.amount).toBe("1000");
    expect(gasCost?.denom).toBe("OSMO");
    expect(gasCost?.address).toBe("uosmo");
  });

  it("should fetch and return the correct skip asset", async () => {
    const skipAsset = await provider.getAsset(
      {
        chainId: 1,
        chainName: "Ethereum",
        chainType: "evm",
      },
      {
        denom: "USDC",
        address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
        decimals: 6,
      }
    );

    expect(skipAsset).toBeDefined();
    expect(skipAsset?.denom).toBe("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48");
  });

  it("should fetch and cache skip assets", async () => {
    const chainID = "1";
    const assets = await provider.getAssets(chainID);

    expect(assets).toBeDefined();
    expect(assets[chainID].assets.length).toBeGreaterThan(0);
  });

  it("should fetch and cache chains", async () => {
    const chains = await provider.getChains();

    expect(chains).toBeDefined();
    expect(chains.length).toBeGreaterThan(0);
  });

  it("should generate correct address list for EVM chains", async () => {
    const chainIDs = ["1"];
    const fromAddress = "0xabc";
    const toAddress = "0xdef";
    const fromChain: BridgeChain = {
      chainId: 1,
      chainName: "Ethereum",
      chainType: "evm",
    };
    const toChain: BridgeChain = {
      chainId: 1,
      chainName: "Ethereum",
      chainType: "evm",
    };

    const addressList = await provider.getAddressList(
      chainIDs,
      fromAddress,
      toAddress,
      fromChain,
      toChain
    );

    expect(addressList).toEqual([fromAddress, toAddress]);
  });

  it("should generate multi hop IBC addresses", async () => {
    const chainIDs = ["dydx-mainnet-1", "noble-1", "osmosis-1"];
    const fromAddress = "dydx1ckgqk0nfqaqs32rv4akjqkcl9754ylwrhj2r0j";
    const toAddress = "osmo1ckgqk0nfqaqs32rv4akjqkcl9754ylwrkshheh";
    const fromChain: BridgeChain = {
      chainId: "dydx-mainnet-1",
      chainName: "dydx",
      chainType: "cosmos",
    };
    const toChain: BridgeChain = {
      chainId: "osmosis-1",
      chainName: "osmosis",
      chainType: "cosmos",
    };

    const addressList = await provider.getAddressList(
      chainIDs,
      fromAddress,
      toAddress,
      fromChain,
      toChain
    );

    expect(addressList).toEqual([
      fromAddress,
      "noble1ckgqk0nfqaqs32rv4akjqkcl9754ylwrkg30ht",
      toAddress,
    ]);
  });

  it("should generate approval transaction request if needed", async () => {
    const chainID = "1";
    const tokenAddress = "0x123";
    const owner = "0xabc";
    const spender = "0xdef";
    const amount = "1000";

    const approvalTxRequest = await provider.getApprovalTransactionRequest(
      chainID,
      tokenAddress,
      owner,
      spender,
      amount
    );

    expect(approvalTxRequest).toBeDefined();
    expect(approvalTxRequest?.to).toBe(tokenAddress);
    expect(approvalTxRequest?.data).toBeDefined();
  });

  it("should not generate approval transaction request if allowance is sufficient", async () => {
    const chainID = "1";
    const tokenAddress = "0x123";
    const owner = "0xabc";
    const spender = "0xdef";
    const amount = "1";

    const approvalTxRequest = await provider.getApprovalTransactionRequest(
      chainID,
      tokenAddress,
      owner,
      spender,
      amount
    );

    expect(approvalTxRequest).toBeUndefined();
  });

  describe("getSupportedAssets", () => {
    it("gets shared origin assets", async () => {
      const sourceVariants = await provider.getSupportedAssets({
        allowSolana: true,
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos",
        },
        asset: {
          denom: "USDC",
          address:
            "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4",
          decimals: 6,
        },
        direction: "deposit",
      });

      expect(sourceVariants).toEqual([
        {
          transferTypes: ["quote"],
          chainId: "solana",
          chainType: "solana",
          address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          denom: "USDC",
          decimals: 6,
          coinGeckoId: "usd-coin",
        },
        {
          address: "uusdc",
          chainId: "noble-1",
          chainType: "cosmos",
          coinGeckoId: "usd-coin",
          decimals: 6,
          denom: "USDC",
          transferTypes: ["quote"],
        },
        {
          address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          chainId: 1,
          chainType: "evm",
          coinGeckoId: "usd-coin",
          decimals: 6,
          denom: "USDC",
          transferTypes: ["quote"],
        },
        {
          address:
            "ibc/FE98AAD68F02F03565E9FA39A5E627946699B2B07115889ED812D8BA639576A9",
          chainId: "agoric-3",
          chainType: "cosmos",
          coinGeckoId: "usd-coin",
          denom: "USDC",
          decimals: 6,
          transferTypes: ["quote"],
        },
        {
          address:
            "ibc/43897B9739BD63E3A08A88191999C632E052724AB96BD4C74AE31375C991F48D",
          chainId: "archway-1",
          chainType: "cosmos",
          coinGeckoId: "usd-coin",
          denom: "USDC",
          decimals: 6,
          transferTypes: ["quote"],
        },
      ]);
    });

    it("does not mutate the shared asset list when computing variants", async () => {
      const request = {
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos" as const,
        },
        asset: {
          denom: "USDC",
          address:
            "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4",
          decimals: 6,
        },
        direction: "deposit" as const,
      };

      const assetListAsset = ctx.assetLists
        .flatMap(({ assets }) => assets)
        .find((a) => a.coinMinimalDenom === request.asset.address)!;
      const counterpartyCountBefore = assetListAsset.counterparty.length;

      const first = await provider.getSupportedAssets(request);
      // Aliasing the shared counterparty array previously doubled it on
      // every call until the variant spread threw, permanently emptying
      // results for the process.
      for (let i = 0; i < 5; i++) {
        await provider.getSupportedAssets(request);
      }
      const last = await provider.getSupportedAssets(request);

      expect(assetListAsset.counterparty.length).toBe(counterpartyCountBefore);
      expect(last).toEqual(first);
    });

    it("takes an alloy's family candidates from its transmuter members only", async () => {
      const allAssets = MockAssetLists.flatMap(({ assets }) => assets);
      const alloy = allAssets.find(
        (a) =>
          a.coinMinimalDenom ===
          "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4"
      )!;
      // USDC.axl: same variant family, counterparties on Axelar and Ethereum.
      const nonMember = allAssets.find(
        (a) =>
          a.coinMinimalDenom ===
          "ibc/D189335C6E4A68B513C10AB227BF1C1D38C746766278BA3EEB4FB14124F1D858"
      )!;
      const assetLists = [
        {
          ...MockAssetLists[0],
          assets: [
            { ...alloy, isAlloyed: true, counterparty: [] },
            { ...nonMember, variantGroupKey: alloy.variantGroupKey },
          ],
        },
      ];
      const request = {
        chain: { chainId: "osmosis-1", chainType: "cosmos" as const },
        asset: { denom: "USDC", address: alloy.coinMinimalDenom, decimals: 6 },
        direction: "withdraw" as const,
      };
      const chainIds = async (extra: Partial<BridgeProviderContext>) =>
        (
          await new SkipBridgeProvider({
            ...ctx,
            assetLists,
            ...extra,
          }).getSupportedAssets(request)
        ).map(({ chainId }) => chainId);

      // Membership unknown: the whole variant family, as before.
      expect(await chainIds({})).toContain(1);
      // USDC.axl is not a member, so its counterparties are not offered.
      const memberOnly = await chainIds({
        getAlloyMemberDenoms: jest.fn().mockResolvedValue(["uosmo"]),
      });
      expect(memberOnly).not.toContain(1);
      expect(memberOnly).not.toContain("axelar-dojo-1");
    });

    it("returns Solana as an in-app quote chain for withdrawals of SPL-counterparty assets", async () => {
      const sourceVariants = await provider.getSupportedAssets({
        allowSolana: true,
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos",
        },
        asset: {
          denom: "solana.USDT.pica",
          address:
            "ibc/0233A3F2541FD43DBCA569B27AF886E97F5C03FC0305E4A8A3FAC6AC26249C7A",
          decimals: 6,
        },
        direction: "withdraw",
      });

      expect(sourceVariants).toContainEqual({
        transferTypes: ["quote"],
        chainId: "solana",
        chainType: "solana",
        address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
        denom: "USDT",
        decimals: 6,
        coinGeckoId: "tether",
      });
    });

    it("offers no Solana counterparty when Solana routes are disabled", async () => {
      const sourceVariants = await provider.getSupportedAssets({
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos",
        },
        asset: {
          denom: "solana.USDT.pica",
          address:
            "ibc/0233A3F2541FD43DBCA569B27AF886E97F5C03FC0305E4A8A3FAC6AC26249C7A",
          decimals: 6,
        },
        direction: "withdraw",
        allowMultiTx: true,
      });

      expect(
        sourceVariants.some((variant) => variant.chainType === "solana")
      ).toBe(false);
    });

    it("refuses a Solana quote when Solana routes are disabled", async () => {
      await expect(
        provider.getQuote({
          fromAmount: "1000000",
          fromAsset: {
            denom: "USDC",
            address:
              "factory/osmo147h5x9pcj7lm0cttlaefx6sqq5vdfnmwfcqxkmjd7exqm9gc7grqhr75m0/alloyed/allUSDC",
            decimals: 6,
          },
          fromChain: {
            chainId: "osmosis-1",
            chainName: "osmosis",
            chainType: "cosmos",
          },
          toAsset: {
            denom: "USDC",
            address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            decimals: 6,
          },
          toChain: {
            chainId: "solana",
            chainName: "Solana",
            chainType: "solana",
          },
          fromAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
          toAddress: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
        })
      ).rejects.toThrow("Solana routes are disabled");
    });

    it("does not offer Solana deposits into a non-Noble variant without multi-tx", async () => {
      // A variant CCTP cannot auto-forward to (anything but Noble-native
      // USDC) is reachable from Solana only by a multi-tx route. With
      // multi-tx off, offering it would present a source that never quotes.
      const sourceVariants = await provider.getSupportedAssets({
        allowSolana: true,
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos",
        },
        asset: {
          denom: "solana.USDT.pica",
          address:
            "ibc/0233A3F2541FD43DBCA569B27AF886E97F5C03FC0305E4A8A3FAC6AC26249C7A",
          decimals: 6,
        },
        direction: "deposit",
      });

      expect(
        sourceVariants.some((variant) => variant.chainId === "solana")
      ).toBe(false);
    });

    it("offers Solana deposits into a non-Noble variant when multi-tx is allowed", async () => {
      const sourceVariants = await provider.getSupportedAssets({
        allowSolana: true,
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos",
        },
        asset: {
          denom: "solana.USDT.pica",
          address:
            "ibc/0233A3F2541FD43DBCA569B27AF886E97F5C03FC0305E4A8A3FAC6AC26249C7A",
          decimals: 6,
        },
        direction: "deposit",
        allowMultiTx: true,
      });

      expect(sourceVariants).toContainEqual(
        expect.objectContaining({
          transferTypes: ["quote"],
          chainId: "solana",
          chainType: "solana",
          address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
        })
      );
    });

    it("uses the destination address verbatim for a Solana endpoint", async () => {
      const addressList = await provider.getAddressList(
        ["osmosis-1", "noble-1", "solana"],
        "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
        "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
        { chainId: "osmosis-1", chainName: "osmosis", chainType: "cosmos" },
        { chainId: "solana", chainName: "Solana", chainType: "solana" }
      );

      expect(addressList).toEqual([
        "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
        // derived for the intermediate hop from the cosmos-side address
        "noble107vyuer6wzfe7nrrsujppa0pvx35fvplpddx96",
        // the pasted Solana destination, used verbatim
        "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
      ]);
    });

    it("should not return shared origin assets where the origin chain Packet Forward Middleware (PFM) is disabled", async () => {
      server.use(
        http.get("https://api.skip.build/v2/info/chains", () => {
          const modifiedSkipChains = SkipChains.chains.map((chain) => {
            if (chain.chain_id === "noble-1") {
              return { ...chain, pfm_enabled: false };
            }
            return chain;
          });
          return HttpResponse.json({
            ...SkipChains,
            chains: modifiedSkipChains,
          });
        })
      );

      const sourceVariants = await provider.getSupportedAssets({
        allowSolana: true,
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos",
        },
        asset: {
          denom: "USDC",
          address:
            "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4",
          decimals: 6,
        },
        direction: "deposit",
      });

      expect(sourceVariants).toEqual([
        {
          transferTypes: ["quote"],
          chainId: "solana",
          chainType: "solana",
          address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          denom: "USDC",
          decimals: 6,
          coinGeckoId: "usd-coin",
        },
        {
          address: "uusdc",
          chainId: "noble-1",
          chainType: "cosmos",
          coinGeckoId: "usd-coin",
          decimals: 6,
          denom: "USDC",
          transferTypes: ["quote"],
        },
        {
          address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
          chainId: 1,
          chainType: "evm",
          coinGeckoId: "usd-coin",
          decimals: 6,
          denom: "USDC",
          transferTypes: ["quote"],
        },
      ]);
    });

    it("includes skip supported cosmos counterparty assets from asset list", async () => {
      const sourceVariants = await provider.getSupportedAssets({
        allowSolana: true,
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos",
        },
        asset: {
          denom: "USDC",
          address:
            "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4",
          decimals: 6,
        },
        direction: "deposit",
      });

      // makes sure that the first variants are sourced from counterparty array
      expect(sourceVariants[1]).toEqual({
        address: "uusdc",
        chainId: "noble-1",
        chainType: "cosmos",
        coinGeckoId: "usd-coin",
        decimals: 6,
        denom: "USDC",
        transferTypes: ["quote"],
      });
    });

    it("includes skip supported evm counterparty assets from asset list", async () => {
      const sourceVariants = await provider.getSupportedAssets({
        allowSolana: true,
        chain: {
          chainId: "osmosis-1",
          chainType: "cosmos",
        },
        asset: {
          denom: "USDC",
          address:
            "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4",
          decimals: 6,
        },
        direction: "deposit",
      });

      // makes sure that the first variants are sourced from counterparty array
      expect(sourceVariants[2]).toEqual({
        address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        chainId: 1,
        chainType: "evm",
        coinGeckoId: "usd-coin",
        decimals: 6,
        denom: "USDC",
        transferTypes: ["quote"],
      });
    });
  });

  describe("slippage tolerance", () => {
    const osmosisToEthereumQuoteParams: GetBridgeQuoteParams = {
      fromAmount: "10000000000000000000",
      fromAsset: {
        denom: "ETH",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
      },
      fromChain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      toAsset: {
        denom: "WETH",
        address: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
        decimals: 18,
      },
      toChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
      fromAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
      toAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
    };

    /**
     * The tolerance only exists in the outgoing request — Skip echoes none of
     * it back, and the returned quote reports `route.amount_out` either way, so
     * a test that inspects the quote cannot see this bug at all.
     */
    const captureMsgsRequest = () => {
      const captured: { body?: SkipMsgsRequest } = {};

      server.use(
        http.post("https://api.skip.build/v2/fungible/route", () =>
          HttpResponse.json(ETH_OsmosisToEthereum_Route)
        ),
        http.post(
          "https://api.skip.build/v2/fungible/msgs",
          async ({ request }) => {
            captured.body = (await request.json()) as SkipMsgsRequest;
            return HttpResponse.json(ETH_OsmosisToEthereum_Msgs);
          }
        )
      );

      (estimateGasFee as jest.Mock).mockResolvedValue({
        gas: "420000",
        amount: [{ denom: "uosmo", amount: "1232" }],
      });

      return captured;
    };

    it("sends the default tolerance when no caller supplies one", async () => {
      const captured = captureMsgsRequest();

      await provider.getQuote(osmosisToEthereumQuoteParams);

      expect(captured.body?.slippage_tolerance_percent).toBe("0.5");
    });

    it("prefers an explicit caller tolerance over the default", async () => {
      const captured = captureMsgsRequest();

      await provider.getQuote({
        ...osmosisToEthereumQuoteParams,
        slippage: 1.5,
      });

      expect(captured.body?.slippage_tolerance_percent).toBe("1.5");
    });

    /**
     * The raise has its own unit tests, but nothing asserted it was still
     * wired into `getQuote`: every other fixture routes without a destination
     * swap, so the call could be deleted and leave the suite green.
     */
    it("raises the signed floor to cover a destination swap", async () => {
      server.use(
        http.post("https://api.skip.build/v2/fungible/route", () =>
          HttpResponse.json(ETH_OsmosisToEthereum_DestinationSwap_Route)
        ),
        http.post("https://api.skip.build/v2/fungible/msgs", () =>
          HttpResponse.json(ETH_OsmosisToEthereum_DestinationSwap_Msgs)
        )
      );

      (estimateGasFee as jest.Mock).mockResolvedValue({
        gas: "420000",
        amount: [{ denom: "uosmo", amount: "1232" }],
      });

      const quote = await provider.getQuote(osmosisToEthereumQuoteParams);

      const { msgs } =
        quote.transactionRequest as CosmosBridgeTransactionRequest;
      const executed = JSON.parse(Buffer.from(msgs[0].value.msg).toString());

      // evm_swap.amount_in + axelar_transfer.fee_amount, up from the 0.5%
      // floor Skip signed at 9942313206615014490.
      expect(executed.swap_and_action.min_asset.native.amount).toBe(
        "9992274579512577377"
      );
    });
  });
});

/**
 * Figures are the live Osmosis allUSDT -> Optimism USDT route measured on
 * 2026-09-14 at a 0.5% tolerance. Skip's own zero-tolerance response for the
 * same route returns a `min_asset` of exactly 59982717, which is what these
 * assertions restore.
 */
describe("raiseMinAssetToDestinationInput", () => {
  const DESTINATION_INPUT = "58897323";
  const AXELAR_FEE = "1085394";
  const REQUIRED = "59982717";

  const BRIDGED_ASSET = "0xaxlUSDC";

  const swapToBridgedAsset = {
    swap: {
      swap_in: {
        swap_venue: {},
        swap_operations: [{ denom_in: "uosmo", denom_out: "ibc/USDC" }],
      },
    },
  };

  const operations = [
    swapToBridgedAsset,
    {
      axelar_transfer: {
        fee_amount: AXELAR_FEE,
        fee_asset: { denom: BRIDGED_ASSET },
      },
    },
    { evm_swap: { amount_in: DESTINATION_INPUT, denom_in: BRIDGED_ASSET } },
  ] as unknown as Parameters<typeof raiseMinAssetToDestinationInput>[1];

  /**
   * The packet-forward shape: Skip returns a `MsgTransfer` and the floor rides
   * in the memo, which is carried as a string.
   */
  const makeForwardedMsgs = (minAssetAmount: string): SkipMsg[] => [
    {
      multi_chain_msg: {
        chain_id: "osmosis-1",
        path: ["osmosis-1", "42161"],
        msg_type_url: "/ibc.applications.transfer.v1.MsgTransfer",
        msg: JSON.stringify({
          source_port: "transfer",
          source_channel: "channel-0",
          token: { denom: "ibc/ATOM", amount: "5000000" },
          sender: "osmo1sender",
          receiver: "cosmos1receiver",
          memo: JSON.stringify({
            forward: {
              channel: "channel-569",
              next: {
                wasm: {
                  contract: "neutron1entrypoint",
                  msg: {
                    swap_and_action: {
                      min_asset: {
                        native: { denom: "ibc/USDC", amount: minAssetAmount },
                      },
                    },
                  },
                },
              },
            },
          }),
        }),
      },
    },
  ];

  const makeMsgs = (minAssetAmount: string): SkipMsg[] => [
    {
      multi_chain_msg: {
        chain_id: "osmosis-1",
        path: ["osmosis-1", "10"],
        msg_type_url: "/cosmwasm.wasm.v1.MsgExecuteContract",
        msg: JSON.stringify({
          sender: "osmo1sender",
          contract: "osmo1entrypoint",
          msg: {
            swap_and_action: {
              min_asset: {
                native: { denom: "ibc/USDC", amount: minAssetAmount },
              },
            },
          },
          funds: [],
        }),
      },
    },
  ];

  const readMinAsset = (msgs: SkipMsg[]) =>
    JSON.parse(
      (msgs[0] as { multi_chain_msg: { msg: string } }).multi_chain_msg.msg
    ).msg.swap_and_action.min_asset.native.amount;

  it("raises a tolerance-reduced min_asset to what the destination swap spends", () => {
    const raised = raiseMinAssetToDestinationInput(
      makeMsgs("59892649"),
      operations
    );

    expect(readMinAsset(raised)).toBe(REQUIRED);
  });

  it("leaves a min_asset that already covers the destination untouched", () => {
    const msgs = makeMsgs(REQUIRED);

    expect(raiseMinAssetToDestinationInput(msgs, operations)[0]).toBe(msgs[0]);
  });

  it("does not touch routes without a destination EVM swap", () => {
    const msgs = makeMsgs("59892649");
    const cosmosOnly = [
      { axelar_transfer: { fee_amount: AXELAR_FEE } },
    ] as unknown as typeof operations;

    expect(raiseMinAssetToDestinationInput(msgs, cosmosOnly)).toBe(msgs);
  });

  it("raises a floor carried inside a packet-forward memo", () => {
    const raised = raiseMinAssetToDestinationInput(
      makeForwardedMsgs("59892649"),
      operations
    );

    const parsed = JSON.parse(
      (raised[0] as { multi_chain_msg: { msg: string } }).multi_chain_msg.msg
    );

    // The memo has to go back as a string, or the edit is dropped on the wire.
    expect(typeof parsed.memo).toBe("string");
    expect(
      JSON.parse(parsed.memo).forward.next.wasm.msg.swap_and_action.min_asset
        .native.amount
    ).toBe(REQUIRED);
  });

  it("leaves the floor alone when the fee is a different asset to the swap input", () => {
    const msgs = makeMsgs("59892649");
    const mismatched = [
      {
        axelar_transfer: {
          fee_amount: AXELAR_FEE,
          fee_asset: { denom: "ethereum-native" },
        },
      },
      { evm_swap: { amount_in: DESTINATION_INPUT, denom_in: "0xWETH" } },
    ] as unknown as typeof operations;

    expect(raiseMinAssetToDestinationInput(msgs, mismatched)).toBe(msgs);
  });

  it("compares the swap input and the Axelar fee asset case-insensitively", () => {
    const mixedCase = [
      swapToBridgedAsset,
      {
        axelar_transfer: {
          fee_amount: AXELAR_FEE,
          fee_asset: { denom: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
        },
      },
      {
        evm_swap: {
          amount_in: DESTINATION_INPUT,
          denom_in: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
        },
      },
    ] as unknown as typeof operations;

    expect(
      readMinAsset(
        raiseMinAssetToDestinationInput(makeMsgs("59892649"), mixedCase)
      )
    ).toBe(REQUIRED);
  });

  it("leaves a floor alone that is not on the asset handed to Axelar", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    // Two Cosmos swaps: the floor Skip signs on Osmosis is on the intermediate
    // asset, while the Axelar fee and destination input are in another one.
    const twoSwaps = [
      swapToBridgedAsset,
      {
        swap: {
          swap_in: {
            swap_venue: {},
            swap_operations: [
              { denom_in: "ibc/USDC", denom_out: "ibc/NEUTRON_USDT" },
            ],
          },
        },
      },
      ...operations.slice(1),
    ] as unknown as typeof operations;
    const msgs = makeMsgs("59892649");

    expect(raiseMinAssetToDestinationInput(msgs, twoSwaps)).toBe(msgs);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("not on the asset handed to Axelar"),
      "ibc/USDC",
      "ibc/NEUTRON_USDT"
    );

    warn.mockRestore();
  });

  it("warns when a swapping route carries no floor to raise", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const floorless = [
      {
        multi_chain_msg: {
          chain_id: "osmosis-1",
          path: ["osmosis-1", "10"],
          msg_type_url: "/ibc.applications.transfer.v1.MsgTransfer",
          msg: JSON.stringify({ token: {}, memo: "not json" }),
        },
      },
    ] as SkipMsg[];

    raiseMinAssetToDestinationInput(floorless, operations);

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("no min_asset found")
    );

    warn.mockRestore();
  });
});

describe("SkipBridgeProvider alloy deposits through a member", () => {
  const allUsdc =
    "factory/osmo147h5x9pcj7lm0cttlaefx6sqq5vdfnmwfcqxkmjd7exqm9gc7grqhr75m0/alloyed/allUSDC";
  const usdcInj =
    "ibc/794C7D7F3B857713878A3A1927251FA6AC1EEE520424C1F6FAFE9BA26D476138";
  const ethereumUsdc = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
  const entryPoint =
    "osmo10a3k4hvk37cc4hnxctw4p95fhscd2z6h2rmx0aukc6rm8u9qqx9smfsh7u";
  const fromAddress = "0x7863Ec05b123885c7609B05c35Df777F3F180258";
  const toAddress = "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx";

  /** Skip's live CCTP v2 route into USDC.inj: mint on Injective, then IBC. */
  const bridgeRoute = {
    source_asset_denom: ethereumUsdc,
    source_asset_chain_id: "1",
    dest_asset_denom: usdcInj,
    dest_asset_chain_id: "osmosis-1",
    amount_in: "100000000",
    amount_out: "99999229",
    operations: [
      {
        cctp_transfer_v2: {
          from_chain_id: "1",
          to_chain_id: "1776",
          burn_token: ethereumUsdc,
          denom_in: ethereumUsdc,
          denom_out: "0xa00C59fF5a080D2b954d0c75e46E22a0c371235a",
          bridge_id: "CCTP_V2",
          smart_relay: true,
        },
        tx_index: 0,
        amount_in: "100000000",
        amount_out: "99999229",
      },
      {
        transfer: {
          port: "transfer",
          channel: "channel-8",
          from_chain_id: "injective-1",
          to_chain_id: "osmosis-1",
          chain_id: "injective-1",
          pfm_enabled: true,
          supports_memo: true,
          dest_denom: usdcInj,
        },
        tx_index: 0,
        amount_in: "99999229",
        amount_out: "99999229",
      },
    ],
    chain_ids: ["1", "injective-1", "osmosis-1"],
    required_chain_addresses: ["1", "injective-1", "osmosis-1"],
    does_swap: false,
    txs_required: 1,
    estimated_fees: [
      {
        fee_type: "SMART_RELAY",
        bridge_id: "CCTP_V2",
        amount: "771",
        usd_amount: "0.00077",
        origin_asset: {
          denom: ethereumUsdc,
          chain_id: "1",
          origin_denom: ethereumUsdc,
          origin_chain_id: "1",
          trace: "",
          is_cw20: false,
          is_evm: true,
          is_svm: false,
          symbol: "USDC",
          decimals: 6,
          coingecko_id: "usd-coin",
        },
        chain_id: "1",
        tx_index: 0,
        fee_behavior: "FEE_BEHAVIOR_DEDUCTED",
      },
    ],
    estimated_route_duration_seconds: 1110,
  };

  /** Skip's same-chain swap from USDC.inj into allUSDC (transmuter, 1:1). */
  const swapRoute = {
    source_asset_denom: usdcInj,
    source_asset_chain_id: "osmosis-1",
    dest_asset_denom: allUsdc,
    dest_asset_chain_id: "osmosis-1",
    amount_in: "99999229",
    amount_out: "99999229",
    operations: [
      {
        swap: {
          swap_in: {
            swap_venue: { name: "osmosis-poolmanager", chain_id: "osmosis-1" },
            swap_operations: [
              { pool: "3497", denom_in: usdcInj, denom_out: allUsdc },
            ],
            swap_amount_in: "99999229",
            price_impact_percent: "0.0000",
          },
          estimated_affiliate_fee: `0${allUsdc}`,
        },
        tx_index: 0,
        amount_in: "99999229",
        amount_out: "99999229",
      },
    ],
    chain_ids: ["osmosis-1"],
    required_chain_addresses: ["osmosis-1", "osmosis-1"],
    does_swap: true,
    txs_required: 1,
    swap_price_impact_percent: "0.0000",
    estimated_route_duration_seconds: 6,
  };

  /** The swap Skip builds for that route, as one entry point execution. */
  const swapAndAction = {
    user_swap: {
      swap_exact_asset_in: {
        swap_venue_name: "osmosis-poolmanager",
        operations: [{ pool: "3497", denom_in: usdcInj, denom_out: allUsdc }],
      },
    },
    min_asset: { native: { denom: allUsdc, amount: "99499232" } },
    timeout_timestamp: 1797342191387213797,
    post_swap_action: { transfer: { to_address: toAddress } },
    affiliates: [],
  };

  const axelarRoute = {
    ...bridgeRoute,
    dest_asset_denom: allUsdc,
    amount_out: "100000000",
    operations: [{ axelar_transfer: {} }, { swap: {} }],
    estimated_fees: [],
  };

  let provider: SkipBridgeProvider;
  let bridgeMsgsBody: SkipMsgsRequest | undefined;

  const useSkipHandlers = (directRoute: object | undefined) => {
    server.use(
      http.get("https://api.skip.build/v2/info/chains", () =>
        HttpResponse.json({
          chains: [
            ...SkipChains.chains,
            {
              ...SkipChains.chains.find((c) => c.chain_id === "osmosis-1")!,
              chain_name: "injective",
              chain_id: "injective-1",
              bech32_prefix: "inj",
            },
          ],
        })
      ),
      http.post(
        "https://api.skip.build/v2/fungible/route",
        async ({ request }) => {
          const body = (await request.json()) as SkipMsgsRequest;
          if (body.source_asset_denom === usdcInj)
            return HttpResponse.json(swapRoute);
          if (body.dest_asset_denom === usdcInj)
            return HttpResponse.json(bridgeRoute);
          return directRoute
            ? HttpResponse.json(directRoute)
            : HttpResponse.json(
                { code: 5, message: "no routes found" },
                { status: 404 }
              );
        }
      ),
      http.post(
        "https://api.skip.build/v2/fungible/msgs",
        async ({ request }) => {
          const body = (await request.json()) as SkipMsgsRequest;
          if (body.source_asset_chain_id === "osmosis-1") {
            return HttpResponse.json({
              msgs: [
                {
                  multi_chain_msg: {
                    chain_id: "osmosis-1",
                    path: ["osmosis-1"],
                    msg: JSON.stringify({
                      sender: body.address_list[0],
                      contract: entryPoint,
                      msg: { swap_and_action: swapAndAction },
                      funds: [{ denom: usdcInj, amount: body.amount_in }],
                    }),
                    msg_type_url: "/cosmwasm.wasm.v1.MsgExecuteContract",
                  },
                },
              ],
            });
          }
          bridgeMsgsBody = body;
          return HttpResponse.json({
            msgs: [
              {
                evm_tx: {
                  chain_id: "1",
                  to: "0x400BB58033a7763A834199190B68F66A2661aE73",
                  value: "0",
                  data: "d1cc447d",
                  required_erc20_approvals: [
                    {
                      token_contract: ethereumUsdc,
                      spender: "0x400BB58033a7763A834199190B68F66A2661aE73",
                      amount: "100000000",
                    },
                  ],
                },
              },
            ],
          });
        }
      )
    );
  };

  beforeEach(() => {
    bridgeMsgsBody = undefined;
    provider = new SkipBridgeProvider({
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({ max: 500 }),
      assetLists: MockAssetLists,
      // Injective keys are Ethereum-style (coin type 60).
      chainList: [
        { chain_id: "injective-1", slip44: 60 },
      ] as BridgeProviderContext["chainList"],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
    });
  });

  it.each([
    ["Skip has no route into the alloy", undefined],
    ["Skip's only route into the alloy is over Axelar", axelarRoute],
  ])(
    "bridges into the member and swaps on arrival when %s",
    async (_, directRoute) => {
      useSkipHandlers(directRoute);

      const quote = await provider.getQuote({
        fromAmount: "100000000",
        fromAsset: { denom: "USDC", address: ethereumUsdc, decimals: 6 },
        fromChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
        toAsset: { denom: "USDC", address: allUsdc, decimals: 6 },
        toChain: {
          chainId: "osmosis-1",
          chainName: "osmosis",
          chainType: "cosmos",
        },
        fromAddress,
        toAddress,
        slippage: 0.5,
      });

      // One EVM signature for the bridge leg, with the swap attached.
      expect(bridgeMsgsBody?.dest_asset_denom).toBe(usdcInj);
      // The contract receives the transfer and pays out the alloy.
      expect(bridgeMsgsBody?.address_list).toEqual([
        fromAddress,
        // The sender's own key on Injective, not a converted osmo1 address.
        "inj10p37cpd3ywy9casfkpwrthmh0ul3sqjct2rs9z",
        entryPoint,
      ]);
      expect(
        bridgeMsgsBody?.post_route_handler?.wasm_msg.contract_address
      ).toBe(entryPoint);
      expect(
        JSON.parse(bridgeMsgsBody!.post_route_handler!.wasm_msg.msg)
      ).toEqual({
        swap_and_action_with_recover: {
          ...swapAndAction,
          recovery_addr: toAddress,
        },
      });

      expect(quote.transactionRequest?.type).toBe("evm");
      expect(quote.transactionSteps).toBeUndefined();
      expect(quote.viaAxelar).toBe(false);
      // Output is the alloy the swap pays; fee and time are the bridge leg's.
      expect(quote.expectedOutput.amount).toBe("99999229");
      expect(quote.expectedOutput.address).toBe(allUsdc);
      expect(quote.transferFee.amount).toBe("771");
      expect(quote.estimatedTime).toBe(1110);
    }
  );
});

describe("SkipBridgeProvider.getExternalUrl", () => {
  let provider: SkipBridgeProvider;
  let ctx: BridgeProviderContext;

  beforeEach(() => {
    ctx = {
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({
        max: 500,
      }),
      assetLists: MockAssetLists,
      // not used
      chainList: [],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
    };
    provider = new SkipBridgeProvider(ctx);
  });

  it("should generate the correct URL for given parameters", async () => {
    const expectedUrl =
      "https://go.skip.build/?src_chain=cosmoshub-4&src_asset=uatom&dest_chain=agoric-3&dest_asset=ubld";
    const result = await provider.getExternalUrl({
      fromChain: { chainId: "cosmoshub-4", chainType: "cosmos" },
      toChain: { chainId: "agoric-3", chainType: "cosmos" },
      fromAsset: {
        address: "uatom",
        denom: "uatom",
        decimals: 6,
      },
      toAsset: {
        address: "ubld",
        denom: "ubld",
        decimals: 6,
      },
      toAddress: "cosmos1...",
    });

    expect(result?.urlProviderName).toBe("Skip:Go");
    expect(result?.url.toString()).toBe(expectedUrl);
  });

  it("should encode asset addresses correctly", async () => {
    const expectedUrl =
      "https://go.skip.build/?src_chain=akashnet-2&src_asset=ibc%2F2e5d0ac026ac1afa65a23023ba4f24bb8ddf94f118edc0bad6f625bfc557cded&dest_chain=andromeda-1&dest_asset=ibc%2F976c73350f6f48a69de740784c8a92931c696581a5c720d96ddf4afa860fff97";
    const result = await provider.getExternalUrl({
      fromChain: { chainId: "akashnet-2", chainType: "cosmos" },
      toChain: { chainId: "andromeda-1", chainType: "cosmos" },
      fromAsset: {
        address:
          "ibc/2e5d0ac026ac1afa65a23023ba4f24bb8ddf94f118edc0bad6f625bfc557cded",
        denom: "AKT",
        decimals: 6,
      },
      toAsset: {
        address:
          "ibc/976c73350f6f48a69de740784c8a92931c696581a5c720d96ddf4afa860fff97",
        denom: "ANDR",
        decimals: 6,
      },
      toAddress: "cosmos1...",
    });

    expect(result?.urlProviderName).toBe("Skip:Go");
    expect(result?.url.toString()).toBe(expectedUrl);
  });

  it("should handle numeric chain IDs correctly", async () => {
    const expectedUrl =
      "https://go.skip.build/?src_chain=42161&src_asset=0xff970a61a04b1ca14834a43f5de4533ebddb5cc8&dest_chain=andromeda-1&dest_asset=ibc%2F976c73350f6f48a69de740784c8a92931c696581a5c720d96ddf4afa860fff97";
    const result = await provider.getExternalUrl({
      fromChain: { chainId: 42161, chainType: "evm" },
      toChain: { chainId: "andromeda-1", chainType: "cosmos" },
      fromAsset: {
        address: "0xff970a61a04b1ca14834a43f5de4533ebddb5cc8",
        decimals: 18,
        denom: "USDC",
      },
      toAsset: {
        address:
          "ibc/976c73350f6f48a69de740784c8a92931c696581a5c720d96ddf4afa860fff97",
        decimals: 18,
        denom: "USDC",
      },
      toAddress: "cosmos1...",
    });

    expect(result?.urlProviderName).toBe("Skip:Go");
    expect(result?.url.toString()).toBe(expectedUrl);
  });
});

describe("SkipBridgeProvider multi-tx routes", () => {
  let provider: SkipBridgeProvider;
  let ctx: BridgeProviderContext;

  const multiTxQuoteParams: GetBridgeQuoteParams = {
    fromAmount: "1000000000",
    fromAsset: {
      denom: "USDC",
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      decimals: 6,
    },
    fromChain: { chainId: 1, chainName: "Ethereum", chainType: "evm" },
    toAsset: {
      denom: "USDC",
      address:
        "factory/osmo147h5x9pcj7lm0cttlaefx6sqq5vdfnmwfcqxkmjd7exqm9gc7grqhr75m0/alloyed/allUSDC",
      decimals: 6,
    },
    toChain: {
      chainId: "osmosis-1",
      chainName: "osmosis",
      chainType: "cosmos",
    },
    fromAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
    toAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
    slippage: 0.01,
  };
  /** The fixture msgs' noble sender: bech32 conversion of `toAddress`. */
  const nobleAddress = "noble107vyuer6wzfe7nrrsujppa0pvx35fvplpddx96";
  /** The quote's stored route data, replayed when rebuilding a step. */
  const multiTxRouteData = {
    source_asset_denom:
      USDC_EthereumToOsmosisAlloy_MultiTxRoute.source_asset_denom,
    source_asset_chain_id:
      USDC_EthereumToOsmosisAlloy_MultiTxRoute.source_asset_chain_id,
    dest_asset_denom: USDC_EthereumToOsmosisAlloy_MultiTxRoute.dest_asset_denom,
    dest_asset_chain_id:
      USDC_EthereumToOsmosisAlloy_MultiTxRoute.dest_asset_chain_id,
    amount_in: USDC_EthereumToOsmosisAlloy_MultiTxRoute.amount_in,
    amount_out: USDC_EthereumToOsmosisAlloy_MultiTxRoute.amount_out,
    operations: USDC_EthereumToOsmosisAlloy_MultiTxRoute.operations,
    required_chain_addresses:
      USDC_EthereumToOsmosisAlloy_MultiTxRoute.required_chain_addresses,
    // multiTxQuoteParams.slippage
    slippage_tolerance_percent: "0.01",
  };

  /** Mirrors the live API: a single-tx-only request fails with the
   *  "no single-tx routes" error; only allow_multi_tx returns the route. */
  const useSingleTxRejectingRouteHandler = (
    routeBodies?: Record<string, unknown>[],
    route: object = USDC_EthereumToOsmosisAlloy_MultiTxRoute
  ) => {
    server.use(
      http.post(
        "https://api.skip.build/v2/fungible/route",
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown> & {
            allow_multi_tx?: boolean;
          };
          routeBodies?.push(body);
          if (!body.allow_multi_tx) {
            return HttpResponse.json(
              {
                code: 5,
                message:
                  "no single-tx routes found, to enable multi-tx routes set allow_multi_tx to true",
              },
              { status: 404 }
            );
          }
          return HttpResponse.json(route);
        }
      )
    );
  };

  /** Skip's CCTP relayer fee as the live API reports it on this route. */
  const cctpRelayFee = {
    fee_type: "SMART_RELAY",
    bridge_id: "CCTP",
    amount: "20000",
    usd_amount: "0.02",
    origin_asset: {
      denom: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      chain_id: "1",
      origin_denom: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      origin_chain_id: "1",
      trace: "",
      is_cw20: false,
      is_evm: true,
      is_svm: false,
      symbol: "USDC",
      decimals: 6,
      coingecko_id: "usd-coin",
    },
    chain_id: "1",
    tx_index: 0,
    fee_behavior: "FEE_BEHAVIOR_DEDUCTED",
  };

  beforeEach(() => {
    ctx = {
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({
        max: 500,
      }),
      assetLists: MockAssetLists,
      // minimal chain registry data: the intermediate-chain key derivation
      // gate (noble is standard coin type 118) plus the fee pricing the
      // intermediate step's gas estimate reads (denom + price steps + LCD)
      chainList: [
        {
          chain_id: "noble-1",
          slip44: 118,
          features: [],
          feeCurrencies: [
            {
              coinDenom: "USDC.n",
              coinMinimalDenom: "uusdc",
              coinDecimals: 6,
              gasPriceStep: { low: 0.1, average: 0.1, high: 0.2 },
            },
          ],
          apis: { rpc: [], rest: [{ address: "https://noble-lcd.test" }] },
        },
        { chain_id: "osmosis-1", slip44: 118 },
      ] as unknown as BridgeProviderContext["chainList"],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
    };
    provider = new SkipBridgeProvider(ctx);

    useSingleTxRejectingRouteHandler();
    server.use(
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(USDC_EthereumToOsmosisAlloy_MultiTxMsgs)
      )
    );

    // Gas simulation for the intermediate (noble-1) cosmos step: 120000
    // used -> 180000 limit (x1.5). The registry's high price (0.2) exceeds
    // the fixture's 20000 fee reserve, so the estimate reprices at the low
    // step (0.1) -> 18000, which fits.
    (simulateCosmosTxBody as jest.Mock).mockResolvedValue({
      gasUsed: 120000,
      coinsSpent: [],
    });

    // Live balance reads on the intermediate chain: default to an account
    // holding nothing beyond the arriving funds, so the route's reserve
    // stays the budget unless a test overrides this handler.
    server.use(
      http.get(
        "https://noble-lcd.test/cosmos/bank/v1beta1/balances/:address/by_denom",
        () => HttpResponse.json({ balance: { amount: "0" } })
      )
    );
  });

  it("builds ordered transaction steps for a 2-tx route", async () => {
    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      allowMultiTx: true,
    });

    expect(quote.transactionSteps).toHaveLength(2);
    const [step1, step2] = quote.transactionSteps!;

    expect(step1).toMatchObject({
      type: "evm",
      chainId: 1,
      to: "0xBd3fa81B58Ba92a82136038B25aDec7066af3155",
      // fixture allowance (100) < amount, so an approval is required
      approvalTransactionRequest: {
        to: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      },
    });

    expect(step2).toMatchObject({
      type: "cosmos",
      chainId: "noble-1",
      // simulated 120000 x1.5 = 180000 gas; the safe-side high price (0.2)
      // would cost 36000, over the route's 20000 fee reserve, so the fee is
      // repriced at the chain's low step (0.1) to fit it
      gasFee: { gas: "180000", denom: "uusdc", amount: "18000" },
    });
    if (step2.type !== "cosmos") throw new Error("expected cosmos step");
    expect(step2.msgs).toHaveLength(1);
    expect(step2.msgs[0].typeUrl).toBe(
      "/ibc.applications.transfer.v1.MsgTransfer"
    );
    expect(step2.msgs[0].value.sender).toBe(nobleAddress);
    expect(step2.msgs[0].value.token).toEqual({
      denom: "uusdc",
      amount: "999960000",
    });

    // the first step doubles as the plain transactionRequest so single-tx
    // consumers (gas estimation, review screen) see step 1
    expect(quote.transactionRequest?.type).toBe("evm");
    expect(quote.expectedOutput.amount).toBe("999960000");

    // the quoted route is snapshotted for later step rebuilds
    expect(quote.multiTxRouteData).toEqual(multiTxRouteData);

    // the noble step's fee is exposed for fee totals, with display metadata
    // resolved from Skip's asset registry
    expect(quote.intermediateGasFees).toEqual([
      {
        amount: "18000",
        denom: "USDC",
        address: "uusdc",
        decimals: 6,
        coinGeckoId: "usd-coin",
      },
    ]);
  });

  it("quotes a CCTP route's relayer fee instead of showing it as free", async () => {
    useSingleTxRejectingRouteHandler(undefined, {
      ...USDC_EthereumToOsmosisAlloy_MultiTxRoute,
      estimated_fees: [cctpRelayFee],
    });

    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      allowMultiTx: true,
    });

    expect(quote.transferFee).toMatchObject({
      amount: "20000",
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      decimals: 6,
      // taken out of the transferred amount, so max inputs reserve nothing
      isAdditive: false,
    });
  });

  /** Withdrawals through Noble CCTP pay the relayer on noble-1 in uusdc. */
  const nobleRelayFee = {
    ...cctpRelayFee,
    amount: "8178",
    origin_asset: {
      ...cctpRelayFee.origin_asset,
      denom: "uusdc",
      chain_id: "noble-1",
      origin_denom: "uusdc",
      origin_chain_id: "noble-1",
      is_evm: false,
      symbol: "USDC.n",
    },
    chain_id: "noble-1",
  };

  it("quotes a relayer fee paid off the source chain in its own asset", async () => {
    useSingleTxRejectingRouteHandler(undefined, {
      ...USDC_EthereumToOsmosisAlloy_MultiTxRoute,
      estimated_fees: [nobleRelayFee],
    });

    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      allowMultiTx: true,
    });

    expect(quote.transferFee).toEqual({
      amount: "8178",
      denom: "USDC.n",
      chainId: "noble-1",
      address: "uusdc",
      decimals: 6,
      coinGeckoId: "usd-coin",
      isAdditive: false,
    });
  });

  it("marks a relayer fee in another asset with unknown decimals as unknown, not free", async () => {
    const { decimals: _, ...originAsset } = nobleRelayFee.origin_asset;
    useSingleTxRejectingRouteHandler(undefined, {
      ...USDC_EthereumToOsmosisAlloy_MultiTxRoute,
      estimated_fees: [{ ...nobleRelayFee, origin_asset: originAsset }],
    });

    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      allowMultiTx: true,
    });

    expect(quote.transferFee.amount).toBe("0");
    expect(quote.transferFee.isUnknown).toBe(true);
  });

  it("keeps the source-asset part of relayer fees split across assets but marks the fee incomplete", async () => {
    useSingleTxRejectingRouteHandler(undefined, {
      ...USDC_EthereumToOsmosisAlloy_MultiTxRoute,
      estimated_fees: [cctpRelayFee, nobleRelayFee],
    });

    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      allowMultiTx: true,
    });

    // the source-asset part is kept so a Max input still reserves it...
    expect(quote.transferFee).toMatchObject({
      amount: "20000",
      address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    });
    // ...but the Noble-side part is omitted, so the fee is not the whole fee
    expect(quote.transferFee.isUnknown).toBe(true);
  });

  it("keeps a comparable single-tx route when multi-tx is allowed", async () => {
    const routeBodies: Record<string, unknown>[] = [];
    server.use(
      http.post(
        "https://api.skip.build/v2/fungible/route",
        async ({ request }) => {
          routeBodies.push((await request.json()) as Record<string, unknown>);
          // the same single-tx route exists with and without multi-tx
          // permission for this pair
          return HttpResponse.json(ETH_EthereumToOsmosis_Route);
        }
      ),
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(ETH_EthereumToOsmosis_Msgs)
      )
    );

    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      fromAsset: {
        denom: "WETH",
        address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
        decimals: 18,
      },
      toAsset: {
        denom: "ETH",
        address:
          "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
        decimals: 18,
      },
      allowMultiTx: true,
    });

    // both variants quoted in parallel, single-tx kept
    expect(routeBodies).toHaveLength(2);
    expect(routeBodies.filter((b) => b.allow_multi_tx === true)).toHaveLength(
      1
    );
    expect(quote.transactionSteps).toBeUndefined();
    expect(quote.multiTxRouteData).toBeUndefined();
  });

  it("prefers a meaningfully better multi-tx route over a lossy single-tx route", async () => {
    // Mirrors the live Avalanche USDC case: a single-tx axelar+swap route
    // exists but pays far less than the multi-tx CCTP route.
    const lossySingleTxRoute = {
      ...USDC_EthereumToOsmosisAlloy_MultiTxRoute,
      txs_required: 1,
      amount_out: "790000000", // 21% below the multi-tx route's 999960000
    };
    server.use(
      http.post(
        "https://api.skip.build/v2/fungible/route",
        async ({ request }) => {
          const body = (await request.json()) as { allow_multi_tx?: boolean };
          return HttpResponse.json(
            body.allow_multi_tx
              ? USDC_EthereumToOsmosisAlloy_MultiTxRoute
              : lossySingleTxRoute
          );
        }
      ),
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(USDC_EthereumToOsmosisAlloy_MultiTxMsgs)
      )
    );

    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      allowMultiTx: true,
    });

    expect(quote.transactionSteps).toHaveLength(2);
    expect(quote.expectedOutput.amount).toBe(
      USDC_EthereumToOsmosisAlloy_MultiTxRoute.amount_out
    );
  });

  it("keeps the single-tx route when the multi-tx route is only marginally better", async () => {
    const marginalSingleTxRoute = {
      ...USDC_EthereumToOsmosisAlloy_MultiTxRoute,
      txs_required: 1,
      amount_out: "999000000", // ~0.1% below multi's 999960000: inside the 0.5% threshold
    };
    server.use(
      http.post(
        "https://api.skip.build/v2/fungible/route",
        async ({ request }) => {
          const body = (await request.json()) as { allow_multi_tx?: boolean };
          return HttpResponse.json(
            body.allow_multi_tx
              ? USDC_EthereumToOsmosisAlloy_MultiTxRoute
              : marginalSingleTxRoute
          );
        }
      ),
      // a real single-tx route returns a single message
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json({
          msgs: USDC_EthereumToOsmosisAlloy_MultiTxMsgs.msgs.slice(0, 1),
        })
      )
    );

    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      allowMultiTx: true,
    });

    expect(quote.transactionSteps).toBeUndefined();
    expect(quote.expectedOutput.amount).toBe("999000000");
  });

  it("falls back to multi-tx only when no single-tx route exists (and only when enabled)", async () => {
    const routeBodies: Record<string, unknown>[] = [];
    useSingleTxRejectingRouteHandler(routeBodies);

    // A deposit into allUSDC also tries the single-tx route through its
    // member USDC.inj, which this handler rejects too.
    const toAlloy = (b: Record<string, unknown>) =>
      b.dest_asset_denom === multiTxQuoteParams.toAsset.address;

    // disabled: the no-single-tx error surfaces as NoQuotesError
    await expect(provider.getQuote(multiTxQuoteParams)).rejects.toThrow(
      "no single-tx routes found"
    );
    expect(routeBodies.filter(toAlloy)).toHaveLength(1);
    expect(routeBodies).not.toContainEqual(
      expect.objectContaining({ allow_multi_tx: true })
    );

    // enabled: both variants quoted in parallel, only multi-tx succeeds
    routeBodies.length = 0;
    const quote = await provider.getQuote({
      ...multiTxQuoteParams,
      allowMultiTx: true,
    });
    const alloyBodies = routeBodies.filter(toAlloy);
    expect(alloyBodies).toHaveLength(2);
    expect(alloyBodies.filter((b) => b.allow_multi_tx === true)).toHaveLength(
      1
    );
    expect(quote.transactionSteps).toHaveLength(2);
  });

  it("rejects the quote when an intermediate fee asset cannot be resolved", async () => {
    // Financial precision must come from metadata: an unresolved fee asset
    // must fail the quote rather than being valued with guessed decimals
    // (20000 uusdc read with 0 decimals displays as 20,000 USDC).
    const strippedAssets = {
      ...SkipAssets,
      chain_to_assets_map: {
        ...SkipAssets.chain_to_assets_map,
        "noble-1": {
          assets: SkipAssets.chain_to_assets_map["noble-1"].assets.filter(
            (a) => a.denom !== "uusdc"
          ),
        },
      },
    };
    server.use(
      http.get("https://api.skip.build/v2/fungible/assets", () =>
        HttpResponse.json(strippedAssets)
      )
    );

    await expect(
      provider.getQuote({ ...multiTxQuoteParams, allowMultiTx: true })
    ).rejects.toThrow("Cannot resolve metadata for intermediate fee asset");
  });

  it("refuses a multi-tx route via an intermediate chain with non-118 key derivation", async () => {
    // e.g. Injective: ethsecp256k1 / coin type 60 — a bech32-converted
    // address there is NOT the user's account, and the first tx would
    // route funds through it
    ctx.chainList = [
      { chain_id: "noble-1", slip44: 60 },
      { chain_id: "osmosis-1", slip44: 118 },
    ] as BridgeProviderContext["chainList"];
    provider = new SkipBridgeProvider(ctx);

    await expect(
      provider.getQuote({ ...multiTxQuoteParams, allowMultiTx: true })
    ).rejects.toThrow("key derivation differs");
  });

  it("rebuilds an intermediate step from the stored route with the wallet's address", async () => {
    let msgsBody: { address_list: string[] } | undefined;
    let rawMsgsBody: string | undefined;
    let routeRequested = false;
    server.use(
      http.post("https://api.skip.build/v2/fungible/route", () => {
        routeRequested = true;
        return new HttpResponse(null, { status: 500 });
      }),
      http.post(
        "https://api.skip.build/v2/fungible/msgs",
        async ({ request }) => {
          msgsBody = (await request.json()) as { address_list: string[] };
          rawMsgsBody = JSON.stringify(msgsBody);
          return HttpResponse.json(USDC_EthereumToOsmosisAlloy_MultiTxMsgs);
        }
      )
    );

    const step = await provider.getTransactionStep({
      ...multiTxQuoteParams,
      route: multiTxRouteData,
      step: { chainId: "noble-1", senderAddress: nobleAddress },
    });

    // the stored route is replayed — never re-routed after funds moved
    expect(routeRequested).toBe(false);

    // address list follows the stored required_chain_addresses (with the
    // repeated osmosis-1 entry), and the wallet-provided address replaces
    // the bech32-derived one on the step chain
    expect(msgsBody?.address_list).toEqual([
      "0x7863Ec05b123885c7609B05c35Df777F3F180258",
      nobleAddress,
      "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
      "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
    ]);

    expect(step.type).toBe("cosmos");
    expect(step.msgs[0].value.sender).toBe(nobleAddress);
    // simulated 120000 x1.5 = 180000 gas, repriced at the low step (0.1) to
    // fit the route's 20000 fee reserve
    expect(step.gasFee).toEqual({
      gas: "180000",
      denom: "uusdc",
      amount: "18000",
    });

    // the stored route's relay fee quote (expired long ago in the fixture)
    // must not be replayed: Skip validates its expiration on submission
    expect(rawMsgsBody).toBeDefined();
    expect(rawMsgsBody).not.toContain("smart_relay_fee_quote");
    // ...while everything else about the operations is preserved
    expect(rawMsgsBody).toContain("cctp_transfer");
  });

  /**
   * Skip rejects a `/msgs` build that omits the tolerance — or sends it empty
   * — with `invalid slippage_tolerance_percent`, so a step rebuilt without one
   * cannot be signed at all and the funds stay on the intermediate chain. The
   * request type keeps the field required to stop that reaching runtime; this
   * pins the value actually sent, which no type can check.
   */
  describe("tolerance sent when rebuilding an intermediate step", () => {
    const captureMsgsTolerance = () => {
      const captured: { tolerance?: string } = {};
      server.use(
        http.post(
          "https://api.skip.build/v2/fungible/msgs",
          async ({ request }) => {
            captured.tolerance = (
              (await request.json()) as { slippage_tolerance_percent?: string }
            ).slippage_tolerance_percent;
            return HttpResponse.json(USDC_EthereumToOsmosisAlloy_MultiTxMsgs);
          }
        )
      );
      return captured;
    };

    it("reuses the tolerance the quote was built with", async () => {
      const captured = captureMsgsTolerance();

      await provider.getTransactionStep({
        ...multiTxQuoteParams,
        route: multiTxRouteData,
        step: { chainId: "noble-1", senderAddress: nobleAddress },
      });

      expect(captured.tolerance).toBe("0.01");
    });

    it("falls back to the default for a route persisted without one", async () => {
      const captured = captureMsgsTolerance();
      const { slippage_tolerance_percent: _, ...legacyRouteData } =
        multiTxRouteData;

      await provider.getTransactionStep({
        ...multiTxQuoteParams,
        route: legacyRouteData,
        step: { chainId: "noble-1", senderAddress: nobleAddress },
      });

      expect(captured.tolerance).toBe("0.5");
    });
  });

  it("names an expired stored route so the UI can show recovery copy", async () => {
    server.use(
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(
          {
            code: 9,
            message: "relay fee quote has expired",
          },
          { status: 500 }
        )
      )
    );

    await expect(
      provider.getTransactionStep({
        ...multiTxQuoteParams,
        route: multiTxRouteData,
        step: { chainId: "noble-1", senderAddress: nobleAddress },
      })
    ).rejects.toThrow(BridgeRouteExpiredMessage);
  });

  it("never caps a simulated gas limit below its full margin", async () => {
    // 160000 used -> 240000 limit; even at the low price (0.1) the fee
    // (24000) exceeds the 20000 reserve. The reserve would buy 200000 gas,
    // which is above the simulated use but BELOW the multiplied limit, and
    // simulation under-reports real execution (measured 27% low live), so
    // accepting that cap risks an out-of-gas failure that spends the whole
    // reserve and strands the funds. Refuse instead.
    (simulateCosmosTxBody as jest.Mock).mockResolvedValue({
      gasUsed: 160000,
      coinsSpent: [],
    });

    await expect(
      provider.getTransactionStep({
        ...multiTxQuoteParams,
        route: multiTxRouteData,
        step: { chainId: "noble-1", senderAddress: nobleAddress },
      })
    ).rejects.toThrow(BridgeFeeExceedsBudgetMessage);
  });

  it("refuses even when the reserve covers the simulated gas itself", async () => {
    // 190000 used: the reserve buys 200000 gas at the low price, which is
    // MORE than the simulation measured and would have passed a thinner
    // margin check. Real execution routinely exceeds simulation, so this is
    // exactly the range that silently runs out of gas; the full multiplied
    // limit (285000) is what the fee must cover.
    (simulateCosmosTxBody as jest.Mock).mockResolvedValue({
      gasUsed: 190000,
      coinsSpent: [],
    });

    await expect(
      provider.getTransactionStep({
        ...multiTxQuoteParams,
        route: multiTxRouteData,
        step: { chainId: "noble-1", senderAddress: nobleAddress },
      })
    ).rejects.toThrow(BridgeFeeExceedsBudgetMessage);
  });

  it("caps a fallback-derived gas limit instead of refusing", async () => {
    // simulation unavailable (e.g. the account isn't funded yet): the
    // conservative fallback limit (250000 x1.5 = 375000) is a deliberate
    // overestimate, so capping it into the reserve is safe, not an error
    (simulateCosmosTxBody as jest.Mock).mockRejectedValue(
      new Error("account not found")
    );

    const step = await provider.getTransactionStep({
      ...multiTxQuoteParams,
      route: multiTxRouteData,
      step: { chainId: "noble-1", senderAddress: nobleAddress },
    });

    expect(step.gasFee).toEqual({
      gas: "200000",
      denom: "uusdc",
      amount: "20000",
    });
  });

  it("raises the fee budget from the account's live balance", async () => {
    // the account holds 30000 beyond what the step moves (a top-up), so the
    // low-priced fee (24000) fits without capping the gas limit
    (simulateCosmosTxBody as jest.Mock).mockResolvedValue({
      gasUsed: 160000,
      coinsSpent: [],
    });
    server.use(
      http.get(
        "https://noble-lcd.test/cosmos/bank/v1beta1/balances/:address/by_denom",
        () => HttpResponse.json({ balance: { amount: "999990000" } })
      )
    );

    const step = await provider.getTransactionStep({
      ...multiTxQuoteParams,
      route: multiTxRouteData,
      step: { chainId: "noble-1", senderAddress: nobleAddress },
    });

    expect(step.gasFee).toEqual({
      gas: "240000",
      denom: "uusdc",
      amount: "24000",
    });
  });

  it("rejects a step rebuild without stored route data", async () => {
    await expect(
      provider.getTransactionStep({
        ...multiTxQuoteParams,
        route: undefined,
        step: { chainId: "noble-1", senderAddress: nobleAddress },
      })
    ).rejects.toThrow("Missing or invalid multi-tx route data");
  });

  it("rejects a rebuilt step whose sender is not the wallet's address", async () => {
    await expect(
      provider.getTransactionStep({
        ...multiTxQuoteParams,
        route: multiTxRouteData,
        step: {
          chainId: "noble-1",
          senderAddress: "noble1someotheraccountaddressxxxxxxxxxxxxxxxx",
        },
      })
    ).rejects.toThrow("does not match wallet address");
  });

  it("rejects when the route no longer includes a step on the chain", async () => {
    server.use(
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json({
          msgs: [USDC_EthereumToOsmosisAlloy_MultiTxMsgs.msgs[0]],
        })
      )
    );

    await expect(
      provider.getTransactionStep({
        ...multiTxQuoteParams,
        route: multiTxRouteData,
        step: { chainId: "noble-1", senderAddress: nobleAddress },
      })
    ).rejects.toThrow("no longer includes a transaction on noble-1");
  });

  it("builds a Solana first step ahead of the intermediate cosmos step", async () => {
    // Solana USDC into an alloy: a Phantom-signed CCTP burn on Solana, then
    // the user-signed Noble step. Mirrors the live /msgs shape.
    const svmTx = {
      chain_id: "solana",
      tx: "AQID",
      signer_address: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    };
    const steps = await provider.createTransactionSteps(
      "0x0000000000000000000000000000000000000000",
      [
        { svm_tx: svmTx },
        USDC_EthereumToOsmosisAlloy_MultiTxMsgs.msgs[1] as SkipMsg,
      ],
      USDC_EthereumToOsmosisAlloy_MultiTxRoute.operations
    );

    expect(steps).toHaveLength(2);
    expect(steps[0]).toEqual({
      type: "solana",
      chainId: "solana",
      txBase64: "AQID",
      signerAddress: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    });
    expect(steps[1]).toMatchObject({ type: "cosmos", chainId: "noble-1" });
  });

  it("prices a Solana first step's network fee in SOL", async () => {
    server.use(
      http.post("https://api.mainnet-beta.solana.com", () =>
        HttpResponse.json({ result: { value: 14030 } })
      )
    );
    // two signatures (user + Skip's pre-signed message account), then a
    // message; only its presence matters to the fee lookup
    const txBase64 = Buffer.concat([
      Buffer.from([2]),
      Buffer.alloc(128),
      Buffer.from([1, 2, 3]),
    ]).toString("base64");

    const fee = await provider.estimateGasFee(multiTxQuoteParams, {
      type: "solana",
      chainId: "solana",
      txBase64,
      signerAddress: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
    });

    expect(fee).toEqual({
      amount: "14030",
      denom: "SOL",
      decimals: 9,
      address: "So11111111111111111111111111111111111111112",
      coinGeckoId: "solana",
    });
  });

  it("leaves a Solana fee unknown, never zero, when it cannot be priced", async () => {
    server.use(
      http.post("https://api.mainnet-beta.solana.com", () =>
        HttpResponse.json({ result: { value: null } })
      )
    );
    const txBase64 = Buffer.concat([
      Buffer.from([1]),
      Buffer.alloc(64),
      Buffer.from([1, 2, 3]),
    ]).toString("base64");

    await expect(
      provider.estimateGasFee(multiTxQuoteParams, {
        type: "solana",
        chainId: "solana",
        txBase64,
        signerAddress: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
      })
    ).resolves.toBeUndefined();
  });

  it("refuses a multi-tx route with a message type it cannot build", async () => {
    // Dropping a step would present the rest as the whole route (a missing
    // first-leg burn would leave the later step signing against funds that
    // never moved), so an unknown message type must fail the quote.
    await expect(
      provider.createTransactionSteps(
        "0x0000000000000000000000000000000000000000",
        [
          { some_future_tx: {} } as unknown as SkipMsg,
          USDC_EthereumToOsmosisAlloy_MultiTxMsgs.msgs[1] as SkipMsg,
        ],
        USDC_EthereumToOsmosisAlloy_MultiTxRoute.operations
      )
    ).rejects.toThrow("Unsupported message type in multi-tx route");
  });
});

describe("SkipBridgeProvider getSupportedAssets failure propagation", () => {
  it("rejects when the provider registry is unavailable", async () => {
    server.use(
      http.get("https://api.skip.build/v2/fungible/assets", () =>
        HttpResponse.json({ message: "registry unavailable" }, { status: 500 })
      )
    );

    const failingCtx: BridgeProviderContext = {
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({ max: 10 }),
      assetLists: MockAssetLists,
      chainList: [],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
    };
    const failingProvider = new SkipBridgeProvider(failingCtx);

    // A registry failure must reject rather than resolve to an empty list:
    // an empty list means "asset unsupported", which the client settles on
    // without retrying, while a rejected query is retried and re-polled.
    await expect(
      failingProvider.getSupportedAssets({
        chain: {
          chainId: "osmosis-1",
          chainName: "osmosis",
          chainType: "cosmos",
        },
        asset: {
          denom: "USDC",
          address:
            "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4",
          decimals: 6,
        },
        direction: "deposit",
      })
    ).rejects.toThrow();
  });

  it("resolves empty when the asset is not in the (healthy) registry", async () => {
    // registry responds fine (global fixture handlers); the asset is simply
    // not listed — an ordinary unsupported asset, NOT an outage, so the
    // result must resolve to [] rather than reject (a rejection would make
    // the client retry forever and never render other transfer options)
    const healthyCtx: BridgeProviderContext = {
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({ max: 10 }),
      assetLists: MockAssetLists,
      chainList: [],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
    };
    const healthyProvider = new SkipBridgeProvider(healthyCtx);

    await expect(
      healthyProvider.getSupportedAssets({
        chain: {
          chainId: "osmosis-1",
          chainName: "osmosis",
          chainType: "cosmos",
        },
        asset: {
          denom: "FAKE",
          address: "ibc/NOTINREGISTRY",
          decimals: 6,
        },
        direction: "deposit",
      })
    ).resolves.toEqual([]);
  });

  it("rejects a scoped empty-chain response and recovers on the next populated one via the same cache", async () => {
    // the degraded shape observed in production: a scoped request answered
    // with the chain present but zero assets — it must be rejected (NOT
    // cached for 30 minutes), so a later healthy response recovers
    let assetRequests = 0;
    server.use(
      http.get("https://api.skip.build/v2/fungible/assets", () => {
        assetRequests++;
        if (assetRequests === 1) {
          return HttpResponse.json({
            chain_to_assets_map: { "osmosis-1": { assets: [] } },
          });
        }
        return HttpResponse.json(SkipAssets);
      })
    );

    const sharedCacheCtx: BridgeProviderContext = {
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({ max: 10 }),
      assetLists: MockAssetLists,
      chainList: [],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
    };
    const sharedCacheProvider = new SkipBridgeProvider(sharedCacheCtx);

    const request = {
      chain: {
        chainId: "osmosis-1",
        chainName: "osmosis",
        chainType: "cosmos",
      },
      asset: {
        denom: "USDC",
        address:
          "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4",
        decimals: 6,
      },
      direction: "deposit",
    } as const;

    await expect(
      sharedCacheProvider.getSupportedAssets(request)
    ).rejects.toThrow();

    const recovered = await sharedCacheProvider.getSupportedAssets(request);
    expect(recovered.length).toBeGreaterThan(0);
  });

  it("rejects (and does not cache) a degraded 200 registry response with an empty body", async () => {
    // a rate-limited or degraded upstream can answer 200 with an empty map;
    // treating that as truth would read as "asset unsupported" for the
    // 30-minute cache lifetime, silently bypassing the client's retry and
    // re-poll machinery
    server.use(
      http.get("https://api.skip.build/v2/fungible/assets", () =>
        HttpResponse.json({ chain_to_assets_map: {} })
      )
    );

    const degradedCtx: BridgeProviderContext = {
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({ max: 10 }),
      assetLists: MockAssetLists,
      chainList: [],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
    };
    const degradedProvider = new SkipBridgeProvider(degradedCtx);

    await expect(
      degradedProvider.getSupportedAssets({
        chain: {
          chainId: "osmosis-1",
          chainName: "osmosis",
          chainType: "cosmos",
        },
        asset: {
          denom: "USDC",
          address:
            "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4",
          decimals: 6,
        },
        direction: "deposit",
      })
    ).rejects.toThrow();
  });
});

describe("SkipBridgeProvider fast transfers", () => {
  const allEthDenom =
    "factory/osmo1k6c8jln7ejuqwtqmay3yvzrg3kueaczl96pk067ldg8u835w0yhsw27twm/alloyed/allETH";
  const allUsdcDenom =
    "factory/osmo147h5x9pcj7lm0cttlaefx6sqq5vdfnmwfcqxkmjd7exqm9gc7grqhr75m0/alloyed/allUSDC";

  const baseEthToAllEthParams: GetBridgeQuoteParams = {
    fromAmount: "10000000000000000",
    fromAsset: {
      denom: "ETH",
      address: NativeEVMTokenConstantAddress,
      decimals: 18,
    },
    fromChain: { chainId: 8453, chainName: "Base", chainType: "evm" },
    toAsset: { denom: "allETH", address: allEthDenom, decimals: 18 },
    toChain: {
      chainId: "osmosis-1",
      chainName: "osmosis",
      chainType: "cosmos",
    },
    fromAddress: "0x7863Ec05b123885c7609B05c35Df777F3F180258",
    toAddress: "osmo107vyuer6wzfe7nrrsujppa0pvx35fvplp4t7tx",
  };

  const makeProvider = (overrides: Partial<BridgeProviderContext> = {}) =>
    new SkipBridgeProvider({
      env: "mainnet",
      cache: new LRUCache<string, CacheEntry>({ max: 500 }),
      assetLists: MockAssetLists,
      chainList: [],
      getTimeoutHeight: jest.fn().mockResolvedValue({
        revisionNumber: "1",
        revisionHeight: "1000",
      }),
      ...overrides,
    });

  /**
   * Mirrors the live API for Base ETH -> allETH: no standard route, and the
   * Go Fast route only when the request sets go_fast. Records each body.
   */
  const useGoFastOnlyRouteHandler = (
    routeBodies: Record<string, unknown>[],
    fastRoute: object = ETH_BaseToOsmosisAllEth_GoFastRoute
  ) =>
    server.use(
      http.post(
        "https://api.skip.build/v2/fungible/route",
        async ({ request }) => {
          const body = (await request.json()) as Record<string, unknown>;
          routeBodies.push(body);
          if (!body.go_fast) {
            return HttpResponse.json(
              { code: 5, message: "no routes found", details: [] },
              { status: 404 }
            );
          }
          return HttpResponse.json(fastRoute);
        }
      ),
      http.post("https://api.skip.build/v2/fungible/msgs", () =>
        HttpResponse.json(ETH_BaseToOsmosisAllEth_GoFastMsgs)
      )
    );

  beforeEach(() => {
    const ethereumChain = SkipChains.chains.find((c) => c.chain_id === "1")!;
    server.use(
      http.get("https://api.skip.build/v2/info/chains", () =>
        HttpResponse.json({
          chains: [
            ...SkipChains.chains,
            { ...ethereumChain, chain_name: "Base", chain_id: "8453" },
          ],
        })
      ),
      http.get("https://api.skip.build/v2/fungible/assets", () =>
        HttpResponse.json({
          chain_to_assets_map: {
            ...SkipAssets.chain_to_assets_map,
            "8453": GoFastSkipAssets["8453"],
            "osmosis-1": {
              // first, so the coingecko-less allUSDC entry is the one found
              assets: [
                ...GoFastSkipAssets["osmosis-1"].assets,
                ...SkipAssets.chain_to_assets_map["osmosis-1"].assets,
              ],
            },
          },
        })
      )
    );
  });

  it("quotes a Go Fast route only when asked, in one request", async () => {
    const routeBodies: Record<string, unknown>[] = [];
    useGoFastOnlyRouteHandler(routeBodies);
    const provider = makeProvider();

    // standard quote: go_fast is never sent, so the pair has no route
    await expect(
      provider.getQuote({ ...baseEthToAllEthParams, allowMultiTx: true })
    ).rejects.toThrow("no routes found");
    expect(routeBodies.every((body) => !("go_fast" in body))).toBe(true);

    routeBodies.length = 0;
    const quote = await provider.getQuote({
      ...baseEthToAllEthParams,
      allowMultiTx: true,
      fastTransfer: true,
    });

    // one request, carrying the same multi-tx permission as the standard one
    expect(routeBodies).toEqual([
      expect.objectContaining({ go_fast: true, allow_multi_tx: true }),
    ]);
    expect(quote.estimatedTime).toBe(10);
    expect(quote.expectedOutput.amount).toBe("9932414730421164");
    expect(quote.viaAxelar).toBe(false);
    expect(quote.transactionRequest?.type).toBe("evm");
  });

  it("reports the Go Fast fee in the USDC it is charged in, deducted in transit", async () => {
    useGoFastOnlyRouteHandler([]);

    const quote = await makeProvider().getQuote({
      ...baseEthToAllEthParams,
      fastTransfer: true,
    });

    expect(quote.transferFee).toEqual({
      amount: "42363",
      denom: "USDC",
      chainId: 8453,
      address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      decimals: 6,
      coinGeckoId: "usd-coin",
      isAdditive: false,
    });
  });

  it("marks a Go Fast fee it cannot express as one coin as unknown, not free", async () => {
    const [bridgeFee] = ETH_BaseToOsmosisAllEth_GoFastRoute.estimated_fees;
    useGoFastOnlyRouteHandler([], {
      ...ETH_BaseToOsmosisAllEth_GoFastRoute,
      estimated_fees: [
        {
          ...bridgeFee,
          origin_asset: { ...bridgeFee.origin_asset, decimals: undefined },
        },
      ],
    });

    const quote = await makeProvider().getQuote({
      ...baseEthToAllEthParams,
      fastTransfer: true,
    });

    expect(quote.transferFee.amount).toBe("0");
    expect(quote.transferFee.isUnknown).toBe(true);
  });

  it("refuses a fast quote when Skip answers go_fast with a standard route", async () => {
    // e.g. the allETH -> Ethereum withdrawal: go_fast changed the route, but
    // no Go Fast leg was used and the result paid less
    server.use(
      http.post("https://api.skip.build/v2/fungible/route", () =>
        HttpResponse.json(ETH_EthereumToOsmosis_Route)
      )
    );

    await expect(
      makeProvider().getQuote({ ...baseEthToAllEthParams, fastTransfer: true })
    ).rejects.toThrow("No fast transfer route found");
  });

  it("refuses a fast quote into USDC without requesting a route", async () => {
    const routeBodies: Record<string, unknown>[] = [];
    useGoFastOnlyRouteHandler(routeBodies);

    await expect(
      makeProvider().getQuote({
        ...baseEthToAllEthParams,
        // allUSDC has no coingecko_id in Skip's registry: matched by symbol
        toAsset: { denom: "USDC", address: allUsdcDenom, decimals: 6 },
        fastTransfer: true,
      })
    ).rejects.toThrow("Fast transfers into USDC are not offered");
    expect(routeBodies).toHaveLength(0);
  });

  describe("supported assets", () => {
    /** allETH plus a sibling variant that brings in the Base ETH source. */
    const allEthFamily = [
      {
        chainName: "osmosis",
        assets: [
          {
            coinMinimalDenom: allEthDenom,
            variantGroupKey: allEthDenom,
            counterparty: [],
          },
          {
            coinMinimalDenom:
              "ibc/EA1D43981D5C9A1C4AAEA9C23BB1D4FA126BA9BC7020A25E0AE4AA841EA25DC5",
            variantGroupKey: allEthDenom,
            counterparty: [
              {
                chainName: "base",
                chainId: 8453,
                chainType: "evm",
                address: NativeEVMTokenConstantAddress,
                symbol: "ETH",
                decimals: 18,
              },
            ],
          },
        ],
      },
    ] as unknown as BridgeProviderContext["assetLists"];

    const getAllEthDepositSources = (allowFastTransfer: boolean) =>
      makeProvider({
        assetLists: allEthFamily,
        getAssetUsdPrice: jest.fn().mockResolvedValue(new Dec(2500)),
      }).getSupportedAssets({
        chain: { chainId: "osmosis-1", chainType: "cosmos" },
        asset: { denom: "allETH", address: allEthDenom, decimals: 18 },
        direction: "deposit",
        allowFastTransfer,
      });

    it("keeps a source only Go Fast can route while fast transfers are on", async () => {
      const routeBodies: Record<string, unknown>[] = [];
      useGoFastOnlyRouteHandler(routeBodies);

      const sources = await getAllEthDepositSources(true);

      expect(sources).toEqual([
        expect.objectContaining({ chainId: 8453, chainType: "evm" }),
      ]);
      // the fast check only follows a failed standard check
      expect(routeBodies.map((body) => Boolean(body.go_fast))).toEqual([
        false,
        true,
      ]);
    });

    it("drops that source while fast transfers are off", async () => {
      const routeBodies: Record<string, unknown>[] = [];
      useGoFastOnlyRouteHandler(routeBodies);

      expect(await getAllEthDepositSources(false)).toEqual([]);
      expect(routeBodies).toHaveLength(1);
    });
  });
});
