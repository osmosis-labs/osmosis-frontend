// @ts-check
const path = require("path");

const { securityHeaders } = require("./config/security-headers");

/**
 * @type {import('next').NextConfig}
 **/
const config = {
  reactStrictMode: true,
  // Keep framework startup from creating or changing repository agent instructions.
  agentRules: false,
  reactCompiler: true,
  experimental: {
    // `yarn cf:build:profile` keeps Next's server chunks unminified so Cloudflare CPU/heap
    // profiles show their function names (Wrangler's source map stops at OpenNext's handler.mjs).
    // Regular builds minify: it saves ~260KB gzip of the Worker.
    serverMinification: process.env.CF_PROFILE !== "true",
  },
  env: {
    // Chain ids with a keyed EVM RPC provider (`EVM_RPC_URL_<chainId>`), so
    // the browser routes those chains through /api/evm-rpc. Only the ids are
    // exposed; the URLs carry API keys and stay server-side. An explicit list
    // is merged in, for builds (Cloudflare CI) whose RPC URLs are Worker
    // secrets only; a set EVM_RPC_URL_<id> is never dropped by a stale list.
    NEXT_PUBLIC_EVM_RPC_PROXY_CHAIN_IDS: [
      ...new Set([
        ...(process.env.NEXT_PUBLIC_EVM_RPC_PROXY_CHAIN_IDS ?? "")
          .split(",")
          .map((id) => id.trim())
          .filter((id) => /^\d+$/.test(id)),
        ...Object.keys(process.env)
          .map((name) => /^EVM_RPC_URL_(\d+)$/.exec(name))
          .filter((match) => match && process.env[match[0]]?.trim())
          .map((match) => match?.[1] ?? ""),
      ]),
    ].join(","),
  },
  // CI type-checks (`yarn typecheck`) every push, including tests that Next does not check.
  typescript: {
    ignoreBuildErrors: true,
  },
  // isows and uncrypto resolve to a different entry under the Cloudflare `workerd` export condition
  // than under Node, so Next's file tracing only copies their Node entrypoints. Keeping them external
  // lets OpenNext copy the whole package and rewrite the exports for `workerd`.
  serverExternalPackages: ["isows", "uncrypto"],
  // Exclude build-time tools, native image binaries (Cloudflare Images handles `/_next/image`),
  // and static public assets from standalone NFT tracing so `Collecting build traces` skips them.
  outputFileTracingExcludes: {
    "*": [
      "**/node_modules/babel-plugin-react-compiler/**",
      "**/node_modules/sharp/**",
      "**/node_modules/@img/**",
      "**/node_modules/@swc/core*/**",
      "**/node_modules/esbuild/**",
      "**/node_modules/wrangler/**",
      "**/node_modules/workerd/**",
      "**/node_modules/typescript/**",
      "**/node_modules/oxlint*/**",
      "**/node_modules/oxfmt*/**",
      "**/node_modules/jest*/**",
      "**/node_modules/playwright*/**",
      "./public/tokens/generated/**",
      "./public/tradingview/**",
      "./public/datafeeds/**",
    ],
  },
  images: {
    // Preserve the Next 15 cache interval and 16px icons across the default changes in Next 16.
    minimumCacheTTL: 60,
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "app.osmosis.zone",
      },
      {
        protocol: "https",
        hostname: "raw.githubusercontent.com",
      },
    ],
  },
  // Node development/start uses the local API Worker. Deployed Cloudflare requests
  // reach the API service binding in worker.ts before OpenNext handles rewrites.
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: "http://127.0.0.1:8787/api/:path*",
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/apps",
        destination: "/",
        permanent: false,
      },
    ];
  },
  async headers() {
    return [
      // Each response must match exactly one of these two rules: a second CSP
      // header would be enforced alongside the first, not instead of it.
      {
        source: "/:path((?!wormhole$).*)",
        headers: securityHeaders({
          mode: process.env.CSP_MODE || undefined,
          isDev: process.env.NODE_ENV === "development",
        }),
      },
      {
        source: "/wormhole",
        headers: securityHeaders({
          mode: process.env.CSP_MODE || undefined,
          isDev: process.env.NODE_ENV === "development",
          wormholeConnect: true,
        }),
      },
      {
        source: "/favicon.ico",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=864000", // Cache for 10 days
          },
        ],
      },
    ];
  },
  webpack(config, { isServer, webpack }) {
    /**
     * Split the generated asset and chain lists (~3MB raw) out of the _app chunk into their own
     * chunks. Their content hash then only changes when the lists are regenerated with new data,
     * so returning visitors keep them cached across deploys that only touch app code.
     */
    if (!isServer && config.optimization.splitChunks) {
      config.optimization.splitChunks.cacheGroups = {
        ...config.optimization.splitChunks.cacheGroups,
        assetLists: {
          test: /[\\/]config[\\/]generated[\\/]asset-lists\.ts$/,
          name: "asset-lists",
          chunks: "all",
          priority: 50,
          enforce: true,
        },
        clientAssetLists: {
          test: /[\\/]config[\\/]generated[\\/]client-asset-lists\.ts$/,
          name: "client-asset-lists",
          chunks: "all",
          priority: 50,
          enforce: true,
        },
        chainList: {
          test: /[\\/]config[\\/]generated[\\/]chain-list\.ts$/,
          name: "chain-list",
          chunks: "all",
          priority: 50,
          enforce: true,
        },
        clientChainList: {
          test: /[\\/]config[\\/]generated[\\/]client-chain-list\.ts$/,
          name: "client-chain-list",
          chunks: "all",
          priority: 50,
          enforce: true,
        },
      };
    }

    /**
     * Add sprite.svg to bundle and append hash to revalidate cache when content changes.
     */
    config.module.rules.push({
      test: [/sprite\.svg$/],
      type: "asset/resource",
    });

    /**
     * Avoid using next-image-loader for sprite.svg as it cannot be compiled successfully given
     * it uses a different svg syntax.
     */
    const fileLoaderRule = config.module.rules.find((rule) => {
      if (rule.test && Array.isArray(rule.test)) {
        return rule.test.some((exp) => exp.test(".svg"));
      }

      return rule.test && rule.test.test(".svg");
    });

    fileLoaderRule.exclude = /sprite\.svg$/;

    // Replace libsodium with a no-op API. It is only imported from within cosmJS to support
    // argon2i and ed25519, both functionalities which in the context of Cosmos would only get used within
    // an extension wallet. Libsodium is ~190kb gzipped, 500kb parsed, so this meaningfully reduces client load.
    // Our CosmJS (>=0.36) no longer uses libsodium, but the CosmJS 0.31 copies pulled in by
    // @0xsquid/sdk still does.
    //
    // It should never be getting used. This is copied from what Keplr does:
    // https://github.com/chainapsis/keplr-wallet/blob/master/package.json#L103-L104
    config.resolve = {
      ...config.resolve,
      alias: {
        ...config.resolve.alias,
        // Keplr's Starknet key methods are unused by this app.
        starknet$: path.resolve(__dirname, "etc", "noop", "index.js"),
        libsodium: path.resolve(__dirname, "etc", "noop", "index.js"),
        "libsodium-wrappers": path.resolve(
          __dirname,
          "etc",
          "noop",
          "index.js"
        ),
        "libsodium-sumo": path.resolve(__dirname, "etc", "noop", "index.js"),
        "libsodium-wrappers-sumo": path.resolve(
          __dirname,
          "etc",
          "noop",
          "index.js"
        ),
        // bip39 is only used in the context of the extension wallet, so we can replace it.
        // replacing it with a no-op breaks build, so we can at least replace it with a lighter weight version for now.
        // ideally this becomes replaced with an API-compatible no-op.
        bip39: path.resolve(__dirname, "../../node_modules/bip39-light"),
      },
    };

    // CosmJS replaced libsodium with @noble/curves (ed25519), @noble/ciphers
    // (xchacha20poly1305) and @noble/hashes (argon2id); since 0.39 each lives in its own module.
    // Stub those modules like the libsodium aliases above so they stay out of the client bundle.
    // Only these files are replaced: other packages need the real @noble/*. Ed25519, Argon2id
    // and Xchacha20poly1305Ietf from @cosmjs/crypto are therefore unavailable client-side,
    // exactly as they were with libsodium stubbed. None of them is used for signing.
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(
        /@cosmjs[\\/]crypto[\\/]build[\\/](argon2|ed25519|xchacha20poly1305)\.js$/,
        path.resolve(__dirname, "etc", "noop", "index.js")
      )
    );

    // viem >=2.5x's `viem/chains` barrel (there are no per-chain entry points) reaches ox's
    // Tempo salt-mining worker pool, which loads `node:worker_threads` through a variable
    // `import(id)`. Webpack flags that expression when parsing the module, but nothing here
    // uses Tempo and both packages are `sideEffects: false`, so it is tree-shaken out. Only that
    // module's "Critical dependency" warning is ignored.
    config.ignoreWarnings = [
      ...(config.ignoreWarnings ?? []),
      {
        module:
          /[\\/]ox[\\/]_esm[\\/]tempo[\\/]internal[\\/]virtualMasterPool\.js$/,
        message:
          /Critical dependency: the request of a dependency is an expression/,
      },
    ];

    // Server builds swap browser-only loaders for their `.server.ts` stand-ins:
    // no EVM connectors, unavailable wallet installers, and English-only translations.
    // This keeps wallet SDKs and dynamically imported locale catalogs out of the Worker.
    if (isServer) {
      // Bundle @keplr-wallet/crypto on the server instead of loading it from node_modules, so the
      // starknet stub above applies there too. Nothing server-side uses its Starknet key methods.
      // `transpilePackages` would do this, but it also makes the client build downlevel the
      // workspace packages, which breaks the codecs' `(value?.toString)()` calls on BigInts.
      const bundledOnServer = /^@keplr-wallet\/crypto(\/|$)/;
      config.externals = []
        .concat(config.externals)
        .map((external) =>
          typeof external === "function"
            ? (/** @type {any} */ data, /** @type {any[]} */ ...rest) =>
                bundledOnServer.test(data.request)
                  ? Promise.resolve()
                  : external(data, ...rest)
            : external
        );

      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /config[\\/](wagmi-connectors|wallet-installers|language-loader)$/,
          (resource) => {
            const name = path.basename(resource.request);
            resource.request = path.resolve(
              __dirname,
              "config",
              `${name}.server.ts`
            );
          }
        )
      );
    }

    return config;
  },
};

const withBundleAnalyzer = require("@next/bundle-analyzer")({
  enabled: process.env.ANALYZE === "true",
  openAnalyzer: process.env.CI !== "true",
});

module.exports = withBundleAnalyzer(config);
