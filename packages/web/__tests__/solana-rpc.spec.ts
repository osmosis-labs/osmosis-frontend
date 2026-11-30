import { http, HttpResponse } from "msw";

import { fakeFlagship } from "~/__tests__/flagship";
import { server } from "~/__tests__/msw";
import { solanaRpcHandler } from "~/server/api-handlers/solana-rpc";
import { setFlagshipBinding } from "~/utils/server-flags";

const PUBLIC_RPC = "https://api.mainnet-beta.solana.com";
const KEYED_RPC = "https://solana-provider.test/?api-key=secret";
const APP_HOST = "app.test";

/** A same-origin browser POST, as the app's pages send it. */
function post(
  body: unknown,
  headers: Record<string, string> = {},
  { origin = `https://${APP_HOST}` }: { origin?: string | null } = {}
) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Request(`https://${APP_HOST}/api/solana-rpc`, {
    method: "POST",
    headers: {
      host: APP_HOST,
      ...(origin ? { origin } : {}),
      ...headers,
    },
    body: text,
  });
}

const allowedRequest = {
  jsonrpc: "2.0",
  id: 7,
  method: "getSignatureStatuses",
  params: [["sig"]],
};

/** Captures whether anything reached the public RPC. */
function spyOnPublicRpc() {
  const calls: unknown[] = [];
  server.use(
    http.post(PUBLIC_RPC, async ({ request }) => {
      calls.push(await request.json());
      return HttpResponse.json({ jsonrpc: "2.0", id: 7, result: { ok: true } });
    })
  );
  return calls;
}

beforeEach(() => {
  // Every test runs with the flag on unless it says otherwise.
  setFlagshipBinding(fakeFlagship({ "solana-skip-routes": true }));
});

afterEach(() => {
  delete process.env.SOLANA_RPC_URL;
  setFlagshipBinding(undefined);
});

it("rejects non-POST requests", async () => {
  const result = await solanaRpcHandler({ method: "GET" } as Request);
  expect(result.status).toBe(405);
});

describe("solana-skip-routes flag gate", () => {
  it("answers 404 and never contacts the RPC while the flag is off", async () => {
    setFlagshipBinding(fakeFlagship({ "solana-skip-routes": false }));
    const calls = spyOnPublicRpc();

    const result = await solanaRpcHandler(post(allowedRequest));

    expect(result.status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("forwards once the flag is on", async () => {
    spyOnPublicRpc();

    const result = await solanaRpcHandler(post(allowedRequest));

    expect(result.status).toBe(200);
  });

  it.each([
    ["the flag is missing from the app", fakeFlagship({})],
    [
      "Flagship cannot evaluate it",
      fakeFlagship({ "solana-skip-routes": "GENERAL" }),
    ],
    [
      "the flag is not a boolean",
      fakeFlagship({ "solana-skip-routes": "TYPE_MISMATCH" }),
    ],
    ["the binding throws", fakeFlagship({ "solana-skip-routes": "throw" })],
    ["the Worker has no binding", undefined],
  ])("fails closed when %s", async (_case, binding) => {
    setFlagshipBinding(binding);
    const calls = spyOnPublicRpc();

    const result = await solanaRpcHandler(post(allowedRequest));

    expect(result.status).toBe(404);
    expect(calls).toHaveLength(0);
  });
});

describe("same-origin check", () => {
  it("refuses a request without an Origin", async () => {
    const calls = spyOnPublicRpc();

    const result = await solanaRpcHandler(
      post(allowedRequest, {}, { origin: null })
    );

    expect(result.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("refuses the same host over another scheme", async () => {
    const calls = spyOnPublicRpc();

    const result = await solanaRpcHandler(
      post(allowedRequest, {}, { origin: `http://${APP_HOST}` })
    );

    expect(result.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("refuses a request from another site", async () => {
    const calls = spyOnPublicRpc();

    const result = await solanaRpcHandler(
      post(allowedRequest, {}, { origin: "https://evil.test" })
    );

    expect(result.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("accepts the public host forwarded by the CDN", async () => {
    spyOnPublicRpc();

    const result = await solanaRpcHandler(
      post(
        allowedRequest,
        { "x-forwarded-host": "app.osmosis.zone", host: "deployment.internal" },
        { origin: "https://app.osmosis.zone" }
      )
    );

    expect(result.status).toBe(200);
  });

  it("refuses a spoofed foreign x-forwarded-host", async () => {
    const calls = spyOnPublicRpc();

    const result = await solanaRpcHandler(
      post(
        allowedRequest,
        { "x-forwarded-host": "evil.test" },
        { origin: "https://evil.test" }
      )
    );

    expect(result.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("falls back to a same-origin Referer", async () => {
    spyOnPublicRpc();

    const result = await solanaRpcHandler(
      post(
        allowedRequest,
        { referer: `https://${APP_HOST}/?tab=deposit` },
        { origin: null }
      )
    );

    expect(result.status).toBe(200);
  });
});

it("rejects a method outside the allowlist", async () => {
  const result = await solanaRpcHandler(
    post({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: [] })
  );
  expect(result.status).toBe(400);
  expect(await result.json()).toEqual({ error: "Method not allowed" });
});

it("rejects batch requests", async () => {
  const result = await solanaRpcHandler(
    post([{ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [] }])
  );
  expect(result.status).toBe(400);
});

it("rejects invalid JSON and oversized bodies", async () => {
  expect((await solanaRpcHandler(post("{not json"))).status).toBe(400);
  expect((await solanaRpcHandler(post("x".repeat(17 * 1024)))).status).toBe(
    413
  );
});

it("rejects a declared oversize body without reading it", async () => {
  const request = post("{}", { "content-length": String(17 * 1024) });
  expect((await solanaRpcHandler(request)).status).toBe(413);
  expect(request.bodyUsed).toBe(false);
});

it("measures the body limit in bytes, not UTF-16 code units", async () => {
  // 6k three-byte characters: under the limit in string length (6144),
  // over it in UTF-8 bytes (18432).
  expect((await solanaRpcHandler(post("€".repeat(6 * 1024)))).status).toBe(413);
});

it("forwards an allowed request to the public RPC when no provider is configured", async () => {
  const calls = spyOnPublicRpc();

  const result = await solanaRpcHandler(post(allowedRequest));

  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({
    jsonrpc: "2.0",
    id: 7,
    result: { ok: true },
  });
  expect(calls).toEqual([allowedRequest]);
});

it("uses SOLANA_RPC_URL when set and never echoes it on failure", async () => {
  process.env.SOLANA_RPC_URL = KEYED_RPC;
  server.use(
    http.post("https://solana-provider.test/", () =>
      HttpResponse.json({}, { status: 503 })
    )
  );

  const result = await solanaRpcHandler(
    post({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: ["x"] })
  );

  expect(result.status).toBe(502);
  const body = JSON.stringify(await result.json());
  expect(body).not.toContain("secret");
  expect(body).not.toContain("solana-provider.test");
});
