import type { AvailableFlags } from "@osmosis-labs/types";

type MockFlags = Partial<Record<AvailableFlags | "_isInitialized", boolean>>;

/**
 * Flags `useFeatureFlags` returns in tests (`setup-tests.ts` mocks the hook). Empty by
 * default, like the app before `/api/flags` answers. Reset before each test.
 */
let flags: MockFlags = {};

export function setMockFeatureFlags(next: MockFlags) {
  flags = { ...next };
}

export function getMockFeatureFlags(): MockFlags {
  return flags;
}
