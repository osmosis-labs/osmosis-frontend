/**
 * @jest-environment node
 */
import { fakeFlagship } from "~/__tests__/flagship";
import { CLIENT_FLAG_KEYS } from "~/config/feature-flags";
import { flagsHandler } from "~/server/api-handlers/flags";
import { setFlagshipBinding } from "~/utils/server-flags";

const get = () => new Request("https://app.test/api/flags");

afterEach(() => setFlagshipBinding(undefined));

it("serves every client flag by its Flagship key, uncached", async () => {
  const allOn = Object.fromEntries(
    Object.values(CLIENT_FLAG_KEYS).map((key) => [key, true])
  );
  setFlagshipBinding(fakeFlagship({ ...allOn, "limit-orders": false }));

  const response = await flagsHandler(get());
  const body = await response.json();

  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(body.missing).toEqual([]);
  expect(body.flags.limitOrders).toBe(false);
  expect(body.flags.staking).toBe(true);
  expect(Object.keys(body.flags).sort()).toEqual(
    Object.keys(CLIENT_FLAG_KEYS).sort()
  );
});

it("reports flags the app lacks as off and missing", async () => {
  setFlagshipBinding(fakeFlagship({ staking: true }));

  const body = await (await flagsHandler(get())).json();

  expect(body.flags.staking).toBe(true);
  expect(body.flags.limitOrders).toBe(false);
  expect(body.missing).toContain("limitOrders");
  expect(body.missing).not.toContain("staking");
});

it("serves a flag that fails to evaluate as off, not missing", async () => {
  setFlagshipBinding(
    fakeFlagship({ staking: "GENERAL", "limit-orders": true })
  );

  const response = await flagsHandler(get());
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body.flags.staking).toBe(false);
  expect(body.flags.limitOrders).toBe(true);
  expect(body.missing).not.toContain("staking");
});

it.each([
  [
    "every evaluation throws",
    {
      getBooleanDetails: async () => {
        throw new Error("binding unavailable");
      },
    },
  ],
  ["the Worker has no binding", undefined],
])("answers 503 instead of all-off flags when %s", async (_case, binding) => {
  setFlagshipBinding(binding);

  const response = await flagsHandler(get());

  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it("never exposes server-only flags", async () => {
  setFlagshipBinding(fakeFlagship({ "evm-rpc-proxy": true }));

  const body = await (await flagsHandler(get())).json();

  expect(body.flags).not.toHaveProperty("evmRpcProxy");
  expect(JSON.stringify(body)).not.toContain("evm-rpc-proxy");
});

it("rejects other methods", async () => {
  const response = await flagsHandler(
    new Request("https://app.test/api/flags", { method: "POST" })
  );
  expect(response.status).toBe(405);
});
