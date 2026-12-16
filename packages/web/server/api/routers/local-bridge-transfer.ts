import type { Bridge } from "@osmosis-labs/bridge";
import {
  bridgeChainSchema,
  BridgeSupportedAsset,
  bridgeSupportedAssetSchema,
} from "@osmosis-labs/bridge/build/interface";
import {
  SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID,
  SOLANA_PUBLIC_RPC_URL,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
} from "@osmosis-labs/bridge/build/utils/solana";
import {
  calcAssetValue,
  captureErrorAndReturn,
  DEFAULT_VS_CURRENCY,
  getAsset,
  getEvmBalances,
  queryBalances,
  queryCosmWasmContractBalance,
} from "@osmosis-labs/server";
import {
  createTRPCRouter,
  publicProcedure,
  UserCosmosAddressSchema,
  UserEvmAddressSchema,
} from "@osmosis-labs/trpc";
import { CoinPretty, Dec, DecUtils, PricePretty } from "@osmosis-labs/unit";
import { getAddress } from "viem";
import { z } from "zod";

import { MAX_BRIDGE_BALANCE_BATCH_SIZE } from "~/components/bridge/bridge-balance-batching";
import { readBodyText } from "~/server/api-handlers/request-body";
import { isServerFlagEnabled } from "~/utils/server-flags";

/**
 * Normalizes an amount between different decimal precisions
 * Used primarily for cross-chain asset normalization when comparing or displaying values
 *
 * @param params - Normalization parameters
 * @param params.amount - The amount to normalize as a string
 * @param params.fromDecimals - Source decimal precision (e.g., asset.decimals)
 * @param params.toDecimals - Target decimal precision (e.g., representativeAsset.coinDecimals)
 * @returns Normalized amount as string, with decimal places adjusted and truncated
 *
 * @example
 * // Convert from 18 decimals to 6 decimals (e.g., ETH to USDC scale)
 * normalizeDecimals({
 *   amount: "1000000000000000000",
 *   fromDecimals: 18,
 *   toDecimals: 6
 * }) // Returns "1000000"
 *
 * @example
 * // Convert from 6 decimals to 18 decimals (e.g., USDC to ETH scale)
 * normalizeDecimals({
 *   amount: "1000000",
 *   fromDecimals: 6,
 *   toDecimals: 18
 * }) // Returns "1000000000000000000"
 */
function normalizeDecimals({
  amount,
  fromDecimals,
  toDecimals,
}: {
  amount: string;
  fromDecimals: number;
  toDecimals: number;
}): string {
  if (fromDecimals === toDecimals) {
    return amount;
  }

  const decAmount = new Dec(amount);
  const decimalDifference = fromDecimals - toDecimals;

  if (decimalDifference > 0) {
    // If source has more decimals, divide (multiply by negative exponent)
    return decAmount
      .mul(DecUtils.getTenExponentN(-decimalDifference))
      .truncate()
      .toString();
  } else {
    // If source has fewer decimals, multiply
    return decAmount
      .mul(DecUtils.getTenExponentN(Math.abs(decimalDifference)))
      .truncate()
      .toString();
  }
}

const createAssetObject = <T extends string, U extends z.ZodObject<any>>(
  type: T,
  schema: U
) => {
  return z
    .object({
      type: z.literal(type),
      assets: z
        .array(
          bridgeChainSchema.and(bridgeSupportedAssetSchema).and(
            z.object({
              supportedVariants: z.record(
                z.string(),
                z.record(
                  z.string().transform((v) => v as Bridge),
                  z.array(
                    z
                      .string()
                      .transform(
                        (v) =>
                          v as BridgeSupportedAsset["transferTypes"][number]
                      )
                  )
                )
              ),
            })
          )
        )
        .max(MAX_BRIDGE_BALANCE_BATCH_SIZE),
    })
    .merge(schema);
};

export const localBridgeTransferRouter = createTRPCRouter({
  getSupportedAssetsBalances: publicProcedure
    .input(
      z.object({
        source: z.discriminatedUnion("type", [
          createAssetObject("evm", UserEvmAddressSchema),
          createAssetObject("cosmos", UserCosmosAddressSchema),
          createAssetObject("bitcoin", z.object({})),
          createAssetObject(
            "solana",
            z.object({ userSolanaAddress: z.string().optional() })
          ),
          createAssetObject("tron", z.object({})),
          createAssetObject("penumbra", z.object({})),
          createAssetObject("doge", z.object({})),
          createAssetObject("bitcoin-cash", z.object({})),
          createAssetObject("litecoin", z.object({})),
          createAssetObject("xrpl", z.object({})),
          createAssetObject("ton", z.object({})),
        ]),
      })
    )
    .query(async ({ input, ctx }) => {
      if (input.source.type === "evm") {
        const evmAddress = input.source.userEvmAddress;
        const assets = input.source.assets.filter(
          (asset): asset is Extract<typeof asset, { chainType: "evm" }> =>
            asset.chainType === "evm"
        );
        const byChain = new Map<number, string[]>();
        const balances = new Map<number, Map<string, bigint>>();
        if (evmAddress) {
          for (const asset of assets) {
            const addresses = byChain.get(asset.chainId) ?? [];
            addresses.push(getAddress(asset.address));
            byChain.set(asset.chainId, addresses);
          }
          await Promise.all(
            [...byChain].map(async ([chainId, addresses]) => {
              balances.set(
                chainId,
                await getEvmBalances({
                  chainId,
                  addresses,
                  userAddress: evmAddress,
                })
              );
            })
          );
        }
        return Promise.all(
          assets.map(async (asset) => {
            const emptyBalance = {
              ...asset,
              amount: new CoinPretty(
                {
                  coinDecimals: asset.decimals,
                  coinDenom: asset.denom,
                  coinMinimalDenom: asset.address,
                },
                0
              ),
              usdValue: new PricePretty(DEFAULT_VS_CURRENCY, 0),
            };

            if (!evmAddress) return emptyBalance;

            const balance = balances
              .get(asset.chainId)
              ?.get(getAddress(asset.address));
            if (balance === undefined) throw new Error("Missing EVM balance");

            if (!balance) return emptyBalance;

            const decAmount = new Dec(balance.toString());
            /**
             * Use the supported variant to determine the price of the ETH asset.
             * This is because providers can return variant assets that are missing in
             * our asset list.
             *
             * TODO: Weigh the pros and cons of filtering variant assets not in our asset list.
             */
            const usdValue = await calcAssetValue({
              ...ctx,
              anyDenom: Object.keys(asset.supportedVariants)[0],
              amount: decAmount,
            }).catch((e) => captureErrorAndReturn(e, undefined));

            return {
              ...asset,
              amount: new CoinPretty(
                {
                  coinDecimals: asset.decimals,
                  coinDenom: asset.denom,
                  coinMinimalDenom: asset.address,
                },
                decAmount
              ),
              usdValue: new PricePretty(
                DEFAULT_VS_CURRENCY,
                usdValue ?? new Dec(0)
              ),
            };
          })
        );
      } else if (input.source.type === "solana") {
        const solanaAddress = input.source.userSolanaAddress;
        // The same kill switch `/api/solana-rpc` honors: while Solana routes
        // are off, this keyed-RPC path must not be reachable either, so every
        // balance reads as empty without touching the provider.
        const solanaRoutesEnabled =
          await isServerFlagEnabled("solanaSkipRoutes");
        const solanaAssets = input.source.assets.filter(
          (asset): asset is Extract<typeof asset, { chainType: "solana" }> =>
            asset.chainType === "solana"
        );
        const tokenBalances =
          solanaAddress && solanaRoutesEnabled && solanaAssets.length
            ? await getSolanaTokenBalances(
                solanaAddress,
                solanaAssets.map((asset) => asset.address)
              )
            : undefined;
        return mapWithConcurrency(
          solanaAssets,
          SOLANA_BALANCE_CONCURRENCY,
          async (asset) => {
            const emptyBalance = {
              ...asset,
              amount: new CoinPretty(
                {
                  coinDecimals: asset.decimals,
                  coinDenom: asset.denom,
                  coinMinimalDenom: asset.address,
                },
                0
              ),
              usdValue: new PricePretty(DEFAULT_VS_CURRENCY, 0),
            };

            if (!tokenBalances) return emptyBalance;
            const balance = tokenBalances.get(asset.address) ?? BigInt(0);

            const decAmount = new Dec(balance.toString());
            // Price via the Osmosis-side variant. The SPL amount is in the
            // SPL mint's decimals, so scale it to the variant's before
            // pricing (equal for USDC, but never assume it).
            const representativeAsset = getAsset({
              ...ctx,
              anyDenom: Object.keys(asset.supportedVariants)[0],
            });
            const usdValue = await calcAssetValue({
              ...ctx,
              anyDenom: representativeAsset.coinMinimalDenom,
              amount:
                asset.decimals === representativeAsset.coinDecimals
                  ? decAmount
                  : normalizeDecimals({
                      amount: balance.toString(),
                      fromDecimals: asset.decimals,
                      toDecimals: representativeAsset.coinDecimals,
                    }),
            }).catch((e) => captureErrorAndReturn(e, undefined));

            return {
              ...asset,
              amount: new CoinPretty(
                {
                  coinDecimals: asset.decimals,
                  coinDenom: asset.denom,
                  coinMinimalDenom: asset.address,
                },
                decAmount
              ),
              usdValue: new PricePretty(
                DEFAULT_VS_CURRENCY,
                usdValue ?? new Dec(0)
              ),
            };
          }
        );
      } else if (input.source.type === "cosmos") {
        const cosmosAddress = input.source.userCosmosAddress;
        if (!cosmosAddress) {
          return input.source.assets.map((asset) => ({
            ...asset,
            amount: new CoinPretty(
              {
                coinDecimals: asset.decimals,
                coinDenom: asset.denom,
                coinMinimalDenom: asset.denom,
              },
              0
            ),
            usdValue: new PricePretty(DEFAULT_VS_CURRENCY, 0),
          }));
        }

        const bank = new Map<string, Promise<Map<string, string>>>();
        const assetsWithBalance = await Promise.all(
          input.source.assets
            .filter(
              (
                asset
              ): asset is Extract<typeof asset, { chainType: "cosmos" }> =>
                asset.chainType === "cosmos"
            )
            .map(async (asset) => {
              let balance: string | undefined;
              const isCW20Asset = asset.address.startsWith("cw20:");

              if (isCW20Asset) {
                const {
                  data: { balance: balanceString },
                } = await queryCosmWasmContractBalance({
                  ...ctx,
                  contractAddress: asset.address.split(":")[1],
                  userBech32Address: cosmosAddress,
                  chainId: asset.chainId,
                });

                balance = balanceString;
              } else {
                let request = bank.get(asset.chainId);
                if (!request) {
                  request = queryBalances({
                    ...ctx,
                    chainId: asset.chainId,
                    bech32Address: cosmosAddress,
                  }).then(
                    ({ balances }) =>
                      new Map(
                        balances.map(({ denom, amount }) => [denom, amount])
                      )
                  );
                  bank.set(asset.chainId, request);
                }
                balance = (await request).get(asset.address);
              }

              if (!balance) {
                return {
                  ...asset,
                  amount: new CoinPretty(
                    {
                      coinDecimals: asset.decimals,
                      coinDenom: asset.denom,
                      coinMinimalDenom: asset.denom,
                    },
                    0
                  ),
                  usdValue: new PricePretty(DEFAULT_VS_CURRENCY, 0),
                };
              }

              const representativeAssetMinimalDenom = Object.keys(
                asset.supportedVariants
              )[0];
              const representativeAsset = getAsset({
                ...ctx,
                anyDenom: representativeAssetMinimalDenom,
              });

              // Normalize the amount if decimals differ between asset and representative asset
              let normalizedAmount = balance;
              if (asset.decimals !== representativeAsset.coinDecimals) {
                normalizedAmount = normalizeDecimals({
                  amount: balance,
                  fromDecimals: asset.decimals,
                  toDecimals: representativeAsset.coinDecimals,
                });
              }

              // is user asset, include user data
              const usdValue = await calcAssetValue({
                ...ctx,
                anyDenom: representativeAsset.coinMinimalDenom,
                amount: normalizedAmount,
              }).catch((e) => captureErrorAndReturn(e, undefined));

              return {
                ...asset,
                amount: new CoinPretty(
                  {
                    coinDecimals: asset.decimals,
                    coinDenom: asset.denom,
                    coinMinimalDenom: asset.address,
                  },
                  balance
                ),
                usdValue: new PricePretty(DEFAULT_VS_CURRENCY, usdValue ?? 0),
              };
            })
        );

        return assetsWithBalance;
      } else {
        // For Bitcoin, Tron, Penumbra or Solana, return 0 assets as it's not supported for now
        // TODO: add 2 more else statements and send balance queries to Bitcoin, Tron or Solana as needed

        return input.source.assets.map((asset) => ({
          ...asset,
          amount: new CoinPretty(
            {
              coinDecimals: asset.decimals,
              coinDenom: asset.denom,
              coinMinimalDenom: asset.address,
            },
            0
          ),
          usdValue: new PricePretty(DEFAULT_VS_CURRENCY, 0),
        }));
      }
    }),
});

const SOLANA_SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
const SERVER_SOLANA_RPC_TIMEOUT_MS = 8_000;
/** Bound simultaneous price lookups after reading token accounts. */
const SOLANA_BALANCE_CONCURRENCY = 6;

/** `Promise.all(items.map(fn))` with at most `limit` calls in flight. A
 *  rejection fails the whole call, as `Promise.all` would. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return results;
}

async function serverSolanaRpc<T>(
  method: string,
  params: unknown[]
): Promise<T> {
  const upstream = process.env.SOLANA_RPC_URL?.trim() || SOLANA_PUBLIC_RPC_URL;
  const response = await fetch(upstream, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(SERVER_SOLANA_RPC_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Solana RPC responded ${response.status}`);
  }
  const text = await readBodyText(response, 4 * 1024 * 1024);
  if (text === undefined) throw new Error("Solana account response too large");
  const payload = JSON.parse(text) as {
    result?: T;
    error?: { message?: string };
  };
  if (payload.error) {
    throw new Error(payload.error.message ?? "Solana RPC error");
  }
  return payload.result as T;
}

type SolanaTokenAccount = {
  owner: string;
  data: {
    parsed?: {
      info?: {
        mint: string;
        owner: string;
        tokenAmount: { amount: string };
      };
    };
  };
};

/** Only associated accounts are spendable by Skip. Query both possible
 * addresses per mint so unrelated wallet accounts never enter the response. */
async function getSolanaTokenBalances(owner: string, mints: string[]) {
  const { PublicKey } = await import("@solana/web3.js");
  // Bound base58 decoding before passing user input to PublicKey.
  if (owner.length > 44 || mints.some((mint) => mint.length > 44))
    throw new Error("Invalid Solana public key");
  const ownerKey = new PublicKey(owner);
  const ataProgram = new PublicKey(SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);
  const programs = [SPL_TOKEN_PROGRAM_ID, SPL_TOKEN_2022_PROGRAM_ID].map(
    (id) => new PublicKey(id)
  );
  const candidates = [...new Set(mints)].flatMap((mint) => {
    const mintKey = new PublicKey(mint);
    return programs.map((program) => ({
      mint,
      program: program.toBase58(),
      address: PublicKey.findProgramAddressSync(
        [ownerKey.toBuffer(), program.toBuffer(), mintKey.toBuffer()],
        ataProgram
      )[0].toBase58(),
    }));
  });

  // getMultipleAccounts accepts up to 100 addresses in request order.
  const batches = [];
  for (let i = 0; i < candidates.length; i += 100) {
    batches.push(candidates.slice(i, i + 100));
  }
  const balances = new Map<string, bigint>();
  await Promise.all(
    batches.map(async (batch) => {
      const result = await serverSolanaRpc<{
        value: (SolanaTokenAccount | null)[];
      }>("getMultipleAccounts", [
        batch.map(({ address }) => address),
        { encoding: "jsonParsed" },
      ]);
      if (!Array.isArray(result?.value) || result.value.length !== batch.length)
        throw new Error("Missing Solana token accounts");
      for (const [i, account] of result.value.entries()) {
        // Anyone can send SOL to the unused candidate address, which leaves a
        // System Program account there. It holds no tokens.
        if (account === null || account.owner === SOLANA_SYSTEM_PROGRAM_ID)
          continue;
        const { mint, program } = batch[i];
        const info = account.data?.parsed?.info;
        const amount = info?.tokenAmount?.amount;
        if (
          account.owner !== program ||
          info?.mint !== mint ||
          typeof amount !== "string" ||
          !/^\d{1,20}$/.test(amount) ||
          balances.has(mint)
        )
          throw new Error("Invalid SPL token account");
        // Legacy SPL Token lets an ATA's owner be reassigned. This wallet can
        // no longer spend from it, so it holds none of the mint here.
        if (info.owner !== owner) continue;
        balances.set(mint, BigInt(amount));
      }
    })
  );
  return balances;
}
