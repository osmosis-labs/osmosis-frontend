/**
 * @jest-environment node
 */
import {
  SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID,
  SPL_TOKEN_2022_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
} from "@osmosis-labs/bridge/build/utils/solana";
import { queryBalances } from "@osmosis-labs/server";
import { createCallerFactory } from "@osmosis-labs/trpc";
import { PublicKey } from "@solana/web3.js";

import { localBridgeTransferRouter } from "~/server/api/routers/local-bridge-transfer";
import { isServerFlagEnabled } from "~/utils/server-flags";

jest.mock("@osmosis-labs/server", () => ({
  ...jest.requireActual("@osmosis-labs/server"),
  queryBalances: jest.fn(),
  getAsset: jest.fn(() => ({ coinMinimalDenom: "uusdc", coinDecimals: 6 })),
  calcAssetValue: jest.fn(() => Promise.resolve(undefined)),
}));
jest.mock("~/utils/server-flags", () => ({
  isServerFlagEnabled: jest.fn(),
}));

const OWNER = "11111111111111111111111111111111";
const MINT = "So11111111111111111111111111111111111111112";

const solanaSource = (count: number) => ({
  type: "solana" as const,
  userSolanaAddress: OWNER,
  assets: Array.from({ length: count }, (_, i) => ({
    chainId: "solana",
    chainType: "solana" as const,
    denom: `TKN${i}`,
    address: MINT,
    decimals: 6,
    transferTypes: [] as ("quote" | "external-url")[],
    supportedVariants: { uusdc: {} },
  })),
});

const caller = () =>
  createCallerFactory(localBridgeTransferRouter)({
    assetLists: [],
    chainList: [],
  } as never);

describe("getSupportedAssetsBalances (solana)", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("does not reach the keyed RPC while the solana-skip-routes flag is off", async () => {
    jest.mocked(isServerFlagEnabled).mockResolvedValue(false);
    global.fetch = jest.fn();

    const balances = await caller().getSupportedAssetsBalances({
      source: solanaSource(3),
    });

    expect(isServerFlagEnabled).toHaveBeenCalledWith("solanaSkipRoutes");
    expect(global.fetch).not.toHaveBeenCalled();
    expect(balances).toHaveLength(3);
    expect(balances.every((b) => b.amount.toDec().isZero())).toBe(true);
  });

  it("reads both token programs concurrently for a batch", async () => {
    jest.mocked(isServerFlagEnabled).mockResolvedValue(true);
    let inFlight = 0;
    let peak = 0;
    global.fetch = jest.fn(async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight--;
      return new Response(JSON.stringify({ result: { value: [] } }));
    }) as typeof fetch;

    const balances = await caller().getSupportedAssetsBalances({
      source: solanaSource(40),
    });

    expect(balances).toHaveLength(40);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(
      jest
        .mocked(global.fetch)
        .mock.calls.map(([, init]) => JSON.parse(String(init?.body)).params[1])
    ).toEqual([
      { programId: SPL_TOKEN_PROGRAM_ID },
      { programId: SPL_TOKEN_2022_PROGRAM_ID },
    ]);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });

  it("only counts the associated account and preserves input order", async () => {
    jest.mocked(isServerFlagEnabled).mockResolvedValue(true);
    const program = SPL_TOKEN_2022_PROGRAM_ID;
    const ata = PublicKey.findProgramAddressSync(
      [OWNER, program, MINT].map((key) => new PublicKey(key).toBuffer()),
      new PublicKey(SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID)
    )[0].toBase58();
    const account = (pubkey: string, amount: string) => ({
      pubkey,
      account: {
        owner: program,
        data: { parsed: { info: { mint: MINT, tokenAmount: { amount } } } },
      },
    });
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(Response.json({ result: { value: [] } }))
      .mockResolvedValueOnce(
        Response.json({
          result: { value: [account(OWNER, "99"), account(ata, "12")] },
        })
      );
    const source = solanaSource(2);
    source.assets[0].address = OWNER;
    const balances = await caller().getSupportedAssetsBalances({ source });
    expect(balances.map((b) => b.amount.toCoin().amount)).toEqual(["0", "12"]);
  });

  it("rejects the batch when one program read fails", async () => {
    jest.mocked(isServerFlagEnabled).mockResolvedValue(true);
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(Response.json({ result: { value: [] } }))
      .mockResolvedValueOnce(
        Response.json({ error: { message: "RPC unavailable" } })
      );
    await expect(
      caller().getSupportedAssetsBalances({ source: solanaSource(2) })
    ).rejects.toThrow("RPC unavailable");
  });
});

it("shares Cosmos bank reads per chain only within one request", async () => {
  const source = {
    type: "cosmos" as const,
    userCosmosAddress: "osmo1abc",
    assets: solanaSource(100).assets.map((a, i) => ({
      ...a,
      chainId: i === 99 ? "other" : "osmosis-1",
      chainType: "cosmos" as const,
      address: i === 0 ? "ub" : "ua",
    })),
  };
  (queryBalances as jest.Mock).mockImplementation(async ({ chainId }) => ({
    balances: [
      { denom: "ua", amount: chainId === "other" ? "3" : "2" },
      { denom: "ub", amount: "1" },
    ],
  }));
  const balances = await caller().getSupportedAssetsBalances({ source });
  expect(queryBalances).toHaveBeenCalledTimes(2);
  expect([0, 1, 99].map((i) => balances[i].amount.toCoin().amount)).toEqual([
    "1",
    "2",
    "3",
  ]);
  await caller().getSupportedAssetsBalances({ source });
  expect(queryBalances).toHaveBeenCalledTimes(4);
});
