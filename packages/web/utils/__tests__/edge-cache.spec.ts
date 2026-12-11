/**
 * @jest-environment node
 */
import {
  EDGE_CACHE_STATUS_HEADER,
  IMAGE_BROWSER_TTL_SECONDS,
  IMAGE_EDGE_TTL_SECONDS,
  imageCacheKey,
  sharedMaxAge,
  withApiEdgeCache,
  withImageEdgeCache,
} from "~/utils/edge-cache";

const POOLS_URL = "https://app.test/api/pools";

/** An in-memory stand-in for the Workers Cache API, keyed by URL. */
class MemoryCache {
  readonly entries = new Map<string, Response>();
  matchError: Error | undefined;

  async match(request: Request) {
    if (this.matchError) throw this.matchError;
    return this.entries.get(request.url)?.clone();
  }

  async put(request: Request, response: Response) {
    this.entries.set(request.url, response);
  }
}

function setup(
  respond: (request: Request) => Response = () =>
    new Response("pools", {
      headers: { "cache-control": "public, s-maxage=60" },
    }),
  wrap: typeof withApiEdgeCache = withApiEdgeCache
) {
  const cache = new MemoryCache();
  const pending: Promise<unknown>[] = [];
  const handler = jest.fn(async (request: Request) => respond(request));
  const fetch = wrap(handler, cache as unknown as Cache, (promise) => {
    pending.push(promise);
  });
  return {
    cache,
    handler,
    fetch: async (url: string, init?: RequestInit) => {
      const response = await fetch(new Request(url, init));
      await Promise.all(pending);
      return response;
    },
  };
}

describe("withApiEdgeCache", () => {
  it("treats a cache read failure as a miss", async () => {
    const { fetch, handler, cache } = setup();
    cache.matchError = new Error("cache down");

    const response = await fetch(POOLS_URL);

    expect(response.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("MISS");
    expect(await response.text()).toBe("pools");
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("serves repeat GETs of a shared API response from the cache", async () => {
    const { fetch, handler } = setup();

    const miss = await fetch(POOLS_URL);
    expect(miss.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("MISS");
    expect(await miss.text()).toBe("pools");

    const hit = await fetch(POOLS_URL);
    expect(hit.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("HIT");
    expect(await hit.text()).toBe("pools");
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("keeps s-maxage for the cache but strips it for browsers", async () => {
    const { fetch, cache } = setup(
      () =>
        new Response("gauges", {
          headers: {
            "cache-control": "public, s-maxage=900, stale-while-revalidate",
          },
        })
    );

    const response = await fetch("https://app.test/api/active-gauges");

    expect(response.headers.get("cache-control")).toBe("public");
    expect(
      cache.entries
        .get("https://app.test/api/active-gauges")
        ?.headers.get("cache-control")
    ).toBe("public, s-maxage=900");
  });

  it("keys tRPC URLs on query parameters and strips unknown params on fixed routes", async () => {
    const { fetch, handler } = setup();

    await fetch(
      "https://app.test/api/edge-trpc-assets/assets.getMarketAsset?input=a"
    );
    await fetch(
      "https://app.test/api/edge-trpc-assets/assets.getMarketAsset?input=b"
    );
    expect(handler).toHaveBeenCalledTimes(2);

    // Arbitrary query params must not bust /api/active-gauges or /api/pools
    await fetch("https://app.test/api/active-gauges?bust=1");
    await fetch("https://app.test/api/active-gauges?bust=2");
    expect(handler).toHaveBeenCalledTimes(3);

    await fetch(`${POOLS_URL}?bust=1`);
    await fetch(`${POOLS_URL}?bust=2`);
    expect(handler).toHaveBeenCalledTimes(4);

    await fetch(`${POOLS_URL}?min_liquidity=100`);
    expect(handler).toHaveBeenCalledTimes(5);
  });

  it("answers HEAD from a cached GET without a body", async () => {
    const { fetch, handler } = setup();

    await fetch(POOLS_URL);
    const head = await fetch(POOLS_URL, { method: "HEAD" });

    expect(head.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("HIT");
    expect(head.body).toBeNull();
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("does not poison the GET cache when a HEAD request misses", async () => {
    const { fetch, handler, cache } = setup(
      (req) =>
        new Response(req.method === "HEAD" ? null : "pools", {
          headers: { "cache-control": "public, s-maxage=60" },
        })
    );

    const head = await fetch(POOLS_URL, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(cache.entries.size).toBe(0);

    const get = await fetch(POOLS_URL);
    expect(get.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("MISS");
    expect(await get.text()).toBe("pools");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("bypasses the cache for trpc-batch-mode: stream requests", async () => {
    const { fetch, handler } = setup();
    const url =
      "https://app.test/api/edge-trpc-assets/assets.getMarketAsset?input=a";

    await fetch(url);
    const streamed = await fetch(url, {
      headers: { "trpc-batch-mode": "stream" },
    });
    const trpcJsonl = await fetch(
      "https://app.test/api/edge-trpc-assets/assets.getMarketAsset?batch=1",
      { headers: { "trpc-accept": "application/jsonl" } }
    );
    const acceptJsonl = await fetch(
      "https://app.test/api/edge-trpc-assets/assets.getMarketAsset?batch=1",
      { headers: { accept: "application/jsonl" } }
    );

    expect(streamed.headers.has(EDGE_CACHE_STATUS_HEADER)).toBe(false);
    expect(trpcJsonl.headers.has(EDGE_CACHE_STATUS_HEADER)).toBe(false);
    expect(acceptJsonl.headers.has(EDGE_CACHE_STATUS_HEADER)).toBe(false);
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it("preserves duplicate query parameter order in cache keys", async () => {
    const { fetch, handler } = setup();

    await fetch(
      "https://app.test/api/edge-trpc-assets/assets.getMarketAsset?input=A&input=B"
    );
    const reversed = await fetch(
      "https://app.test/api/edge-trpc-assets/assets.getMarketAsset?input=B&input=A"
    );

    expect(reversed.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("MISS");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a POST", POOLS_URL, { method: "POST", body: "{}" }],
    ["a page", "https://app.test/pools", {}],
    ["an authorized request", POOLS_URL, { headers: { authorization: "x" } }],
    [
      "a client the middleware blocks",
      POOLS_URL,
      { headers: { "user-agent": "python-requests/2.31" } },
    ],
  ])("passes %s straight through", async (_, url, init) => {
    const { fetch, handler, cache } = setup();

    await fetch(url, init);
    const second = await fetch(url, init);

    expect(handler).toHaveBeenCalledTimes(2);
    expect(second.headers.has(EDGE_CACHE_STATUS_HEADER)).toBe(false);
    expect(cache.entries.size).toBe(0);
  });

  it("serves a blocked client from the handler even when the URL is cached", async () => {
    const { fetch, handler } = setup((request) =>
      request.headers.get("user-agent")?.includes("python-requests")
        ? new Response("Forbidden", { status: 403 })
        : new Response("pools", {
            headers: { "cache-control": "public, s-maxage=60" },
          })
    );

    await fetch(POOLS_URL);
    const blocked = await fetch(POOLS_URL, {
      headers: { "user-agent": "python-requests/2.31" },
    });

    expect(blocked.status).toBe(403);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("serves stale responses immediately and refreshes in the background during stale-while-revalidate", async () => {
    let now = 1_700_000_000_000;
    const nowSpy = jest.spyOn(Date, "now").mockImplementation(() => now);

    let version = 0;
    const { fetch, handler, cache } = setup(
      () =>
        new Response(`pools-v${++version}`, {
          headers: {
            "cache-control": "public, s-maxage=10, stale-while-revalidate=60",
          },
        })
    );

    const miss = await fetch(POOLS_URL);
    expect(miss.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("MISS");
    expect(miss.headers.has("x-edge-cache-stale-at")).toBe(false);
    expect(await miss.text()).toBe("pools-v1");
    expect(cache.entries.get(POOLS_URL)?.headers.get("cache-control")).toBe(
      "public, s-maxage=70"
    );

    // Still fresh at +5s
    now += 5_000;
    const hit = await fetch(POOLS_URL);
    expect(hit.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("HIT");
    expect(await hit.text()).toBe("pools-v1");
    expect(handler).toHaveBeenCalledTimes(1);

    // Past s-maxage (+11s) -> serves STALE immediately and refreshes via waitUntil
    now += 6_000;
    const stale = await fetch(POOLS_URL);
    expect(stale.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("STALE");
    expect(stale.headers.has("x-edge-cache-stale-at")).toBe(false);
    expect(await stale.text()).toBe("pools-v1");
    expect(handler).toHaveBeenCalledTimes(2);

    // Subsequent hit gets the freshly revalidated v2 entry
    const refreshed = await fetch(POOLS_URL);
    expect(refreshed.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("HIT");
    expect(await refreshed.text()).toBe("pools-v2");
    expect(handler).toHaveBeenCalledTimes(2);

    nowSpy.mockRestore();
  });

  it("leaves responses it does not cache untouched", async () => {
    const { fetch, cache } = setup(
      () =>
        new Response("user data", {
          headers: { "cache-control": "private, max-age=10" },
        })
    );

    const response = await fetch(POOLS_URL);

    expect(response.headers.get("cache-control")).toBe("private, max-age=10");
    expect(response.headers.has(EDGE_CACHE_STATUS_HEADER)).toBe(false);
    expect(cache.entries.size).toBe(0);
  });
});

const IMAGE_URL =
  "https://app.test/_next/image?url=https%3A%2F%2Fcdn.test%2Fosmo.png&w=64&q=75";
const WEBP = { headers: { accept: "image/avif,image/webp,*/*" } };

function image(contentType = "image/webp", status = 200) {
  return new Response("pixels", {
    status,
    headers: { "content-type": contentType, vary: "Accept" },
  });
}

describe("withImageEdgeCache", () => {
  const setupImage = (respond: (request: Request) => Response) =>
    setup(respond, withImageEdgeCache);

  it("keeps a transformed image for repeat requests", async () => {
    const { fetch, handler, cache } = setupImage(() => image());

    const miss = await fetch(IMAGE_URL, WEBP);
    const hit = await fetch(IMAGE_URL, WEBP);

    expect(miss.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("MISS");
    expect(hit.headers.get(EDGE_CACHE_STATUS_HEADER)).toBe("HIT");
    expect(await hit.text()).toBe("pixels");
    expect(handler).toHaveBeenCalledTimes(1);
    const [stored] = cache.entries.values();
    expect(stored.headers.get("cache-control")).toBe(
      `public, s-maxage=${IMAGE_EDGE_TTL_SECONDS}`
    );
    expect(stored.headers.has("vary")).toBe(false);
  });

  it("tells browsers to cache it and that it varies by Accept", async () => {
    const { fetch } = setupImage(() => image());

    for (const response of [
      await fetch(IMAGE_URL, WEBP),
      await fetch(IMAGE_URL, WEBP),
    ]) {
      expect(response.headers.get("cache-control")).toBe(
        `public, max-age=${IMAGE_BROWSER_TTL_SECONDS}`
      );
      expect(response.headers.get("vary")).toBe("Accept");
    }
  });

  it("keeps formats negotiated from Accept apart", async () => {
    const { fetch, handler } = setupImage((request) =>
      image(
        request.headers.get("accept")?.includes("image/webp")
          ? "image/webp"
          : "image/png"
      )
    );

    await fetch(IMAGE_URL, WEBP);
    const png = await fetch(IMAGE_URL, { headers: { accept: "*/*" } });

    expect(png.headers.get("content-type")).toBe("image/png");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["an error", () => image("image/png", 400)],
    ["a non-image body", () => new Response("nope", { status: 200 })],
  ])("does not keep %s", async (_, respond) => {
    const { fetch, handler, cache } = setupImage(respond);

    await fetch(IMAGE_URL, WEBP);
    await fetch(IMAGE_URL, WEBP);

    expect(handler).toHaveBeenCalledTimes(2);
    expect(cache.entries.size).toBe(0);
  });
});

describe("imageCacheKey", () => {
  const url = new URL(IMAGE_URL);

  it.each([
    ["image/avif,image/webp,*/*", "image/avif,image/webp"],
    ["image/webp,*/*", "image/webp"],
    ["*/*", "none"],
    [null, "none"],
  ])("keys Accept %s by %s", (accept, formats) => {
    expect(
      new URL(imageCacheKey(url, accept)).searchParams.get("__accept")
    ).toBe(formats);
  });
});

describe("sharedMaxAge", () => {
  const response = (init: ResponseInit) => new Response("body", init);

  it.each([
    ["public, s-maxage=60", 60],
    ["S-MAXAGE=900, stale-while-revalidate", 900],
  ])("reads %s", (cacheControl, expected) => {
    expect(
      sharedMaxAge(response({ headers: { "cache-control": cacheControl } }))
    ).toBe(expected);
  });

  it.each<[string, ResponseInit]>([
    ["no Cache-Control", {}],
    ["only max-age", { headers: { "cache-control": "public, max-age=60" } }],
    ["s-maxage=0", { headers: { "cache-control": "s-maxage=0" } }],
    ["private", { headers: { "cache-control": "private, s-maxage=60" } }],
    ["no-store", { headers: { "cache-control": "no-store, s-maxage=60" } }],
    [
      "an error status",
      { status: 500, headers: { "cache-control": "s-maxage=60" } },
    ],
    [
      "a cookie",
      { headers: { "cache-control": "s-maxage=60", "set-cookie": "a=b" } },
    ],
    ["Vary: *", { headers: { "cache-control": "s-maxage=60", vary: "*" } }],
  ])("refuses %s", (_, init) => {
    expect(sharedMaxAge(response(init))).toBeUndefined();
  });
});
