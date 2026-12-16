import { NativeEVMTokenConstantAddress } from "@osmosis-labs/utils";
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  createPublicClient,
  HttpRequestError,
  TimeoutError,
} from "viem";

import { getEvmBalance, getEvmBalances } from "../ethereum";

// Mock viem
jest.mock("viem", () => {
  const originalModule = jest.requireActual("viem");

  return {
    ...originalModule,
    createPublicClient: jest.fn(),
    http: jest.fn().mockImplementation((url) => ({ url })),
  };
});

// Mock EthereumChainInfo
jest.mock("@osmosis-labs/utils", () => {
  const originalModule = jest.requireActual("@osmosis-labs/utils");

  return {
    ...originalModule,
    EthereumChainInfo: [
      {
        id: 1,
        name: "Ethereum",
        contracts: { multicall3: { address: "0x123" } },
        rpcUrls: {
          default: {
            http: [
              "https://test-rpc-1.com",
              "https://test-rpc-2.com",
              "https://test-rpc-3.com",
            ],
          },
        },
      },
    ],
    NativeEVMTokenConstantAddress: "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE",
  };
});

describe("getEvmBalance", () => {
  // Reset mocks before each test
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should throw an error if chain is not found", async () => {
    await expect(
      getEvmBalance({
        address: "0x123",
        userAddress: "0x456",
        chainId: 999999, // Non-existent chain ID
      })
    ).rejects.toThrow("Chain with id 999999 not found");
  });

  it("should cycle through RPC URLs if the first one fails", async () => {
    // Mock client for first RPC URL (fails)
    const mockClientFail = {
      getBalance: jest.fn().mockRejectedValue(new Error("Connection failed")),
      readContract: jest.fn().mockRejectedValue(new Error("Connection failed")),
    };

    // Mock client for second RPC URL (succeeds)
    const mockClientSuccess = {
      getBalance: jest.fn().mockResolvedValue(BigInt(100)),
      readContract: jest.fn().mockResolvedValue(BigInt(100)),
    };

    // Setup the mock to return different clients based on the URL
    (createPublicClient as jest.Mock).mockImplementation(({ transport }) => {
      if (transport.url === "https://test-rpc-1.com") {
        return mockClientFail;
      } else {
        return mockClientSuccess;
      }
    });

    // Test with native token
    const nativeBalance = await getEvmBalance({
      address: NativeEVMTokenConstantAddress,
      userAddress: "0x123",
      chainId: 1,
    });

    expect(nativeBalance).toEqual(BigInt(100));
    expect(createPublicClient).toHaveBeenCalledTimes(2);
    expect(mockClientFail.getBalance).toHaveBeenCalledTimes(1);
    expect(mockClientSuccess.getBalance).toHaveBeenCalledTimes(1);

    // Reset mocks
    jest.clearAllMocks();

    // Test with ERC20 token
    const erc20Balance = await getEvmBalance({
      address: "0xTokenAddress",
      userAddress: "0x123",
      chainId: 1,
    });

    expect(erc20Balance).toEqual(BigInt(100));
    expect(createPublicClient).toHaveBeenCalledTimes(2);
    expect(mockClientFail.readContract).toHaveBeenCalledTimes(1);
    expect(mockClientSuccess.readContract).toHaveBeenCalledTimes(1);
  });

  it("returns zero without trying other RPCs when the token has no contract", async () => {
    // viem's readContract wraps the zero-data answer in an execution error
    const noContract = new BaseError("balanceOf failed", {
      cause: new ContractFunctionZeroDataError({ functionName: "balanceOf" }),
    });
    const mockClient = {
      getBalance: jest.fn(),
      readContract: jest.fn().mockRejectedValue(noContract),
    };
    (createPublicClient as jest.Mock).mockReturnValue(mockClient);

    const balance = await getEvmBalance({
      address: "0xTokenAddress",
      userAddress: "0x123",
      chainId: 1,
    });

    expect(balance).toEqual(BigInt(0));
    expect(mockClient.readContract).toHaveBeenCalledTimes(1);
  });

  it("tries the next RPC when one answers with a -32603 internal error", async () => {
    // viem reports -32603 ("header not found", backend timeouts) as a revert
    const internalError = new BaseError("balanceOf failed", {
      cause: new ContractFunctionRevertedError({
        abi: [],
        functionName: "balanceOf",
        message: "header not found",
      }),
    });
    const mockClientFail = {
      getBalance: jest.fn(),
      readContract: jest.fn().mockRejectedValue(internalError),
    };
    const mockClientSuccess = {
      getBalance: jest.fn(),
      readContract: jest.fn().mockResolvedValue(BigInt(1_000_000)),
    };
    (createPublicClient as jest.Mock)
      .mockReturnValueOnce(mockClientFail)
      .mockReturnValueOnce(mockClientSuccess);

    const balance = await getEvmBalance({
      address: "0xTokenAddress",
      userAddress: "0x123",
      chainId: 1,
    });

    expect(balance).toEqual(BigInt(1_000_000));
    expect(mockClientSuccess.readContract).toHaveBeenCalledTimes(1);
  });

  it("should throw an error if all RPC URLs fail", async () => {
    // Mock all clients to fail
    const mockClient = {
      getBalance: jest.fn().mockRejectedValue(new Error("Connection failed")),
      readContract: jest.fn().mockRejectedValue(new Error("Connection failed")),
    };

    // Setup the mock to return failing clients for all URLs
    (createPublicClient as jest.Mock).mockReturnValue(mockClient);

    // Test with native token
    await expect(
      getEvmBalance({
        address: NativeEVMTokenConstantAddress,
        userAddress: "0x123",
        chainId: 1,
      })
    ).rejects.toThrow("All RPC URLs failed for chain 1");

    // Verify that we tried all RPC URLs (3 in our mock)
    expect(createPublicClient).toHaveBeenCalledTimes(3);
  });

  it("should succeed on the first try if the first RPC URL works", async () => {
    // Mock client that succeeds
    const mockClient = {
      getBalance: jest.fn().mockResolvedValue(BigInt(100)),
      readContract: jest.fn().mockResolvedValue(BigInt(100)),
    };

    // Setup the mock to return a successful client
    (createPublicClient as jest.Mock).mockReturnValue(mockClient);

    // Test with native token
    const balance = await getEvmBalance({
      address: NativeEVMTokenConstantAddress,
      userAddress: "0x123",
      chainId: 1,
    });

    expect(balance).toEqual(BigInt(100));
    expect(createPublicClient).toHaveBeenCalledTimes(1);
    expect(mockClient.getBalance).toHaveBeenCalledTimes(1);
  });
});

it("retries only failed multicall reads and deduplicates addresses per chain", async () => {
  jest.clearAllMocks();
  const first = {
    multicall: jest
      .fn()
      .mockResolvedValue([
        { status: "success", result: BigInt(12) },
        { status: "failure" },
      ]),
    readContract: jest.fn().mockRejectedValue(new Error("unavailable")),
  };
  const second = { readContract: jest.fn().mockResolvedValue(BigInt(34)) };
  (createPublicClient as jest.Mock)
    .mockReturnValueOnce(first)
    .mockReturnValueOnce(second);
  const balances = await getEvmBalances({
    chainId: 1,
    userAddress: "0x123",
    addresses: ["0xa", "0xb", "0xa"],
  });
  expect(first.multicall).toHaveBeenCalledWith({
    allowFailure: true,
    contracts: [
      expect.objectContaining({ address: "0xa" }),
      expect.objectContaining({ address: "0xb" }),
    ],
  });
  for (const client of [first, second]) {
    expect(client.readContract).toHaveBeenCalledTimes(1);
    expect(client.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: "0xb" })
    );
  }
  expect([...balances.values()]).toEqual([BigInt(12), BigInt(34)]);
});

it.each(["timeout", "http"])(
  "skips direct retries on multicall %s failures",
  async (kind) => {
    const url = "https://test-rpc-1.com";
    const first = { multicall: jest.fn(), readContract: jest.fn() };
    const second = {
      multicall: jest.fn(),
      readContract: jest.fn().mockResolvedValue(BigInt(10)),
    };
    if (kind === "timeout") {
      first.multicall.mockResolvedValue([
        {
          status: "failure",
          error: new BaseError("call failed", {
            cause: new TimeoutError({ url, body: {} }),
          }),
        },
        { status: "success", result: BigInt(20) },
      ]);
    } else {
      first.multicall.mockRejectedValue(new HttpRequestError({ url }));
      second.multicall.mockResolvedValue([
        { status: "success", result: BigInt(10) },
        { status: "success", result: BigInt(20) },
      ]);
    }
    (createPublicClient as jest.Mock)
      .mockReturnValueOnce(first)
      .mockReturnValueOnce(second);
    const balances = await getEvmBalances({
      chainId: 1,
      userAddress: "0x123",
      addresses: ["0xa", "0xb"],
    });
    expect(first.readContract).not.toHaveBeenCalled();
    expect(second.readContract).toHaveBeenCalledTimes(
      kind === "timeout" ? 1 : 0
    );
    expect(balances.get("0xa")).toBe(BigInt(10));
    expect(balances.get("0xb")).toBe(BigInt(20));
  }
);
