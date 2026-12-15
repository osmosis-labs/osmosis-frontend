import {
  DEFAULT_VS_CURRENCY,
  getAssetListingDate,
  getAssetMarketActivity,
  getAssets,
  isMarketDataAvailable,
  mapGetMarketAssets,
  withSqsPriceFallback,
} from "@osmosis-labs/server";
import type { MinimalAsset } from "@osmosis-labs/types";
import { Dec, PricePretty, RatePretty } from "@osmosis-labs/unit";

import {
  createCallerFactory,
  createInnerTRPCContext,
  createTRPCRouter,
} from "..";
import { assetsRouter } from "../assets";

jest.mock("@osmosis-labs/server", () => {
  const actual = jest.requireActual("@osmosis-labs/server");

  return {
    ...actual,
    getAssetListingDate: jest.fn(),
    getAssetMarketActivity: jest.fn(),
    getAssets: jest.fn(),
    mapGetMarketAssets: jest.fn(),
    withSqsPriceFallback: jest.fn(),
    isMarketDataAvailable: jest.fn(),
  };
});

const mockedGetAssetListingDate = jest.mocked(getAssetListingDate);
const mockedGetAssetMarketActivity = jest.mocked(getAssetMarketActivity);
const mockedGetAssets = jest.mocked(getAssets);

const makeAsset = ({
  coinMinimalDenom,
  variantGroupKey,
}: {
  coinMinimalDenom: string;
  variantGroupKey?: string;
}): MinimalAsset => ({
  coinDenom: coinMinimalDenom,
  coinMinimalDenom,
  coinDecimals: 6,
  coinGeckoId: undefined,
  coinName: coinMinimalDenom,
  isUnstable: false,
  areTransfersDisabled: false,
  areDepositsHalted: false,
  areWithdrawalsHalted: false,
  isVerified: true,
  isAlloyed: variantGroupKey === coinMinimalDenom,
  variantGroupKey,
});

const makeCaller = () => {
  const router = createTRPCRouter({ assets: assetsRouter });
  return createCallerFactory(router)(
    createInnerTRPCContext({ assetLists: [], chainList: [] })
  );
};

describe("getTopNewAssets", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("excludes non-canonical variants before fetching market activity", async () => {
    const canonicalAsset = makeAsset({
      coinMinimalDenom: "factory/alloy",
      variantGroupKey: "factory/alloy",
    });
    const variantAsset = makeAsset({
      coinMinimalDenom: "ibc/variant",
      variantGroupKey: canonicalAsset.coinMinimalDenom,
    });

    mockedGetAssets.mockReturnValue([canonicalAsset, variantAsset]);
    mockedGetAssetMarketActivity.mockResolvedValue({
      price: new PricePretty(DEFAULT_VS_CURRENCY, new Dec(1)),
      denom: canonicalAsset.coinMinimalDenom,
      symbol: canonicalAsset.coinDenom,
      liquidity: new PricePretty(DEFAULT_VS_CURRENCY, new Dec(1_000)),
      liquidity24hChange: undefined,
      marketCap: undefined,
      volume24h: new PricePretty(DEFAULT_VS_CURRENCY, new Dec(1_000)),
      volume24hChange: undefined,
      name: canonicalAsset.coinName,
      price1hChange: undefined,
      price24hChange: new RatePretty(new Dec("0.1")),
      price7dChange: undefined,
      exponent: canonicalAsset.coinDecimals,
      display: canonicalAsset.coinDenom,
    });
    mockedGetAssetListingDate.mockReturnValue(
      new Date("2026-08-01T00:00:00.000Z")
    );

    const result = await makeCaller().assets.getTopNewAssets({ topN: 3 });

    expect(result.map(({ coinMinimalDenom }) => coinMinimalDenom)).toEqual([
      canonicalAsset.coinMinimalDenom,
    ]);
    expect(mockedGetAssetMarketActivity).toHaveBeenCalledTimes(1);
    expect(mockedGetAssetMarketActivity).toHaveBeenCalledWith(canonicalAsset);
    expect(mockedGetAssetListingDate).toHaveBeenCalledTimes(1);
    expect(mockedGetAssetListingDate).toHaveBeenCalledWith({
      assetLists: [],
      coinMinimalDenom: canonicalAsset.coinMinimalDenom,
    });
  });
});

it("shares market data but promotes watched variants before pagination for each caller", async () => {
  const canonical = makeAsset({ coinMinimalDenom: "coin" });
  const variant = makeAsset({
    coinMinimalDenom: "other",
    variantGroupKey: "coin",
  });
  jest.mocked(isMarketDataAvailable).mockResolvedValue(true);
  mockedGetAssets.mockReturnValue([canonical, variant]);
  (mapGetMarketAssets as jest.Mock).mockResolvedValue([canonical, variant]);
  const input = { limit: 1, groupVariants: true };
  const caller = makeCaller().assets;
  const watched = await caller.getMarketAssets({
    ...input,
    watchListDenoms: ["other"],
  });
  expect(watched.items[0].coinDenom).toBe("other");
  expect(watched.nextCursor).toBe(1);
  const normal = await caller.getMarketAssets(input);
  expect(normal.items[0].coinDenom).toBe("coin");
  expect(normal.nextCursor).toBeUndefined();
  expect(mapGetMarketAssets).toHaveBeenCalledTimes(1);
});

it("keeps pricing cached outage search results after recovery", async () => {
  jest.clearAllMocks();
  const asset = makeAsset({ coinMinimalDenom: "uatom" });
  const currentPrice = new PricePretty(DEFAULT_VS_CURRENCY, new Dec(2));
  jest
    .mocked(isMarketDataAvailable)
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  (mapGetMarketAssets as jest.Mock).mockResolvedValue([asset]);
  (withSqsPriceFallback as jest.Mock).mockImplementation(({ asset }) => ({
    ...asset,
    currentPrice,
  }));
  const caller = makeCaller().assets;
  const input = { search: { query: "atom" }, minLiquidity: 0 };
  for (let i = 0; i < 2; i++) {
    const page = await caller.getMarketAssets(input);
    expect(page.items[0].currentPrice).toEqual(currentPrice);
  }
  expect(mapGetMarketAssets).toHaveBeenCalledTimes(1);
  expect(isMarketDataAvailable).toHaveBeenCalledTimes(1);
});
