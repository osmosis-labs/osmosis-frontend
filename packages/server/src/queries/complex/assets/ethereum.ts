import {
  EthereumChainInfo,
  getServerEvmRpcUrls,
  NativeEVMTokenConstantAddress,
  redactConfiguredEvmRpcUrls,
} from "@osmosis-labs/utils";
import {
  Address,
  BaseError,
  ContractFunctionZeroDataError,
  createPublicClient,
  erc20Abi,
  http,
  HttpRequestError,
  TimeoutError,
} from "viem";

function isTransportFailure(error: unknown) {
  return (
    error instanceof BaseError &&
    error.walk(
      (cause) =>
        cause instanceof TimeoutError || cause instanceof HttpRequestError
    )
  );
}

type BalanceParams = {
  userAddress: string;
  chainId: number;
  /** RPC URLs to try in order. Defaults to the server list (configured keyed
   *  providers, then public endpoints); callers running in the browser pass
   *  the client list, since keyed env vars are server-only. */
  rpcUrls?: string[];
};

export async function getEvmBalance({
  address,
  ...params
}: BalanceParams & { address: string }) {
  const balances = await getEvmBalances({ ...params, addresses: [address] });
  return balances.get(address)!;
}

/** Keep clients and pending results local to one Worker request. */
export async function getEvmBalances({
  addresses,
  userAddress,
  chainId,
  rpcUrls: rpcUrlsOverride,
}: BalanceParams & { addresses: string[] }) {
  const balances = new Map<string, bigint>();
  const unique = [...new Set(addresses)];
  const evmChain = EthereumChainInfo.find(
    (chain) => String(chain.id) === String(chainId)
  );

  if (!evmChain) {
    throw new Error(`Chain with id ${chainId} not found`);
  }

  const rpcUrls = rpcUrlsOverride ?? getServerEvmRpcUrls(evmChain);

  // Keep track of errors to report if all RPCs fail
  const errors: Error[] = [];

  // Try each RPC URL until one succeeds
  for (const [index, rpcUrl] of rpcUrls.entries()) {
    try {
      const publicClient = createPublicClient({
        chain: evmChain,
        // The loop is the retry: a hung endpoint should hand over to the next
        // URL in seconds, not after viem's default 10s timeout and 3 retries.
        transport: http(rpcUrl, { timeout: 3_000, retryCount: 0 }),
      });

      const pending = unique.filter((address) => !balances.has(address));
      const contract = (address: string) => ({
        abi: erc20Abi,
        address: address as Address,
        functionName: "balanceOf" as const,
        args: [userAddress as Address] as const,
      });
      const tokens = pending.filter(
        (address) => address !== NativeEVMTokenConstantAddress
      );
      if (tokens.length > 1 && evmChain.contracts?.multicall3) {
        // A failed subcall (including empty data) needs a direct read to
        // distinguish a missing token from an unavailable Multicall3.
        const results = await publicClient
          .multicall({
            contracts: tokens.map(contract),
            allowFailure: true,
          })
          .catch((error) => {
            if (isTransportFailure(error)) throw error;
            return [];
          });
        results.forEach((result, i) => {
          if (result.status === "success" && typeof result.result === "bigint")
            balances.set(tokens[i], result.result);
        });
        // viem reports a failed chunk as a failure for each subcall.
        // Keep successful chunks and move pending reads to the next RPC.
        for (const result of results) {
          if (result.status === "failure" && isTransportFailure(result.error))
            throw result.error;
        }
      }

      const reads = await Promise.allSettled(
        pending
          .filter((address) => !balances.has(address))
          .map(async (address) => {
            try {
              const amount =
                address === NativeEVMTokenConstantAddress
                  ? await publicClient.getBalance({
                      address: userAddress as Address,
                    })
                  : await publicClient.readContract(contract(address));
              balances.set(address, amount);
            } catch (error) {
              // Only a direct zero-data response is a real zero. Providers can
              // report transient internal errors as contract reverts.
              if (
                error instanceof BaseError &&
                error.walk((e) => e instanceof ContractFunctionZeroDataError)
              ) {
                balances.set(address, BigInt(0));
              } else throw error;
            }
          })
      );
      const failed = reads.find((read) => read.status === "rejected");
      if (failed) throw failed.reason;
      return balances;
    } catch (error) {
      // Store the error and try the next RPC URL. viem error messages
      // include the request URL, which for a keyed provider carries the key.
      errors.push(error as Error);
      console.warn(
        redactConfiguredEvmRpcUrls(
          `RPC URL #${index + 1} for chain ${chainId} failed: ${
            (error as Error).message
          }`
        )
      );
    }
  }

  // If we've tried all RPC URLs and all failed, throw an error with details
  const errorMessage = `All RPC URLs failed for chain ${chainId}. Errors: ${errors
    .map((e) => e.message)
    .join("; ")}`;
  throw new Error(redactConfiguredEvmRpcUrls(errorMessage));
}
