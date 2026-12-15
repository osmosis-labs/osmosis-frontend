import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { renderToString } from "react-dom/server";

import { NavbarOsmoPrice } from "~/components/navbar-osmo-price";

jest.mock("~/hooks", () => ({
  ...jest.requireActual("~/hooks/window/use-window-size"),
  useFeatureFlags: () => ({ sidebarOsmoChangeAndChart: true }),
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock("~/hooks/bridge", () => ({ useBridgeStore: () => jest.fn() }));
jest.mock("~/hooks/use-wallet", () => ({
  useWallet: () => ({ isWalletConnected: false }),
}));
jest.mock("~/components/chart/sparkline", () => ({ Sparkline: () => null }));
jest.mock("~/components/ui/entity-image", () => ({ EntityImage: () => null }));

const mockMarket = jest.fn(async () => null);
const mockHistory = jest.fn(async () => []);

jest.mock("~/utils/trpc", () => ({
  api: {
    edge: {
      assets: {
        getMarketAsset: {
          useQuery: (_: unknown, { enabled }: { enabled: boolean }) =>
            useQuery({ queryKey: ["market"], queryFn: mockMarket, enabled }),
        },
        getAssetHistoricalPrice: {
          useQuery: (_: unknown, { enabled }: { enabled: boolean }) =>
            useQuery({ queryKey: ["history"], queryFn: mockHistory, enabled }),
        },
      },
    },
  },
}));

it("skips sidebar requests during mobile hydration and starts them on desktop", () => {
  const originalWidth = window.innerWidth;
  const client = new QueryClient();
  try {
    Object.assign(window, { innerWidth: 390 });
    const sidebar = (
      <QueryClientProvider client={client}>
        <NavbarOsmoPrice />
      </QueryClientProvider>
    );
    const container = document.createElement("div");
    container.innerHTML = renderToString(sidebar);
    render(sidebar, { container, hydrate: true });
    expect(mockMarket).not.toHaveBeenCalled();
    expect(mockHistory).not.toHaveBeenCalled();

    act(() => {
      Object.assign(window, { innerWidth: 1024 });
      window.dispatchEvent(new Event("resize"));
    });
    expect(mockMarket).toHaveBeenCalledTimes(1);
    expect(mockHistory).toHaveBeenCalledTimes(1);
  } finally {
    Object.assign(window, { innerWidth: originalWidth });
    client.clear();
  }
});
