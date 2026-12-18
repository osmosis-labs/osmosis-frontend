const { swcTransform, cosmjsEsmModules } = require("../../jest.swc");

module.exports = {
  roots: ["<rootDir>/src/"],
  testMatch: ["**/__tests__/?(*.)+(spec|test).[jt]s?(x)"],
  testTimeout: 100000,
  moduleNameMapper: {
    "^(\\.{1,2}/.*)\\.js$": "$1",
  },
  transform: swcTransform,
  transformIgnorePatterns: [
    `node_modules/(?!(superjson|@cosmos-kit/core|@dao-dao/cosmiframe|uuid|${cosmjsEsmModules.join("|")})/)`,
  ],
  watchPlugins: [
    "jest-watch-typeahead/filename",
    "jest-watch-typeahead/testname",
  ],
};
