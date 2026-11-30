import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

import {
  CLIENT_FLAG_KEYS,
  type ClientFlags,
  FALLBACK_CLIENT_FLAGS,
} from "~/config/feature-flags";
import { useFeatureFlags } from "~/hooks/use-feature-flags";

// setup-tests.ts mocks this hook for every other test.
jest.unmock("~/hooks/use-feature-flags");

let mockIsMobile = false;
jest.mock("~/hooks", () => ({
  useWindowSize: () => ({ isMobile: mockIsMobile }),
}));

const CACHE_KEY = "osmosis-feature-flags";

const allFlags = (value: boolean) =>
  Object.fromEntries(
    Object.keys(CLIENT_FLAG_KEYS).map((flag) => [flag, value])
  ) as ClientFlags;

const originalFetch = global.fetch;
let fetchMock: jest.Mock;

function serve(body: unknown, status = 200) {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })
  );
}

function renderFlags() {
  const client = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0 } },
  });
  const wrapper = ({ children }: { children?: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const result = renderHook(() => useFeatureFlags(), { wrapper });
  return { ...result, client };
}

beforeEach(() => {
  mockIsMobile = false;
  localStorage.removeItem(CACHE_KEY);
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

it("leaves every flag undefined until /api/flags answers", async () => {
  serve({ flags: allFlags(true), missing: [] });
  const { result, client } = renderFlags();

  expect(result.current._isInitialized).toBe(false);
  expect(result.current.limitOrders).toBeUndefined();

  await waitFor(() => expect(result.current._isInitialized).toBe(true));
  expect(result.current.limitOrders).toBe(true);
  expect(fetchMock).toHaveBeenCalledWith("/api/flags", { cache: "no-store" });
  client.clear();
});

it("caches the served flags for when the route cannot be read", async () => {
  serve({ flags: { ...allFlags(true), staking: false }, missing: [] });
  const { result, client } = renderFlags();
  await waitFor(() => expect(result.current._isInitialized).toBe(true));
  client.clear();

  expect(JSON.parse(localStorage.getItem(CACHE_KEY)!).staking).toBe(false);

  serve({ error: "down" }, 503);
  const second = renderFlags();
  await waitFor(() => expect(second.result.current._isInitialized).toBe(true));
  expect(second.result.current.staking).toBe(false);
  second.client.clear();
});

it("falls back to the production defaults with no cache", async () => {
  serve({ error: "down" }, 503);
  const { result, client } = renderFlags();

  await waitFor(() => expect(result.current._isInitialized).toBe(true));
  expect(result.current.staking).toBe(FALLBACK_CLIENT_FLAGS.staking);
  expect(result.current.solanaSkipRoutes).toBe(
    FALLBACK_CLIENT_FLAGS.solanaSkipRoutes
  );
  client.clear();
});

it("rejects a response missing a flag", async () => {
  const { staking: _staking, ...partial } = allFlags(true);
  serve({ flags: partial, missing: [] });
  const { result, client } = renderFlags();

  await waitFor(() => expect(result.current._isInitialized).toBe(true));
  // Fallback, not the partial response.
  expect(result.current.staking).toBe(FALLBACK_CLIENT_FLAGS.staking);
  expect(localStorage.getItem(CACHE_KEY)).toBeNull();
  client.clear();
});

it("keeps a missing flag off outside local development", async () => {
  serve({ flags: allFlags(false), missing: ["staking"] });
  const { result, client } = renderFlags();

  await waitFor(() => expect(result.current._isInitialized).toBe(true));
  expect(result.current.staking).toBe(false);
  client.clear();
});

it("turns 1-Click Trading off on mobile and without fee simulation", async () => {
  serve({ flags: allFlags(true), missing: [] });
  const desktop = renderFlags();
  await waitFor(() => expect(desktop.result.current._isInitialized).toBe(true));
  expect(desktop.result.current.oneClickTrading).toBe(true);
  desktop.client.clear();

  mockIsMobile = true;
  const mobile = renderFlags();
  await waitFor(() => expect(mobile.result.current._isInitialized).toBe(true));
  expect(mobile.result.current.oneClickTrading).toBe(false);
  mobile.client.clear();

  mockIsMobile = false;
  serve({
    flags: { ...allFlags(true), swapToolSimulateFee: false },
    missing: [],
  });
  const noSim = renderFlags();
  await waitFor(() => expect(noSim.result.current._isInitialized).toBe(true));
  expect(noSim.result.current.oneClickTrading).toBe(false);
  noSim.client.clear();
});

it("serves the cached flags, not yet initialized, until /api/flags answers", async () => {
  localStorage.setItem(
    CACHE_KEY,
    JSON.stringify({ ...allFlags(true), limitOrders: false })
  );
  let answer: (response: Response) => void = () => {};
  fetchMock.mockReturnValue(new Promise<Response>((r) => (answer = r)));
  const { result, client } = renderFlags();

  expect(result.current._isInitialized).toBe(false);
  expect(result.current.limitOrders).toBe(false);
  expect(result.current.inGivenOut).toBe(true);

  answer(
    new Response(JSON.stringify({ flags: allFlags(true), missing: [] }), {
      headers: { "Content-Type": "application/json" },
    })
  );
  await waitFor(() => expect(result.current._isInitialized).toBe(true));
  expect(result.current.limitOrders).toBe(true);
  client.clear();
});

it("falls back at once on a 4xx instead of retrying", async () => {
  serve({ error: "Not found" }, 404);
  const { result, client } = renderFlags();

  await waitFor(() => expect(result.current._isInitialized).toBe(true));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(result.current.inGivenOut).toBe(FALLBACK_CLIENT_FLAGS.inGivenOut);
  client.clear();
});

it("retries a 5xx twice before falling back", async () => {
  serve({ error: "down" }, 503);
  const { result, client } = renderFlags();

  await waitFor(() => expect(result.current._isInitialized).toBe(true));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  client.clear();
});
