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

  beforeEach(() => {
    jest.mocked(isServerFlagEnabled).mockResolvedValue(true);
  });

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

  const ata = (mint: string, program: string) =>
    PublicKey.findProgramAddressSync(
      [OWNER, program, mint].map((key) => new PublicKey(key).toBuffer()),
      new PublicKey(SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID)
    )[0].toBase58();

  const account = {
    owner: SPL_TOKEN_2022_PROGRAM_ID,
    data: {
      parsed: {
        info: { mint: MINT, owner: OWNER, tokenAmount: { amount: "12" } },
      },
    },
  };

  it("requests one pair of associated accounts for repeated mints", async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(Response.json({ result: { value: [null, account] } }));
    const balances = await caller().getSupportedAssetsBalances({
      source: solanaSource(40),
    });
    expect(balances).toHaveLength(40);
    expect(balances.every((b) => b.amount.toCoin().amount === "12")).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(String(jest.mocked(global.fetch).mock.calls[0][1]?.body))
    ).toMatchObject({
      method: "getMultipleAccounts",
      params: [
        [ata(MINT, SPL_TOKEN_PROGRAM_ID), ata(MINT, SPL_TOKEN_2022_PROGRAM_ID)],
        { encoding: "jsonParsed" },
      ],
    });
  });

  it("chunks distinct mints at 100 accounts and preserves input order", async () => {
    const source = solanaSource(51);
    for (let i = 0; i < 50; i++)
      source.assets[i].address = new PublicKey(i + 1).toBase58();
    const funded = ata(MINT, SPL_TOKEN_2022_PROGRAM_ID);
    const sizes: number[] = [];
    global.fetch = jest.fn(async (_url, init) => {
      const [addresses] = JSON.parse(String(init?.body)).params;
      sizes.push(addresses.length);
      const value = addresses.map((address: string) =>
        address === funded ? account : null
      );
      return Response.json({ result: { value } });
    }) as typeof fetch;
    const balances = await caller().getSupportedAssetsBalances({ source });
    expect(sizes).toEqual([100, 2]);
    expect(balances.map((b) => b.amount.toCoin().amount)).toEqual([
      ...Array(50).fill("0"),
      "12",
    ]);
  });

  it("rejects invalid mints before dispatch", async () => {
    const source = solanaSource(2);
    source.assets[1].address = "not-a-mint";
    global.fetch = jest.fn();
    await expect(
      caller().getSupportedAssetsBalances({ source })
    ).rejects.toThrow();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  const info = account.data.parsed.info;
  it.each([
    ["unparsed data", { ...account, data: ["AAAA", "base64"] }],
    ["wrong program", { ...account, owner: SPL_TOKEN_PROGRAM_ID }],
    [
      "wrong mint",
      { ...account, data: { parsed: { info: { ...info, mint: OWNER } } } },
    ],
  ] as const)("rejects an associated account with %s", async (_, invalid) => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(Response.json({ result: { value: [null, invalid] } }));
    await expect(
      caller().getSupportedAssetsBalances({ source: solanaSource(1) })
    ).rejects.toThrow("Invalid SPL token account");
  });

  it.each([
    [
      "SOL sent to the unused candidate",
      { owner: "11111111111111111111111111111111", data: ["", "base64"] },
    ],
    [
      "a reassigned owner",
      { ...account, data: { parsed: { info: { ...info, owner: MINT } } } },
    ],
  ] as const)("counts %s as no balance", async (_, unspendable) => {
    global.fetch = jest
      .fn()
      .mockResolvedValue(
        Response.json({ result: { value: [null, unspendable] } })
      );
    const [balance] = await caller().getSupportedAssetsBalances({
      source: solanaSource(1),
    });
    expect(balance.amount.toCoin().amount).toBe("0");
  });

  it.each([
    [
      Response.json({ result: { value: [null] } }),
      "Missing Solana token accounts",
    ],
    [
      Response.json({ error: { message: "RPC unavailable" } }),
      "RPC unavailable",
    ],
    [
      new Response("{}", {
        headers: { "content-length": String(4 * 1024 * 1024 + 1) },
      }),
      "Solana account response too large",
    ],
  ] as const)(
    "rejects failed or incomplete reads (case %#)",
    async (response, message) => {
      global.fetch = jest.fn().mockResolvedValue(response);
      await expect(
        caller().getSupportedAssetsBalances({ source: solanaSource(1) })
      ).rejects.toThrow(message);
    }
  );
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
