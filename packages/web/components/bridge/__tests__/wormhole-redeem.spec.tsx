import "@testing-library/jest-dom";

import { apiClient } from "@osmosis-labs/utils";
import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";

const mockClaimKey = {
  toBase58: () => "ClaimPDAAddress111111111111111111111111111111",
};

function MockPublicKey() {}
MockPublicKey.findProgramAddressSync = jest.fn(() => [mockClaimKey]);

jest.mock("@solana/web3.js", () => ({
  PublicKey: MockPublicKey,
}));

jest.mock("@osmosis-labs/server", () => ({
  DEFAULT_VS_CURRENCY: {
    currency: "USD",
    symbol: "$",
    maxDecimals: 2,
    locale: "en-US",
  },
}));

jest.mock("~/utils/formatter", () => ({
  formatPretty: jest.fn(
    (price: { toString: () => string }) => `$${price.toString()}`
  ),
}));

jest.mock("@osmosis-labs/utils", () => ({
  apiClient: jest.fn(),
  EthereumChainInfo: [{ id: 1, rpcUrls: { default: { http: [] } } }],
  shorten: jest.fn((s: string) =>
    s.length > 13 ? `${s.slice(0, 6)}...${s.slice(-5)}` : s
  ),
  getSolanaExplorerUrl: jest.fn(
    ({ hash }: { hash: string }) => `https://solscan.io/tx/${hash}`
  ),
}));

jest.mock("~/utils/evm-rpc", () => ({
  getClientEvmRpcTransport: jest.fn(),
}));

// `@mysten/wallet-standard` ships as ESM-only and isn't run through Jest's
// transform pipeline, so we stub the surface our code touches.
jest.mock("@mysten/wallet-standard", () => ({
  getWallets: jest.fn(() => ({ get: () => [], on: () => () => {} })),
  signAndExecuteTransaction: jest.fn(),
}));

const mockReadContract = jest.fn();
const mockWaitForTransactionReceipt = jest.fn();
const mockEncodeFunctionData = jest.fn((..._args: unknown[]) => "0xencoded");
const mockKeccak256 = jest.fn(
  (..._args: unknown[]): unknown => new Uint8Array(32)
);
jest.mock("viem", () => ({
  createPublicClient: jest.fn(() => ({
    readContract: mockReadContract,
    waitForTransactionReceipt: mockWaitForTransactionReceipt,
  })),
  encodeFunctionData: (...args: unknown[]) => mockEncodeFunctionData(...args),
  keccak256: (...args: unknown[]) => mockKeccak256(...args),
  parseAbi: jest.fn(() => []),
}));
jest.mock("viem/chains", () => ({ mainnet: { id: 1 } }));

let mockEvmAccount: {
  address?: string;
  chainId?: number;
  connector?: { name: string };
} = {};
const mockDisconnectEvmWallet = jest.fn();
const mockSwitchChainAsync = jest.fn();
const mockSendTransactionAsync = jest.fn();
jest.mock("~/hooks/evm-wallet", () => ({
  useDisconnectEvmWallet: () => ({ disconnect: mockDisconnectEvmWallet }),
  useEvmWalletAccount: () => mockEvmAccount,
  useSwitchEvmChain: () => ({ switchChainAsync: mockSwitchChainAsync }),
  useSendEvmTransaction: () => ({
    sendTransactionAsync: mockSendTransactionAsync,
  }),
}));

const mockOnOpenWalletSelect = jest.fn();
jest.mock("~/hooks/use-wallet-select", () => ({
  useWalletSelect: () => ({ onOpenWalletSelect: mockOnOpenWalletSelect }),
}));

import { MultiLanguageProvider, t } from "~/hooks/language";

import {
  checkGuardianSet,
  checkIfRedeemed,
  checkIfRedeemedOnEthereum,
  checkOsmosisPacketFate,
  fetchGovernorDelay,
  findWormchainRecvTx,
  formatGovernorReleaseCountdown,
  lookupOsmosisIbcPacket,
  resolveOperation,
  WormholeRedeem,
} from "../wormhole-redeem";

const mockedApiClient = apiClient as unknown as jest.Mock;

// WormholeRedeem now consumes the i18n context, so it must render under a
// language provider. We deliberately use just the MultiLanguageProvider
// (not the full renderWithProviders) to avoid pulling in the store/tRPC
// providers, which would clash with this file's minimal module mocks.
const renderWithI18n = (ui: React.ReactElement) =>
  render(
    <MultiLanguageProvider defaultLanguage="en">{ui}</MultiLanguageProvider>
  );

const makeOperation = (overrides = {}) => ({
  id: "test-op",
  emitterChain: 20,
  emitterAddress: {
    hex: "0000000000000000000000000000000000000000000000000000000000000001",
    native: "osmo1...",
  },
  sequence: "12345",
  vaa: { raw: btoa("fake-vaa-bytes"), guardianSetIndex: 0 },
  content: {
    payload: {
      payloadType: 1,
      amount: "1000000",
      tokenAddress: "abc",
      tokenChain: 1,
      toAddress: "SolanaAddress111111111111111111111111111111111",
      toChain: 1,
      fee: "0",
    },
    standarizedProperties: {
      appIds: [],
      fromChain: 20,
      fromAddress: "osmo1abc...",
      toChain: 1,
      toAddress: "SolanaAddress111111111111111111111111111111111",
      tokenChain: 1,
      tokenAddress: "abc",
      amount: "1000000",
      fee: "0",
    },
  },
  sourceChain: {
    chainId: 20,
    timestamp: "2026-03-01T00:00:00Z",
    transaction: { txHash: "ABCDEF123456" },
    from: "osmo1sender...",
    status: "completed",
  },
  data: {
    symbol: "WSOL",
    tokenAmount: "60.2",
    usdAmount: "8345.00",
  },
  ...overrides,
});

describe("checkIfRedeemed", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns true when the claim PDA account exists", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ result: { value: { data: ["AAAA", "base64"] } } }),
    });

    const result = await checkIfRedeemed(makeOperation() as any);
    expect(result).toBe(true);
  });

  it("returns false when the claim PDA account does not exist", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ result: { value: null } }),
    });

    const result = await checkIfRedeemed(makeOperation() as any);
    expect(result).toBe(false);
  });

  it("returns false on RPC failure", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 500,
    });

    const result = await checkIfRedeemed(makeOperation() as any);
    expect(result).toBe(false);
  });

  it("returns false on network error", async () => {
    global.fetch = jest.fn().mockRejectedValueOnce(new Error("Network error"));

    const result = await checkIfRedeemed(makeOperation() as any);
    expect(result).toBe(false);
  });
});

describe("WormholeRedeem", () => {
  it("renders the heading and input", () => {
    renderWithI18n(<WormholeRedeem />);

    expect(
      screen.getByText("Redeem a stuck Wormhole transfer")
    ).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("Osmosis transaction hash...")
    ).toBeInTheDocument();
    expect(screen.getByText("Lookup")).toBeInTheDocument();
  });

  it("disables the lookup button when input is empty", () => {
    renderWithI18n(<WormholeRedeem />);

    const button = screen.getByText("Lookup");
    expect(button).toBeDisabled();
  });
});

const OSMOSIS_TX_EVENTS_FIXTURE = {
  tx_response: {
    events: [
      {
        type: "send_packet",
        attributes: [
          {
            key: "packet_data",
            value: JSON.stringify({
              amount: "1430080000",
              denom:
                "transfer/channel-2186/factory/wormhole14ejqjyq8um4p3xfqj74yld5waqljf88fz25yxnma0cngspxe3les00fpjx/46YEtoSN1AcwgGSRoWruoS6bnVh8XpMp5aQTpKohCJYh",
              memo: JSON.stringify({
                gateway_ibc_token_bridge_payload: {
                  gateway_transfer: {
                    chain: 21,
                    nonce: 6842,
                    recipient: "8kM+eKz+5u9Ycfebyyhr4y3dcLS/4zaKwfNMW2i2G7A=",
                    fee: "0",
                  },
                },
              }),
              receiver:
                "wormhole14ejqjyq8um4p3xfqj74yld5waqljf88fz25yxnma0cngspxe3les00fpjx",
              sender: "osmo1kwm9s5hjcvtxj9df6z5lxut2ecvaxstdyaz89m",
            }),
          },
          { key: "packet_sequence", value: "43411" },
          { key: "packet_src_channel", value: "channel-2186" },
          { key: "packet_dst_channel", value: "channel-3" },
        ],
      },
      {
        type: "ibc_transfer",
        attributes: [
          {
            key: "memo",
            value: JSON.stringify({
              gateway_ibc_token_bridge_payload: {
                gateway_transfer: {
                  chain: 21,
                  nonce: 6842,
                  recipient: "8kM+eKz+5u9Ycfebyyhr4y3dcLS/4zaKwfNMW2i2G7A=",
                  fee: "0",
                },
              },
            }),
          },
        ],
      },
    ],
  },
};

const OPERATION_SUI_COMPLETED = {
  id: "3104/aeb534c45c3049d380b9d9b966f9895f53abd4301bfaff407fa09dea8ae7a924/51994",
  emitterChain: 3104,
  emitterAddress: {
    hex: "aeb534c45c3049d380b9d9b966f9895f53abd4301bfaff407fa09dea8ae7a924",
    native:
      "wormhole1466nf3zuxpya8q9emxukd7vftaf6h4psr0a07srl5zw74zh84yjq4lyjmh",
  },
  sequence: "51994",
  vaa: { raw: btoa("fake-sui-vaa-bytes"), guardianSetIndex: 6 },
  content: {
    payload: {
      payloadType: 1,
      amount: "1430080000",
      tokenAddress:
        "0x9258181f5ceac8dbffb7030890243caed69a9599d2886d957a9cb7656af3bdb3",
      tokenChain: 21,
      toAddress:
        "0xf2433e78acfee6ef5871f79bcb286be32ddd70b4bfe3368ac1f34c5b68b61bb0",
      toChain: 21,
      fee: "0",
    },
    standarizedProperties: {
      appIds: ["PORTAL_TOKEN_BRIDGE"],
      fromChain: 3104,
      fromAddress: "",
      toChain: 21,
      toAddress:
        "0xf2433e78acfee6ef5871f79bcb286be32ddd70b4bfe3368ac1f34c5b68b61bb0",
      tokenChain: 21,
      tokenAddress:
        "0x9258181f5ceac8dbffb7030890243caed69a9599d2886d957a9cb7656af3bdb3",
      amount: "1430080000",
      fee: "0",
    },
  },
  sourceChain: {
    chainId: 3104,
    timestamp: "2026-05-07T03:09:53Z",
    transaction: {
      txHash:
        "0x6fd35ac0a9cf306fcf76c3d18d201aa5a152082caf0e58a6af47c07716953390",
    },
    from: "",
    status: "confirmed",
  },
  targetChain: {
    chainId: 21,
    timestamp: "2026-05-07T21:29:11Z",
    transaction: {
      txHash: "6JagZJ2r2R5tCnXxdsoNirQgkK9fYXK2Avp4oqQoioFY",
    },
    status: "completed",
  },
  data: {
    symbol: "SUI",
    tokenAmount: "14.3008",
    usdAmount: "13.87659536",
  },
};

const OSMOSIS_HASH =
  "76E201188AADA09CB977FD72626C857FB12253D86608B7E3E9F17F434818BED4";
const WORMCHAIN_HASH =
  "6FD35AC0A9CF306FCF76C3D18D201AA5A152082CAF0E58A6AF47C07716953390";

describe("lookupOsmosisIbcPacket", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("extracts the gateway packet sequence + memo from the first LCD that responds", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => OSMOSIS_TX_EVENTS_FIXTURE,
    });

    const packet = await lookupOsmosisIbcPacket(OSMOSIS_HASH, [
      "https://lcd-a.example",
    ]);
    expect(packet).toEqual({
      sequence: "43411",
      srcChannel: "channel-2186",
      dstChannel: "channel-3",
      destinationChain: 21,
      recipientBase64: "8kM+eKz+5u9Ycfebyyhr4y3dcLS/4zaKwfNMW2i2G7A=",
    });
  });

  it("falls back to the next LCD on non-200 responses", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => OSMOSIS_TX_EVENTS_FIXTURE,
      });

    const packet = await lookupOsmosisIbcPacket(OSMOSIS_HASH, [
      "https://lcd-a.example",
      "https://lcd-b.example",
    ]);
    expect(packet?.sequence).toBe("43411");
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it("throws a provider-outage error when every LCD returns 5xx", async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 });

    await expect(
      lookupOsmosisIbcPacket(OSMOSIS_HASH, [
        "https://lcd-a.example",
        "https://lcd-b.example",
      ])
    ).rejects.toThrow(/Could not fetch Osmosis tx/);
  });

  it("throws a tx-not-found error when every LCD returns 404", async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404 });

    await expect(
      lookupOsmosisIbcPacket(OSMOSIS_HASH, [
        "https://lcd-a.example",
        "https://lcd-b.example",
      ])
    ).rejects.toThrow(/Osmosis transaction not found/);
  });

  it("returns null when the tx exists but has no Wormhole gateway send_packet", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        tx_response: {
          events: [
            {
              type: "send_packet",
              attributes: [
                { key: "packet_sequence", value: "1" },
                // A different IBC channel, not the Wormhole gateway. We must
                // not silently follow this packet to wormchain.
                { key: "packet_src_channel", value: "channel-0" },
                { key: "packet_dst_channel", value: "channel-141" },
              ],
            },
          ],
        },
      }),
    });

    const packet = await lookupOsmosisIbcPacket(OSMOSIS_HASH, [
      "https://lcd-a.example",
    ]);
    expect(packet).toBeNull();
  });
});

describe("findWormchainRecvTx", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("URL-encodes the Tendermint query and returns the first match hash", async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        result: { txs: [{ hash: WORMCHAIN_HASH }], total_count: "1" },
      }),
    });
    global.fetch = fetchMock;

    const hash = await findWormchainRecvTx({
      sequence: "43411",
      srcChannel: "channel-2186",
      wormchainRpcs: ["https://wormchain-rpc.example"],
    });
    expect(hash).toBe(WORMCHAIN_HASH);
    const calledUrl = fetchMock.mock.calls[0][0] as string;
    expect(calledUrl).toContain(
      "https://wormchain-rpc.example/tx_search?query="
    );
    // The quoted query value should be URL-encoded (quote -> %22, etc.)
    expect(decodeURIComponent(calledUrl.split("query=")[1])).toBe(
      `"recv_packet.packet_sequence='43411' AND recv_packet.packet_src_channel='channel-2186'"`
    );
  });

  it("returns null when wormchain has not received the packet yet", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ result: { txs: [], total_count: "0" } }),
    });

    const hash = await findWormchainRecvTx({
      sequence: "99999",
      srcChannel: "channel-2186",
    });
    expect(hash).toBeNull();
  });

  it("falls back to the next Wormchain RPC on a non-200 response", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ result: { txs: [{ hash: WORMCHAIN_HASH }] } }),
      });
    global.fetch = fetchMock;

    const hash = await findWormchainRecvTx({
      sequence: "43411",
      srcChannel: "channel-2186",
      wormchainRpcs: [
        "https://wormchain-rpc-a.example",
        "https://wormchain-rpc-b.example",
      ],
    });
    expect(hash).toBe(WORMCHAIN_HASH);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws when every Wormchain RPC is down", async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 });

    await expect(
      findWormchainRecvTx({
        sequence: "1",
        srcChannel: "channel-2186",
        wormchainRpcs: [
          "https://wormchain-rpc-a.example",
          "https://wormchain-rpc-b.example",
        ],
      })
    ).rejects.toThrow(/Could not query Wormchain RPC/);
  });

  it("keeps asking after an empty result, so a pruned node can't fake a miss", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ result: { txs: [], total_count: "0" } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ result: { txs: [{ hash: WORMCHAIN_HASH }] } }),
      });
    global.fetch = fetchMock;

    const hash = await findWormchainRecvTx({
      sequence: "43411",
      srcChannel: "channel-2186",
      wormchainRpcs: [
        "https://wormchain-rpc-pruned.example",
        "https://wormchain-rpc-healthy.example",
      ],
    });
    expect(hash).toBe(WORMCHAIN_HASH);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("checkOsmosisPacketFate", () => {
  const originalFetch = global.fetch;
  const LCDS = ["https://lcd.example"];

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("reports in_flight while the packet commitment is still live", async () => {
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ commitment: "Y29tbWl0bWVudA==" }),
    });

    await expect(
      checkOsmosisPacketFate({
        sequence: "43411",
        srcChannel: "channel-2186",
        lcds: LCDS,
      })
    ).resolves.toEqual({ status: "in_flight" });
  });

  it("reports timed_out with the refund tx once the commitment is cleared", async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          tx_responses: [
            { txhash: "TIMEOUTHASH", timestamp: "2026-08-09T17:21:51Z" },
          ],
        }),
      });
    global.fetch = fetchMock;

    await expect(
      checkOsmosisPacketFate({
        sequence: "43411",
        srcChannel: "channel-2186",
        lcds: LCDS,
      })
    ).resolves.toEqual({
      status: "timed_out",
      txHash: "TIMEOUTHASH",
      timestamp: "2026-08-09T17:21:51Z",
    });

    expect(decodeURIComponent(fetchMock.mock.calls[1][0] as string)).toContain(
      "timeout_packet.packet_sequence='43411' AND timeout_packet.packet_src_channel='channel-2186'"
    );
  });

  it("reports acknowledged when the commitment cleared without a timeout", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ tx_responses: [] }),
      });

    await expect(
      checkOsmosisPacketFate({
        sequence: "43411",
        srcChannel: "channel-2186",
        lcds: LCDS,
      })
    ).resolves.toEqual({ status: "acknowledged" });
  });

  it("keeps asking after an empty timeout search, so a pruned LCD can't fake an ack", async () => {
    const fetchMock = jest
      .fn()
      // Pruned LCD: commitment gone, but it cannot see the timeout tx.
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ tx_responses: [] }),
      })
      // Healthy LCD: the refund is right there.
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          tx_responses: [
            { txhash: "TIMEOUTHASH", timestamp: "2026-08-09T17:21:51Z" },
          ],
        }),
      });
    global.fetch = fetchMock;

    await expect(
      checkOsmosisPacketFate({
        sequence: "43411",
        srcChannel: "channel-2186",
        lcds: ["https://lcd-pruned.example", "https://lcd-healthy.example"],
      })
    ).resolves.toEqual({
      status: "timed_out",
      txHash: "TIMEOUTHASH",
      timestamp: "2026-08-09T17:21:51Z",
    });
  });

  it("degrades to unknown rather than throwing when every LCD fails", async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 });

    await expect(
      checkOsmosisPacketFate({
        sequence: "43411",
        srcChannel: "channel-2186",
        lcds: ["https://lcd-a.example", "https://lcd-b.example"],
      })
    ).resolves.toEqual({ status: "unknown" });
  });
});

describe("resolveOperation", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("returns the operation directly when Wormholescan indexes the user-supplied hash", async () => {
    mockedApiClient.mockResolvedValueOnce({
      operations: [OPERATION_SUI_COMPLETED],
    });
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy;

    const resolved = await resolveOperation(WORMCHAIN_HASH);
    expect(resolved).toEqual({
      operation: OPERATION_SUI_COMPLETED,
      resolvedTxHash: WORMCHAIN_HASH,
      derivedFromOsmosis: false,
    });
    // No fallback chain hit when Wormholescan already has the operation.
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mockedApiClient).toHaveBeenCalledTimes(1);
  });

  it("falls back to Osmosis LCD -> wormchain RPC when Wormholescan does not index the hash", async () => {
    // 1st call (direct lookup): empty result
    // 2nd call (after wormchain resolution): the operation
    mockedApiClient
      .mockResolvedValueOnce({ operations: [] })
      .mockResolvedValueOnce({ operations: [OPERATION_SUI_COMPLETED] });

    global.fetch = jest
      .fn()
      // Osmosis LCD
      .mockResolvedValueOnce({
        ok: true,
        json: async () => OSMOSIS_TX_EVENTS_FIXTURE,
      })
      // Wormchain tx_search
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          result: { txs: [{ hash: WORMCHAIN_HASH }] },
        }),
      });

    const resolved = await resolveOperation(OSMOSIS_HASH);
    expect(resolved.operation).toEqual(OPERATION_SUI_COMPLETED);
    expect(resolved.resolvedTxHash).toBe(WORMCHAIN_HASH);
    expect(resolved.derivedFromOsmosis).toBe(true);
    expect(mockedApiClient).toHaveBeenCalledTimes(2);
  });

  it("throws a guardian-pending error when wormchain has the recv but Wormholescan has no VAA yet", async () => {
    mockedApiClient
      .mockResolvedValueOnce({ operations: [] })
      .mockResolvedValueOnce({ operations: [] });

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => OSMOSIS_TX_EVENTS_FIXTURE,
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ result: { txs: [{ hash: WORMCHAIN_HASH }] } }),
      });

    await expect(resolveOperation(OSMOSIS_HASH)).rejects.toThrow(
      /guardians may still be signing/i
    );
  });

  it("throws when wormchain has not received the packet yet (pending relay)", async () => {
    mockedApiClient.mockResolvedValueOnce({ operations: [] });

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => OSMOSIS_TX_EVENTS_FIXTURE,
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ result: { txs: [] } }),
      });

    await expect(resolveOperation(OSMOSIS_HASH)).rejects.toThrow(
      /has not been relayed yet/i
    );
  });

  // Every Wormchain RPC agrees there is no receive and the packet commitment
  // is gone; only the timeout search separates a refund from an ack. Routed by
  // URL rather than call order so these tests do not silently break when a
  // provider is added to `OSMOSIS_LCDS` or `WORMCHAIN_RPCS`.
  const mockNoWormchainReceive = (timeoutTxs: unknown[]) =>
    jest.fn(async (url: string) => {
      if (url.includes("/tx_search")) {
        return { ok: true, json: async () => ({ result: { txs: [] } }) };
      }
      if (url.includes("/packet_commitments/")) {
        return { ok: false, status: 404 };
      }
      if (url.includes("/txs?query=")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ tx_responses: timeoutTxs }),
        };
      }
      // Osmosis tx lookup by hash.
      return { ok: true, json: async () => OSMOSIS_TX_EVENTS_FIXTURE };
    }) as unknown as typeof fetch;

  const REFUND_TX =
    "9488C16915D31303460B949B62B3FF8483136EED3C2E1ED059E88A88D561A218";

  // Regression for the real support case: a transfer that was never relayed
  // timed out and was refunded on 2026-08-09 by tx 9488C169…, and the widget
  // told the user to wait a minute for a packet that no longer existed. The
  // send packet is the shared fixture's (sequence 43411) rather than the
  // incident's 43579 — the refund tx is the part that reproduces the bug.
  it("explains the refund instead of telling the user to wait when the packet timed out", async () => {
    mockedApiClient.mockResolvedValueOnce({ operations: [] });

    global.fetch = mockNoWormchainReceive([
      { txhash: REFUND_TX, timestamp: "2026-08-09T17:21:51Z" },
    ]);

    const error = await resolveOperation(OSMOSIS_HASH).catch((e) => e);
    expect(error.message).toMatch(/timed out/i);
    expect(error.message).toMatch(/refunded/i);
    expect(error.message).toContain("9488C169");
    expect(error.message).not.toMatch(/try again in a minute/i);

    // Comes from the translation catalogue, not a hardcoded literal, so the
    // message is localized like the rest of the widget.
    expect(error.message).toBe(
      t("transfer.wormholeRedeem.packetTimedOutRefunded", {
        date: new Date("2026-08-09T17:21:51Z").toLocaleDateString(undefined, {
          year: "numeric",
          month: "long",
          day: "numeric",
        }),
        txHash: REFUND_TX,
      })
    );
  });

  it("drops the date rather than printing 'Invalid Date' when the LCD timestamp is junk", async () => {
    mockedApiClient.mockResolvedValueOnce({ operations: [] });

    global.fetch = mockNoWormchainReceive([
      { txhash: REFUND_TX, timestamp: "not a date" },
    ]);

    const error = await resolveOperation(OSMOSIS_HASH).catch((e) => e);
    expect(error.message).not.toMatch(/invalid date/i);
    expect(error.message).toBe(
      t("transfer.wormholeRedeem.packetTimedOutRefundedNoDate", {
        txHash: REFUND_TX,
      })
    );
  });

  it("points at Wormholescan when Osmosis acked a receive we cannot locate", async () => {
    mockedApiClient.mockResolvedValueOnce({ operations: [] });

    global.fetch = mockNoWormchainReceive([]);

    await expect(resolveOperation(OSMOSIS_HASH)).rejects.toThrow(
      /received on Wormchain, but the receive transaction could not be located/i
    );
  });

  it("rejects non-Cosmos-format hashes with the user-facing 'not found' message", async () => {
    mockedApiClient.mockResolvedValueOnce({ operations: [] });

    await expect(
      resolveOperation("not-a-cosmos-hash-just-some-garbage-input")
    ).rejects.toThrow(/Transaction not found/);
  });

  it("surfaces both possibilities when a 64-byte hex hash is on neither Wormholescan nor any Osmosis LCD", async () => {
    // The hash format alone can't disambiguate: it could be a wrong
    // Osmosis hash, or a valid Wormchain receive that Wormholescan
    // simply hasn't indexed yet. The error must say so.
    mockedApiClient.mockResolvedValueOnce({ operations: [] });
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404 });

    await expect(resolveOperation(OSMOSIS_HASH)).rejects.toThrow(
      /Wormchain receive hash/i
    );
  });
});

// Fixtures: a Wormchain-emitter operation with no VAA yet. Mirrors the
// shape of `/api/v1/operations` while the chain governor is holding the
// VAA (i.e. before `vaa.raw` is populated).
const OPERATION_WITHOUT_VAA = {
  ...OPERATION_SUI_COMPLETED,
  vaa: { raw: "", guardianSetIndex: 0 },
  targetChain: undefined,
} as const;

describe("fetchGovernorDelay", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("returns null when the operation already has a signed VAA", async () => {
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy;

    const result = await fetchGovernorDelay(OPERATION_SUI_COMPLETED as any);

    expect(result).toBeNull();
    // Skipping the governor lookups entirely keeps the happy path snappy.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns kind=enqueued with releaseTime when the VAA is in the chain's queue", async () => {
    const RELEASE_TIME = 1779540976; // matches enqueued_vaas.releaseTime

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ isEnqueued: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          data: [
            {
              sequence: "51994",
              emitterAddress:
                "0xaeb534c45c3049d380b9d9b966f9895f53abd4301bfaff407fa09dea8ae7a924",
              chainId: 3104,
              releaseTime: RELEASE_TIME,
              txHash: "0xabc",
            },
          ],
        }),
      });

    const result = await fetchGovernorDelay(OPERATION_WITHOUT_VAA as any);

    expect(result).toEqual({
      kind: "enqueued",
      releaseTime: RELEASE_TIME,
      usdAmount: Number(OPERATION_SUI_COMPLETED.data.usdAmount),
    });
  });

  it("still returns kind=enqueued (without releaseTime) when the row isn't in the enqueued list yet", async () => {
    // Wormholescan occasionally returns `isEnqueued: true` slightly
    // before the enqueued list endpoint catches up. We must still show
    // the badge — just without a countdown — rather than suppressing it.
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ isEnqueued: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [] }),
      });

    const result = await fetchGovernorDelay(OPERATION_WITHOUT_VAA as any);

    expect(result?.kind).toBe("enqueued");
    expect(result?.releaseTime).toBeUndefined();
  });

  it("returns kind=likely-enqueued when the transfer value exceeds the best guardian's headroom", async () => {
    // is_vaa_enqueued is `false` (propagation window). Fall back to
    // comparing the transfer's USD value against the chain's
    // max-available notional.
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ isEnqueued: false }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { availableNotional: 10 } }),
      });

    const usdAmount = Number(OPERATION_SUI_COMPLETED.data.usdAmount);
    const result = await fetchGovernorDelay(OPERATION_WITHOUT_VAA as any);

    expect(result).toEqual({
      kind: "likely-enqueued",
      availableNotional: 10,
      usdAmount,
    });
  });

  it("returns null when the transfer fits within the available headroom", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ isEnqueued: false }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: { availableNotional: 1_000_000 } }),
      });

    const result = await fetchGovernorDelay(OPERATION_WITHOUT_VAA as any);

    expect(result).toBeNull();
  });

  it("returns null when the governor endpoints all fail", async () => {
    // Governor lookups are best-effort. A flaky guardian endpoint must
    // never block the user from at least seeing the existing
    // "VAA not yet available" error.
    global.fetch = jest.fn().mockRejectedValue(new Error("Network error"));

    const result = await fetchGovernorDelay(OPERATION_WITHOUT_VAA as any);

    expect(result).toBeNull();
  });

  it("returns null when usdAmount is not a finite number", async () => {
    // Wormholescan occasionally returns a non-numeric placeholder for
    // transfers the notional pricing service hasn't scored yet. Without
    // a number we can't render the badge meaningfully, so we bail
    // before even hitting the governor endpoints to avoid spurious
    // "$NaN" copy.
    const op = {
      ...OPERATION_WITHOUT_VAA,
      data: { ...OPERATION_WITHOUT_VAA.data, usdAmount: "n/a" },
    };
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy;

    const result = await fetchGovernorDelay(op as any);

    expect(result).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("WormholeRedeem governor_delayed render guard", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("does not mount a redeem panel for a Sui-destination op held by the governor", async () => {
    // resolveOperation: direct Wormholescan hit returns a VAA-less,
    // Sui-destination operation.
    mockedApiClient.mockResolvedValueOnce({
      operations: [OPERATION_WITHOUT_VAA],
    });
    // fetchGovernorDelay: the VAA is enqueued in the chain governor.
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ isEnqueued: true }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ data: [] }),
      });

    renderWithI18n(<WormholeRedeem />);

    fireEvent.change(
      screen.getByPlaceholderText("Osmosis transaction hash..."),
      { target: { value: WORMCHAIN_HASH } }
    );
    fireEvent.click(screen.getByText("Lookup"));

    // The governor delay badge renders for the queued transfer.
    expect(await screen.findByText("Daily limit exceeded")).toBeInTheDocument();

    // The Sui redeem panel must NOT mount: governor_delayed leaves
    // `operation.vaa.raw === ""`, and the panel would otherwise invite the
    // user to redeem an empty VAA. Both the native Sui panel and its
    // generic Wormholescan fallback advertise "VAA is signed and ready",
    // so its absence proves neither rendered.
    expect(
      screen.queryByText(/VAA is signed and ready/i)
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Redeem on Sui")).not.toBeInTheDocument();
  });
});

describe("WormholeRedeem guardian_set_expired render guard", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("explains the expiry and withholds the Sui redeem button", async () => {
    mockedApiClient.mockResolvedValueOnce({
      operations: [
        {
          ...OPERATION_SUI_COMPLETED,
          vaa: { raw: btoa("set-4-vaa"), guardianSetIndex: 4 },
          targetChain: undefined,
        },
      ],
    });
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ guardianSet: { index: 7 } }),
    })) as unknown as typeof fetch;
    mockReadContract.mockResolvedValue({ expirationTime: 1_772_728_559 });

    renderWithI18n(<WormholeRedeem />);

    fireEvent.change(
      screen.getByPlaceholderText("Osmosis transaction hash..."),
      { target: { value: WORMCHAIN_HASH } }
    );
    fireEvent.click(screen.getByText("Lookup"));

    expect(
      await screen.findByText(/signed by Wormhole guardian set 4/)
    ).toBeInTheDocument();
    expect(screen.queryByText("Redeem on Sui")).not.toBeInTheDocument();
  });

  // Solana completes from the posted VAA account without re-checking
  // guardian expiry, so an expired set only blocks VAAs that were never
  // posted.
  describe("for a Solana destination", () => {
    const lookUpExpiredSolanaTransfer = async (
      postedVaaResponse: () => Promise<unknown>
    ) => {
      mockedApiClient.mockResolvedValueOnce({
        operations: [
          makeOperation({
            vaa: { raw: btoa("set-4-vaa"), guardianSetIndex: 4 },
          }),
        ],
      });
      const solanaResponses = [
        // Claim PDA: not redeemed yet.
        async () => ({
          ok: true,
          json: async () => ({ result: { value: null } }),
        }),
        postedVaaResponse,
      ];
      global.fetch = jest.fn(async (url: string) =>
        url.includes("/guardianset/current")
          ? { ok: true, json: async () => ({ guardianSet: { index: 7 } }) }
          : solanaResponses.shift()!()
      ) as unknown as typeof fetch;
      mockReadContract.mockResolvedValue({ expirationTime: 1_772_728_559 });

      renderWithI18n(<WormholeRedeem />);
      fireEvent.change(
        screen.getByPlaceholderText("Osmosis transaction hash..."),
        { target: { value: WORMCHAIN_HASH } }
      );
      fireEvent.click(screen.getByText("Lookup"));
    };

    it("still offers the redeem when the VAA is already posted", async () => {
      await lookUpExpiredSolanaTransfer(async () => ({
        ok: true,
        json: async () => ({ result: { value: { data: ["AAAA", "base64"] } } }),
      }));

      expect(
        await screen.findByText(/VAA is signed and ready/)
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/signed by Wormhole guardian set 4/)
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(/couldn't confirm this transfer/)
      ).not.toBeInTheDocument();
    });

    it("explains the expiry when the VAA was never posted", async () => {
      await lookUpExpiredSolanaTransfer(async () => ({
        ok: true,
        json: async () => ({ result: { value: null } }),
      }));

      expect(
        await screen.findByText(/signed by Wormhole guardian set 4/)
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/VAA is signed and ready/)
      ).not.toBeInTheDocument();
    });

    it.each([
      ["errors", async () => ({ ok: false, status: 503 })],
      ["returns no result", async () => ({ ok: true, json: async () => ({}) })],
    ])(
      "fails open with a warning when the posted-VAA lookup %s",
      async (_, response) => {
        await lookUpExpiredSolanaTransfer(response);

        expect(
          await screen.findByText(/VAA is signed and ready/)
        ).toBeInTheDocument();
        expect(
          screen.getByText(/couldn't confirm this transfer/)
        ).toBeInTheDocument();
      }
    );
  });
});

const ETHEREUM_RECIPIENT = "0xC544A94905e4fc2d14B1f0ae356e9A99Ceb4Ee91";
const ETHEREUM_TOKEN_BRIDGE = "0x3ee18B2214AFF97000D974cf647E7C347E8fa585";
const SUI_TOKEN_ADDRESS =
  "0x9258181f5ceac8dbffb7030890243caed69a9599d2886d957a9cb7656af3bdb3";

// Shaped like the Osmosis -> Ethereum SUI transfer from a support ticket:
// Wormholescan's own redeem points at Portal, which can't find it.
const makeEthereumOperation = () =>
  makeOperation({
    emitterChain: 3104,
    vaa: { raw: btoa("eth-vaa"), guardianSetIndex: 7 },
    content: {
      payload: {
        payloadType: 1,
        amount: "107333000000",
        tokenAddress: SUI_TOKEN_ADDRESS,
        tokenChain: 21,
        toAddress:
          "0x000000000000000000000000c544a94905e4fc2d14b1f0ae356e9a99ceb4ee91",
        toChain: 2,
        fee: "0",
      },
      standarizedProperties: {
        appIds: ["PORTAL_TOKEN_BRIDGE"],
        fromChain: 3104,
        fromAddress: "",
        toChain: 2,
        toAddress: ETHEREUM_RECIPIENT,
        tokenChain: 21,
        tokenAddress: SUI_TOKEN_ADDRESS,
        amount: "107333000000",
        fee: "0",
      },
    },
    data: { symbol: "SUI", tokenAmount: "1073.33", usdAmount: "682.20" },
  });

describe("checkIfRedeemedOnEthereum", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("asks the Token Bridge whether the transfer is complete using the double-keccak VAA body digest", async () => {
    // 1-byte version + 4-byte guardianSetIndex + 1-byte sigCount (1) + 66-byte sig + body
    const body = Buffer.from("vaa-body");
    const vaaBytes = Buffer.concat([
      Buffer.from([1, 0, 0, 0, 7, 1]),
      Buffer.alloc(66, 0xaa),
      body,
    ]);
    const innerHash = new Uint8Array(32).fill(0x11);
    const outerHash = `0x${"22".repeat(32)}`;
    mockKeccak256.mockReturnValueOnce(innerHash).mockReturnValueOnce(outerHash);
    mockReadContract.mockResolvedValueOnce(true);

    const op = makeEthereumOperation();
    op.vaa.raw = vaaBytes.toString("base64");

    expect(await checkIfRedeemedOnEthereum(op as any)).toBe(true);
    expect(mockKeccak256).toHaveBeenNthCalledWith(
      1,
      new Uint8Array(body),
      "bytes"
    );
    expect(mockKeccak256).toHaveBeenNthCalledWith(2, innerHash);
    expect(mockReadContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: ETHEREUM_TOKEN_BRIDGE,
        functionName: "isTransferCompleted",
        args: [outerHash],
      })
    );
  });

  it("fails open as not redeemed when the Ethereum read fails", async () => {
    mockReadContract.mockRejectedValueOnce(new Error("rpc down"));

    expect(
      await checkIfRedeemedOnEthereum(makeEthereumOperation() as any)
    ).toBe(false);
  });
});

describe("WormholeRedeem Ethereum redeem", () => {
  const originalFetch = global.fetch;

  const lookUpEthereumTransfer = ({
    completed = false,
    operation = makeEthereumOperation(),
  }: {
    completed?: boolean;
    operation?: ReturnType<typeof makeEthereumOperation>;
  } = {}) => {
    mockedApiClient.mockResolvedValueOnce({
      operations: [operation],
    });
    // isTransferCompleted on the Token Bridge (skipped when Wormholescan
    // already reports targetChain.status === "completed").
    if (
      (operation as { targetChain?: { status?: string } }).targetChain
        ?.status !== "completed"
    ) {
      mockReadContract.mockResolvedValueOnce(completed);
    }
    // The VAA's guardian set is the current one.
    global.fetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({ guardianSet: { index: 7 } }),
    })) as unknown as typeof fetch;

    renderWithI18n(<WormholeRedeem />);
    fireEvent.change(
      screen.getByPlaceholderText("Osmosis transaction hash..."),
      { target: { value: WORMCHAIN_HASH } }
    );
    fireEvent.click(screen.getByText("Lookup"));
  };

  afterEach(() => {
    global.fetch = originalFetch;
    mockEvmAccount = {};
    jest.clearAllMocks();
  });

  it("opens the EVM wallet picker on Ethereum mainnet", async () => {
    lookUpEthereumTransfer();

    fireEvent.click(await screen.findByText("Connect Ethereum wallet"));

    expect(mockOnOpenWalletSelect).toHaveBeenCalledWith(
      expect.objectContaining({
        walletOptions: [{ walletType: "evm", chainId: 1 }],
      })
    );
    expect(
      screen.queryByText("Open on Wormholescan to redeem")
    ).not.toBeInTheDocument();
  });

  it("allows disconnecting the connected Ethereum wallet", async () => {
    mockEvmAccount = {
      address: ETHEREUM_RECIPIENT,
      chainId: 1,
      connector: { name: "MetaMask" },
    };

    lookUpEthereumTransfer();

    fireEvent.click(await screen.findByText("Disconnect"));

    expect(mockDisconnectEvmWallet).toHaveBeenCalledTimes(1);
  });

  it("switches to Ethereum, submits the VAA to the Token Bridge and confirms the redeem", async () => {
    mockEvmAccount = {
      address: "0x1111111111111111111111111111111111111111",
      chainId: 8453,
      connector: { name: "MetaMask" },
    };
    mockSendTransactionAsync.mockResolvedValueOnce("0xredeemhash");
    mockWaitForTransactionReceipt.mockResolvedValueOnce({ status: "success" });

    lookUpEthereumTransfer();

    // Any wallet can pay the gas, but the user should know the tokens
    // don't come to it.
    expect(
      await screen.findByText(/This wallet is not the recipient/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByText("Redeem on Ethereum"));

    expect(
      await screen.findByText(/Transfer redeemed on Ethereum/)
    ).toBeInTheDocument();
    expect(mockSwitchChainAsync).toHaveBeenCalledWith({ chainId: 1 });
    expect(mockEncodeFunctionData).toHaveBeenCalledWith(
      expect.objectContaining({
        functionName: "completeTransfer",
        args: [`0x${Buffer.from("eth-vaa").toString("hex")}`],
      })
    );
    expect(mockSendTransactionAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        to: ETHEREUM_TOKEN_BRIDGE,
        chainId: 1,
        data: "0xencoded",
      })
    );
    expect(screen.getByText("View on Etherscan")).toHaveAttribute(
      "href",
      "https://etherscan.io/tx/0xredeemhash"
    );
  });

  it("reports a reverted redeem and keeps the Etherscan link", async () => {
    mockEvmAccount = {
      address: ETHEREUM_RECIPIENT,
      chainId: 1,
      connector: { name: "MetaMask" },
    };
    mockSendTransactionAsync.mockResolvedValueOnce("0xredeemhash");
    mockWaitForTransactionReceipt.mockResolvedValueOnce({ status: "reverted" });

    lookUpEthereumTransfer();

    fireEvent.click(await screen.findByText("Redeem on Ethereum"));

    expect(
      await screen.findByText(/redeem transaction failed on Ethereum/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Redeem submitted to Ethereum/)
    ).toBeInTheDocument();
    expect(mockSwitchChainAsync).not.toHaveBeenCalled();
    expect(
      screen.queryByText(/This wallet is not the recipient/)
    ).not.toBeInTheDocument();
  });

  it("keeps the broadcast Etherscan link when receipt polling fails and a retry is rejected", async () => {
    mockEvmAccount = {
      address: ETHEREUM_RECIPIENT,
      chainId: 1,
      connector: { name: "MetaMask" },
    };
    mockSendTransactionAsync.mockResolvedValueOnce("0xfirsthash");
    mockWaitForTransactionReceipt.mockRejectedValueOnce(new Error("timeout"));

    lookUpEthereumTransfer();

    fireEvent.click(await screen.findByText("Redeem on Ethereum"));

    expect(
      await screen.findByText(/couldn't confirm the Ethereum transaction yet/)
    ).toBeInTheDocument();
    expect(screen.getByText("View on Etherscan")).toHaveAttribute(
      "href",
      "https://etherscan.io/tx/0xfirsthash"
    );

    const rejected = Object.assign(
      new Error("User rejected the request.\n\nDocs: https://viem.sh"),
      { shortMessage: "User rejected the request." }
    );
    mockSendTransactionAsync.mockRejectedValueOnce(rejected);

    fireEvent.click(screen.getByText("Redeem on Ethereum"));

    expect(
      await screen.findByText("User rejected the request.")
    ).toBeInTheDocument();
    expect(screen.getByText("View on Etherscan")).toHaveAttribute(
      "href",
      "https://etherscan.io/tx/0xfirsthash"
    );
  });

  it("does not report success when a pending Ethereum redeem is cancelled in the wallet", async () => {
    mockEvmAccount = {
      address: ETHEREUM_RECIPIENT,
      chainId: 1,
      connector: { name: "MetaMask" },
    };
    mockSendTransactionAsync.mockResolvedValueOnce("0xoriginalhash");
    mockWaitForTransactionReceipt.mockImplementationOnce(
      async ({
        onReplaced,
      }: {
        onReplaced?: (info: {
          reason: "cancelled" | "replaced" | "repriced";
          transaction: { hash: string };
        }) => void;
      }) => {
        onReplaced?.({
          reason: "cancelled",
          transaction: { hash: "0xcancelhash" },
        });
        return { status: "success" };
      }
    );

    lookUpEthereumTransfer();

    fireEvent.click(await screen.findByText("Redeem on Ethereum"));

    expect(
      await screen.findByText(/redeem transaction was cancelled in your wallet/)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Transfer redeemed on Ethereum/)
    ).not.toBeInTheDocument();
    expect(screen.queryByText("View on Etherscan")).not.toBeInTheDocument();
  });

  it("updates the Etherscan link when a pending Ethereum redeem is sped up (repriced)", async () => {
    mockEvmAccount = {
      address: ETHEREUM_RECIPIENT,
      chainId: 1,
      connector: { name: "MetaMask" },
    };
    mockSendTransactionAsync.mockResolvedValueOnce("0xoriginalhash");
    mockWaitForTransactionReceipt.mockImplementationOnce(
      async ({
        onReplaced,
      }: {
        onReplaced?: (info: {
          reason: "cancelled" | "replaced" | "repriced";
          transaction: { hash: string };
        }) => void;
      }) => {
        onReplaced?.({
          reason: "repriced",
          transaction: { hash: "0xspeduphash" },
        });
        return { status: "success" };
      }
    );

    lookUpEthereumTransfer();

    fireEvent.click(await screen.findByText("Redeem on Ethereum"));

    expect(
      await screen.findByText(/Transfer redeemed on Ethereum/)
    ).toBeInTheDocument();
    expect(screen.getByText("View on Etherscan")).toHaveAttribute(
      "href",
      "https://etherscan.io/tx/0xspeduphash"
    );
  });

  it("verifies bridge completion before reporting success on a changed-call replacement", async () => {
    mockEvmAccount = {
      address: ETHEREUM_RECIPIENT,
      chainId: 1,
      connector: { name: "MetaMask" },
    };
    mockSendTransactionAsync.mockResolvedValueOnce("0xoriginalhash");
    mockWaitForTransactionReceipt.mockImplementationOnce(
      async ({
        onReplaced,
      }: {
        onReplaced?: (info: {
          reason: "cancelled" | "replaced" | "repriced";
          transaction: { hash: string };
        }) => void;
      }) => {
        onReplaced?.({
          reason: "replaced",
          transaction: { hash: "0xreplacedhash" },
        });
        return { status: "success" };
      }
    );

    lookUpEthereumTransfer();
    // Second readContract call is checkIfRedeemedOnEthereum after replacement.
    mockReadContract.mockResolvedValueOnce(false);

    fireEvent.click(await screen.findByText("Redeem on Ethereum"));

    expect(
      await screen.findByText(/couldn't confirm the Ethereum transaction yet/)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Transfer redeemed on Ethereum/)
    ).not.toBeInTheDocument();
    expect(screen.getByText("View on Etherscan")).toHaveAttribute(
      "href",
      "https://etherscan.io/tx/0xreplacedhash"
    );
  });

  it("reports success on a changed-call replacement when the Token Bridge confirms completion", async () => {
    mockEvmAccount = {
      address: ETHEREUM_RECIPIENT,
      chainId: 1,
      connector: { name: "MetaMask" },
    };
    mockSendTransactionAsync.mockResolvedValueOnce("0xoriginalhash");
    mockWaitForTransactionReceipt.mockImplementationOnce(
      async ({
        onReplaced,
      }: {
        onReplaced?: (info: {
          reason: "cancelled" | "replaced" | "repriced";
          transaction: { hash: string };
        }) => void;
      }) => {
        onReplaced?.({
          reason: "replaced",
          transaction: { hash: "0xreplacedhash" },
        });
        return { status: "success" };
      }
    );

    lookUpEthereumTransfer();
    mockReadContract.mockResolvedValueOnce(true);

    fireEvent.click(await screen.findByText("Redeem on Ethereum"));

    expect(
      await screen.findByText(/Transfer redeemed on Ethereum/)
    ).toBeInTheDocument();
    expect(screen.getByText("View on Etherscan")).toHaveAttribute(
      "href",
      "https://etherscan.io/tx/0xreplacedhash"
    );
  });

  it("falls back to err.message when shortMessage is empty", async () => {
    mockEvmAccount = {
      address: ETHEREUM_RECIPIENT,
      chainId: 1,
      connector: { name: "MetaMask" },
    };
    const emptyShort = Object.assign(new Error("RPC error occurred"), {
      shortMessage: "",
    });
    mockSendTransactionAsync.mockRejectedValueOnce(emptyShort);

    lookUpEthereumTransfer();

    fireEvent.click(await screen.findByText("Redeem on Ethereum"));

    expect(await screen.findByText("RPC error occurred")).toBeInTheDocument();
  });

  it("falls back to the Wormholescan panel for Ethereum payload type 3 transfers", async () => {
    const base = makeEthereumOperation();
    const payloadType3Op = {
      ...base,
      content: {
        ...base.content,
        payload: { ...base.content.payload, payloadType: 3 },
      },
    };

    lookUpEthereumTransfer({ operation: payloadType3Op });

    expect(
      await screen.findByText("Open on Wormholescan to redeem")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Connect Ethereum wallet")
    ).not.toBeInTheDocument();
  });

  it("reports a transfer the Token Bridge already completed", async () => {
    lookUpEthereumTransfer({ completed: true });

    expect(
      await screen.findByText(/already been redeemed on Ethereum/)
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Connect Ethereum wallet")
    ).not.toBeInTheDocument();
  });

  it("links to Etherscan when Wormholescan reports a completed Ethereum target tx", async () => {
    const completedOp = {
      ...makeEthereumOperation(),
      targetChain: {
        chainId: 2,
        timestamp: "2026-05-07T21:29:11Z",
        transaction: { txHash: "0xcompletedethhash" },
        status: "completed",
      },
    };

    lookUpEthereumTransfer({ operation: completedOp });

    expect(
      await screen.findByText(/already been redeemed on Ethereum/)
    ).toBeInTheDocument();
    expect(screen.getByText("View on Etherscan")).toHaveAttribute(
      "href",
      "https://etherscan.io/tx/0xcompletedethhash"
    );
  });
});

describe("checkGuardianSet", () => {
  const originalFetch = global.fetch;
  const now = Math.floor(Date.now() / 1000);
  const currentSet = (index: number) =>
    jest.fn(async () => ({
      ok: true,
      json: async () => ({ guardianSet: { index } }),
    })) as unknown as typeof fetch;
  const signedBy = (guardianSetIndex: number) =>
    makeOperation({ vaa: { raw: "vaa", guardianSetIndex } }) as any;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("is valid without an Ethereum read when the VAA uses the current set", async () => {
    global.fetch = currentSet(7);

    expect(await checkGuardianSet(signedBy(7))).toBe("valid");
    expect(mockReadContract).not.toHaveBeenCalled();
  });

  it("is expired when an older set expired well past the margin", async () => {
    global.fetch = currentSet(7);
    mockReadContract.mockResolvedValue({ expirationTime: now - 30 * 86400 });

    expect(await checkGuardianSet(signedBy(4))).toBe("expired");
    expect(mockReadContract).toHaveBeenCalledWith(
      expect.objectContaining({ functionName: "getGuardianSet", args: [4] })
    );
  });

  it("is still valid while an older set is inside its grace period", async () => {
    global.fetch = currentSet(7);
    mockReadContract.mockResolvedValue({ expirationTime: now + 3600 });

    expect(await checkGuardianSet(signedBy(6))).toBe("valid");
  });

  it("fails open as unknown when the set expired only just now", async () => {
    global.fetch = currentSet(7);
    mockReadContract.mockResolvedValue({ expirationTime: now - 3600 });

    expect(await checkGuardianSet(signedBy(6))).toBe("unknown");
  });

  it("fails open as unknown when Wormholescan is unreachable", async () => {
    global.fetch = jest.fn(async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;

    expect(await checkGuardianSet(signedBy(4))).toBe("unknown");
  });
});

describe("formatGovernorReleaseCountdown", () => {
  it("renders hours + minutes for long waits", () => {
    const now = 1_000_000_000_000;
    const releaseTime = Math.floor(now / 1000) + 3 * 3600 + 25 * 60;
    expect(formatGovernorReleaseCountdown(t, releaseTime, now)).toBe(
      "Releases in 3h 25m"
    );
  });

  it("renders minutes only when less than an hour remains", () => {
    const now = 1_000_000_000_000;
    const releaseTime = Math.floor(now / 1000) + 7 * 60;
    expect(formatGovernorReleaseCountdown(t, releaseTime, now)).toBe(
      "Releases in 7m"
    );
  });

  it("renders 'Releases shortly' for the last minute", () => {
    const now = 1_000_000_000_000;
    const releaseTime = Math.floor(now / 1000) + 30;
    expect(formatGovernorReleaseCountdown(t, releaseTime, now)).toBe(
      "Releases shortly"
    );
  });

  it("falls back to the generic 24h string when releaseTime is missing", () => {
    expect(formatGovernorReleaseCountdown(t, undefined)).toBe("Up to 24 hours");
  });
});
