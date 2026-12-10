import { ApiClientError } from "@osmosis-labs/utils";

import { AssetLists as MockAssetLists } from "../../../__tests__/mock-asset-lists";
import {
  queryTradesAggregatesSQS,
  queryTradesSQS,
  type SQSTrade,
  type SQSTradesAggregatesResponse,
} from "../../../sidecar/trades";
import { getTradeDirection, getTrades, getTradesAggregates } from "../index";

jest.mock("../../../sidecar/trades", () => {
  const actual = jest.requireActual("../../../sidecar/trades");
  return {
    ...actual,
    queryTradesSQS: jest.fn(),
    queryTradesAggregatesSQS: jest.fn(),
  };
});

const mockedQueryTradesSQS = jest.mocked(queryTradesSQS);
const mockedQueryTradesAggregatesSQS = jest.mocked(queryTradesAggregatesSQS);

const USDC =
  "ibc/498A0751C798A0D9A389AA3691123DADA57DAA4FE165D5C75894505B876BA6E4";
const WBTC =
  "factory/osmo1z0qrq605sjgcqpylfl4aa6s90x738j7m58wyatt0tdzflg2ha26q67k743/wbtc";

const makeTrade = (overrides: Partial<SQSTrade> = {}): SQSTrade => ({
  timestamp: 1760000000,
  txHash: "A1B2C3",
  wallet: "osmo1l3et2hda5px5r60h8xe5cs49ettdvm9sdn2m6d",
  blockHeight: 72275545,
  txIndex: 2,
  eventIndex: 39,
  poolId: 1464,
  coinMinimalDenomIn: USDC,
  coinMinimalDenomOut: "uosmo",
  inAmount: "1000000",
  outAmount: "12500000",
  usdValueAtIngest: "1.000000000000000000",
  direction: "buy",
  source: "swap",
  ...overrides,
});

const apiError = (status: number) =>
  new ApiClientError({
    message: "error",
    data: {},
    response: { status } as Response,
  });

describe("getTrades", () => {
  beforeEach(() => mockedQueryTradesSQS.mockReset());

  it("formats amounts with the asset's own decimals, by minimal denom", async () => {
    mockedQueryTradesSQS.mockResolvedValue({
      trades: [
        makeTrade({
          coinMinimalDenomIn: WBTC,
          inAmount: "100000000",
          coinMinimalDenomOut: "uosmo",
          outAmount: "2500000",
        }),
      ],
      nextCursor: "NzIyNzU1NDUuMi4zOQ",
    });

    const page = await getTrades({ poolId: "1", assetLists: MockAssetLists });
    if (!page.available) throw new Error("expected available");

    const [trade] = page.trades;
    expect(trade.tokenIn?.toDec().toString()).toBe("1.000000000000000000");
    expect(trade.tokenIn?.currency.coinDecimals).toBe(8);
    expect(trade.tokenOut?.toDec().toString()).toBe("2.500000000000000000");
    expect(trade.key).toBe("72275545-2-39");
    expect(trade.poolId).toBe("1464");
    expect(page.nextCursor).toBe("NzIyNzU1NDUuMi4zOQ");
  });

  it("does not resolve a symbol as a denom", async () => {
    mockedQueryTradesSQS.mockResolvedValue({
      trades: [makeTrade({ coinMinimalDenomIn: "OSMO" })],
      nextCursor: null,
    });

    const page = await getTrades({ poolId: "1", assetLists: MockAssetLists });
    if (!page.available) throw new Error("expected available");

    expect(page.trades[0].tokenIn).toBeUndefined();
  });

  it("keeps a null USD value and a null direction as undefined / null, never zero or a default", async () => {
    mockedQueryTradesSQS.mockResolvedValue({
      trades: [makeTrade({ usdValueAtIngest: null, direction: null })],
      nextCursor: null,
    });

    const page = await getTrades({ poolId: "1", assetLists: MockAssetLists });
    if (!page.available) throw new Error("expected available");

    expect(page.trades[0].usdValueAtIngest).toBeUndefined();
    expect(page.trades[0].direction).toBeNull();
  });

  it.each([
    [503, "notIngested"],
    [404, "disabled"],
  ])(
    "maps HTTP %d to unavailable (%s), not an empty list",
    async (status, reason) => {
      mockedQueryTradesSQS.mockRejectedValue(apiError(status));

      await expect(
        getTrades({ poolId: "1", assetLists: MockAssetLists })
      ).resolves.toEqual({ available: false, reason });
    }
  );

  it("rethrows other errors", async () => {
    mockedQueryTradesSQS.mockRejectedValue(apiError(500));

    await expect(
      getTrades({ poolId: "1", assetLists: MockAssetLists })
    ).rejects.toBeInstanceOf(ApiClientError);
  });
});

describe("getTradeDirection", () => {
  it("is relative to the scoped denom when one is given", () => {
    // SQS says "sell" relative to the pool base (ATOM), but the trader
    // received OSMO, so on the OSMO page it is a buy.
    const trade = makeTrade({
      coinMinimalDenomIn: "uatom",
      coinMinimalDenomOut: "uosmo",
      direction: "sell",
    });
    expect(getTradeDirection(trade, "uosmo")).toBe("buy");
    expect(getTradeDirection(trade, "uatom")).toBe("sell");
  });

  it("uses the SQS pool direction without a denom, including null", () => {
    expect(getTradeDirection(makeTrade({ direction: "sell" }))).toBe("sell");
    expect(getTradeDirection(makeTrade({ direction: null }))).toBeNull();
  });
});

describe("getTradesAggregates", () => {
  beforeEach(() => mockedQueryTradesAggregatesSQS.mockReset());

  const window = {
    buys: 47,
    sells: 53,
    buyVolumeUsd: "1234.5",
    sellVolumeUsd: null,
    pricedBuys: 40,
    pricedSells: 0,
    distinctBuyers: 12,
    distinctSellers: 20,
  };

  it("keeps a null volume undefined, never zero, and keeps counts as-is", async () => {
    mockedQueryTradesAggregatesSQS.mockResolvedValue({ "24h": window });

    const result = await getTradesAggregates({ poolId: "1464" });
    if (!result.available) throw new Error("expected available");

    const day = result.windows["24h"];
    expect(day?.buys).toBe(47);
    expect(day?.sells).toBe(53);
    expect(day?.buyVolumeUsd?.toDec().toString()).toBe(
      "1234.500000000000000000"
    );
    expect(day?.sellVolumeUsd).toBeUndefined();
  });

  it("leaves a missing window absent and drops unknown windows", async () => {
    mockedQueryTradesAggregatesSQS.mockResolvedValue({
      "7d": window,
      "1h": window,
    } as SQSTradesAggregatesResponse);

    const result = await getTradesAggregates({ coinMinimalDenom: "uosmo" });
    if (!result.available) throw new Error("expected available");

    expect(Object.keys(result.windows)).toEqual(["7d"]);
  });

  it("rejects non-integer counts instead of rendering them", async () => {
    mockedQueryTradesAggregatesSQS.mockResolvedValue({
      "24h": { ...window, buys: "47" as unknown as number },
    });

    await expect(getTradesAggregates({ poolId: "1" })).rejects.toThrow();
  });

  it.each([
    [503, "notIngested"],
    [404, "disabled"],
  ])(
    "maps HTTP %d to unavailable (%s), not zero counts",
    async (status, reason) => {
      mockedQueryTradesAggregatesSQS.mockRejectedValue(apiError(status));

      await expect(getTradesAggregates({ poolId: "1" })).resolves.toEqual({
        available: false,
        reason,
      });
    }
  );
});
