const nextJest = require("next/jest");

// Run in UTC like CI. Date tests build offsets relative to the local zone
// (e.g. `utcOffset(now.utcOffset() - 60)`), which degenerate in some zones:
// at UTC+1 that offset is 0, dayjs switches to UTC mode and drops it.
process.env.TZ = "UTC";

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files in your test environment
  dir: __dirname,
});

// Add any custom config to be passed to Jest
/** @type {import('jest').Config} */
const config = {
  // Add more setup options before each test is run
  setupFilesAfterEnv: ["<rootDir>/__tests__/setup-tests.ts"],
  testMatch: ["**/__tests__/?(*.)+(spec|test).[jt]s?(x)"],
  moduleNameMapper: {
    // Resolve absolute imports (matches `~/*` in tsconfig.json)
    "^~/(.*)$": "<rootDir>/$1",
    "^msw/node$": require.resolve("msw/node"),
    // v5 exports only an `import` condition, which Jest's CJS resolver skips.
    "^lightweight-charts$":
      "<rootDir>/../../node_modules/lightweight-charts/dist/lightweight-charts.production.mjs",
  },
  watchPlugins: [
    "jest-watch-typeahead/filename",
    "jest-watch-typeahead/testname",
  ],
  testEnvironment: "../../jsdom-extended.js",
  testEnvironmentOptions: {
    customExportConditions: [""],
  },
  testPathIgnorePatterns: ["e2e"],
  // Build outputs hold copies of the workspace packages (`.next/standalone`,
  // OpenNext's `.open-next`). Left in the haste map they either collide
  // ("several different files provide @osmosis-labs/server") or, with a single
  // copy, silently resolve workspace imports to the stale build.
  modulePathIgnorePatterns: [
    "<rootDir>/.next/",
    "<rootDir>/.open-next/",
    "<rootDir>/.wrangler/",
  ],
};

const esmModules = [
  "superjson",
  "@cosmos-kit/core",
  "@dao-dao/cosmiframe", // nests its own uuid@9 (ESM), which the "uuid" entry cannot reach
  "uuid",
  "debounce", // v4 publishes ESM only
  "@tanstack/(react-table|table-core|react-store|store)", // v9 publishes ESM only
  "lightweight-charts", // v5 publishes ESM only
  "@keplr-wallet/unit",
  "@osmosis-labs/utils",
  "wagmi",
  "@wagmi",
  "@walletconnect/ethereum-provider",
  "uint8arrays",
  "multiformats",
  "@walletconnect/universal-provider",
  "bitcoinjs-lib",
  "uint8array-tools",
  "varuint-bitcoin",
  "nuqs",
  "rettime",
  "until-async",
  // msw 3 and its runtime dependencies publish ESM only.
  "msw",
  "@msw",
  "@mswjs",
  "@open-draft",
  "cookie",
  // jsdom 31 (imported by config/utils.ts) depends on ESM-only packages.
  // The is-* packages are already listed for the unified pipeline below.
  "@exodus",
  "bcp-47(-match)?",
  "parse5(-parser-stream)?",
  "entities",
  // react-markdown 10 and its unified pipeline publish ESM only.
  "react-markdown",
  "(remark|rehype|mdast|hast|micromark|unist)(-.*)?",
  "unified",
  "vfile(-.*)?",
  "devlop",
  "bail",
  "trough",
  "is-plain-obj",
  "zwitch",
  "(comma|space)-separated-tokens",
  "(decode-named-character-reference|character-entities.*)",
  "(parse|stringify)-entities",
  "character-reference-invalid",
  "is-(alphanumerical|alphabetical|decimal|hexadecimal)",
  "estree-util-is-identifier-name",
  "property-information",
  "html-url-attributes",
  "ccount",
  "longest-streak",
  "trim-lines",
];

module.exports = async () => ({
  ...(await createJestConfig(config)()),
  transformIgnorePatterns: [`node_modules/(?!(${esmModules.join("|")})/)`],
});
