import type { FlagshipBinding } from "~/utils/server-flags";

/** What the fake binding does for a key: serve a value, or fail as Flagship reports it. */
type FakeFlag = boolean | "GENERAL" | "TYPE_MISMATCH" | "throw";

/**
 * An in-memory Flagship binding keyed by Flagship flag key (kebab-case). Keys it does
 * not hold answer `FLAG_NOT_FOUND`, as an app without the flag would.
 */
export function fakeFlagship(flags: Record<string, FakeFlag>): FlagshipBinding {
  return {
    async getBooleanDetails(flagKey, defaultValue) {
      const flag = flags[flagKey];
      if (flag === undefined) {
        return {
          value: defaultValue,
          reason: "ERROR",
          errorCode: "FLAG_NOT_FOUND",
        };
      }
      if (flag === "throw") throw new Error("binding unavailable");
      if (typeof flag === "string") {
        return { value: defaultValue, reason: "ERROR", errorCode: flag };
      }
      return { value: flag, reason: "STATIC" };
    },
  };
}
