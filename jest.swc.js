/** Shared SWC transform config for Jest across workspace packages. */
const swcTransform = {
  "^.+\\.tsx?$": [
    "@swc/jest",
    {
      jsc: {
        parser: {
          syntax: "typescript",
          tsx: true,
          decorators: true,
        },
        target: "es2022",
      },
    },
  ],
  "^.+\\.(js|jsx|mjs)$": [
    "@swc/jest",
    {
      jsc: {
        parser: {
          syntax: "ecmascript",
          jsx: true,
        },
        target: "es2022",
      },
    },
  ],
};

/**
 * ESM-only dependencies of @cosmjs >=0.39 (@scure/* and @noble/* v2, readonly-date-esm).
 * @cosmjs itself is CommonJS but is listed too: it nests some of these under its own
 * node_modules, where an entry for the nested package alone cannot reach them.
 */
const cosmjsEsmModules = ["@cosmjs", "@scure", "@noble", "readonly-date-esm"];

module.exports = { swcTransform, cosmjsEsmModules };
