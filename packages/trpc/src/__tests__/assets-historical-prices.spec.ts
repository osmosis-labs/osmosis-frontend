import { getAssetHistoricalPrice } from "@osmosis-labs/server";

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
    getAssetHistoricalPrice: jest.fn(),
  };
});

const mockedGetAssetHistoricalPrice = jest.mocked(getAssetHistoricalPrice);

const makeCaller = () => {
  const router = createTRPCRouter({ assets: assetsRouter });
  return createCallerFactory(router)(
    createInnerTRPCContext({ assetLists: [], chainList: [] })
  );
};

describe("assets.getAssetsHistoricalPrices", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("deduplicates denoms and returns close-price arrays per denom", async () => {
    mockedGetAssetHistoricalPrice.mockImplementation(
      async ({ coinMinimalDenom }) =>
        coinMinimalDenom === "uosmo"
          ? [
              {
                time: 1,
                open: 0.4,
                high: 0.5,
                low: 0.4,
                close: 0.48,
                volume: 10,
              },
              {
                time: 2,
                open: 0.48,
                high: 0.55,
                low: 0.47,
                close: 0.52,
                volume: 12,
              },
            ]
          : [{ time: 1, open: 4, high: 4.5, low: 3.9, close: 4.2, volume: 20 }]
    );

    const result = await makeCaller().assets.getAssetsHistoricalPrices({
      coinMinimalDenoms: ["uosmo", "uatom", "uosmo"],
      timeFrame: "1W",
    });

    expect(mockedGetAssetHistoricalPrice).toHaveBeenCalledTimes(2);
    expect(result).toEqual({
      uosmo: [0.48, 0.52],
      uatom: [4.2],
    });
  });

  it("returns an empty array for a failing denom without failing the batch", async () => {
    mockedGetAssetHistoricalPrice.mockImplementation(
      async ({ coinMinimalDenom }) => {
        if (coinMinimalDenom === "ubad") {
          throw new Error("upstream error");
        }
        return [{ time: 1, open: 1, high: 1, low: 1, close: 1.1, volume: 5 }];
      }
    );

    const result = await makeCaller().assets.getAssetsHistoricalPrices({
      coinMinimalDenoms: ["uosmo", "ubad"],
      timeFrame: "1W",
    });

    expect(result).toEqual({
      uosmo: [1.1],
      ubad: [],
    });
  });
});
