import {
  defineCloudflareConfig,
  type OpenNextConfig,
} from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import doQueue from "@opennextjs/cloudflare/overrides/queue/do-queue";

const config: OpenNextConfig = {
  ...defineCloudflareConfig({
    incrementalCache: r2IncrementalCache,
    queue: doQueue,
  }),
  // OpenNext 1.21 (@opennextjs/aws 4.3) caches a `getStaticProps` `notFound: true` in R2
  // by default. `/assets/[...denom]` returns it for any unknown denom, so random paths
  // would grow the cache without bound: keep deleting instead of writing those entries.
  cachePagesNotFound: false,
};

export default config;
