/**
 * Cloudflare API Worker (`api-worker/wrangler.jsonc`). Serves `/api/*` outside the OpenNext pages
 * Worker. The pages Worker (`worker.ts`) forwards `/api/*` here over its `API` service binding.
 *
 * `installUpstreamCache` wraps this isolate's `fetch` so shared packages pick up the upstream
 * cache without a code change. The pages Worker never loads this module.
 */
import { runInRequestScope } from "../utils/request-scope";
import {
  type FlagshipBinding,
  setFlagshipBinding,
} from "../utils/server-flags";
import { handleApiRequest } from "./dispatch";
import { apiHandlers } from "./handlers";
import {
  applyUpstreamServerTiming,
  bindUpstreamCache,
  installUpstreamCache,
} from "./upstream-cache";

type WorkerContext = { waitUntil(promise: Promise<unknown>): void };
type WorkerEnv = { FLAGS?: FlagshipBinding };

installUpstreamCache();

const worker = {
  fetch(
    request: Request,
    env: WorkerEnv | undefined,
    ctx: WorkerContext
  ): Promise<Response> {
    // The same binding object on every request of this isolate; see utils/server-flags.ts.
    setFlagshipBinding(env?.FLAGS);
    // `caches.default` is the Workers runtime's shared cache for this location.
    // The API edge cache (`withApiEdgeCache`) and the upstream cache both use it;
    // they key on different URLs, so the entries do not collide.
    const cache = (caches as unknown as { default: Cache }).default;
    bindUpstreamCache(cache);
    const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise);
    // In-flight work in shared packages and the upstream cache stays within this request
    // (`utils/request-scope.ts`). Server-Timing is read while the scope is still open.
    return runInRequestScope(waitUntil, async () => {
      const response = await handleApiRequest(
        request,
        waitUntil,
        cache,
        apiHandlers
      );
      return applyUpstreamServerTiming(response);
    });
  },
};

export default worker;
