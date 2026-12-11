import { PricePretty, RatePretty } from "@osmosis-labs/unit";
import { render, screen } from "@testing-library/react";

import { NavbarOsmoPrice } from "~/components/navbar-osmo-price";

let mockIsMobile = false;

const getMarketAssetMock = jest.fn();
const getAssetHistoricalPriceMock = jest.fn();
const getUserMarketAssetMock = jest.fn();

jest.mock("~/hooks", () => ({
  useFeatureFlags: () => ({ sidebarOsmoChangeAndChart: true }),
  useIsMobile: () => mockIsMobile,
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock("~/hooks/bridge", () => ({
  useBridgeStore: (
    selector: (s: { fiatRampSelection: () => void }) => unknown
  ) => selector({ fiatRampSelection: jest.fn() }),
}));

jest.mock("~/hooks/use-wallet", () => ({
  useWallet: () => ({ isWalletConnected: false }),
}));

jest.mock("~/components/chart/sparkline", () => ({
  Sparkline: () => <div data-testid="sparkline" />,
}));

jest.mock("~/components/ui/entity-image", () => ({
  EntityImage: () => <div data-testid="entity-image" />,
}));

jest.mock("~/utils/trpc", () => ({
  api: {
    edge: {
      assets: {
        getMarketAsset: {
          useQuery: (...args: unknown[]) => getMarketAssetMock(...args),
        },
        getAssetHistoricalPrice: {
          useQuery: (...args: unknown[]) =>
            getAssetHistoricalPriceMock(...args),
        },
        getUserMarketAsset: {
          useQuery: (...args: unknown[]) => getUserMarketAssetMock(...args),
        },
      },
    },
  },
}));

const USD = {
  currency: "usd",
  symbol: "$",
  maxDecimals: 2,
  locale: "en-US",
};

describe("NavbarOsmoPrice", () => {
  beforeEach(() => {
    mockIsMobile = false;
    getMarketAssetMock.mockReset();
    getAssetHistoricalPriceMock.mockReset();
    getUserMarketAssetMock.mockReset();

    getMarketAssetMock.mockReturnValue({
      data: {
        coinName: "Osmosis",
        coinDenom: "OSMO",
        coinImageUrl: "/tokens/osmo.svg",
        currentPrice: new PricePretty(USD, "0.52"),
        priceChange24h: new RatePretty("0.042"),
      },
      isLoading: false,
    });

    getAssetHistoricalPriceMock.mockReturnValue({
      data: [{ close: 0.5 }, { close: 0.52 }],
      isLoading: false,
    });
  });

  it("reuses priceChange24h from getMarketAsset without calling getUserMarketAsset", () => {
    render(<NavbarOsmoPrice />);

    expect(getMarketAssetMock).toHaveBeenCalledWith(
      { findMinDenomOrSymbol: "OSMO" },
      { enabled: true }
    );
    expect(getAssetHistoricalPriceMock).toHaveBeenCalledWith(
      { coinMinimalDenom: "uosmo", timeFrame: "1D" },
      { enabled: true }
    );
    expect(getUserMarketAssetMock).not.toHaveBeenCalled();
    expect(screen.getByText("4.2%")).toBeInTheDocument();
  });

  it("disables both sidebar queries on mobile viewports", () => {
    mockIsMobile = true;
    render(<NavbarOsmoPrice />);

    expect(getMarketAssetMock).toHaveBeenCalledWith(
      { findMinDenomOrSymbol: "OSMO" },
      { enabled: false }
    );
    expect(getAssetHistoricalPriceMock).toHaveBeenCalledWith(
      { coinMinimalDenom: "uosmo", timeFrame: "1D" },
      { enabled: false }
    );
  });
});
