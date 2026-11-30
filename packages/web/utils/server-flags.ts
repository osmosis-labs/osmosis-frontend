/**
 * Feature flags for API handlers, read from Cloudflare Flagship through the API Worker's
 * `FLAGS` binding. Flagship evaluates from configuration propagated to the Worker's
 * location, so a read makes no network round trip and nothing here caches it.
 *
 * The binding is per isolate and never changes, so `api-worker/worker.ts` hands it over
 * once per request with `setFlagshipBinding`. Only the binding object is kept at module
 * scope; no evaluation result or promise is shared across requests.
 */
import type { AvailableFlags } from "@osmosis-labs/types";

import {
  CLIENT_FLAG_KEYS,
  type ClientFlags,
  SERVER_FLAG_KEYS,
  type ServerFlag,
} from "~/config/feature-flags";

/** The slice of the Flagship binding these reads use (`Flagship` in workers-types). */
export interface FlagshipBinding {
  getBooleanDetails(
    flagKey: string,
    defaultValue: boolean
  ): Promise<{ value: boolean; reason?: string; errorCode?: string }>;
}

let binding: FlagshipBinding | undefined;

/** Called by the API Worker for each request. `undefined` leaves every flag off. */
export function setFlagshipBinding(next: FlagshipBinding | undefined) {
  binding = next;
}

/**
 * Evaluates one flag. Off when there is no binding, when the flag is missing, and on any
 * evaluation error, so a misconfigured deploy hides flagged behavior instead of exposing it.
 */
async function evaluate(
  flagKey: string
): Promise<{ value: boolean; missing: boolean }> {
  if (!binding) return { value: false, missing: true };
  try {
    const details = await binding.getBooleanDetails(flagKey, false);
    if (details.errorCode === "FLAG_NOT_FOUND") {
      return { value: false, missing: true };
    }
    if (details.errorCode) {
      console.warn("Flagship evaluation failed", flagKey, details.errorCode);
      return { value: false, missing: false };
    }
    return { value: details.value === true, missing: false };
  } catch (error) {
    console.warn("Flagship evaluation threw", flagKey, error);
    return { value: false, missing: false };
  }
}

/** Whether a server-only flag (a keyed RPC proxy or kill switch) is on. */
export async function isServerFlagEnabled(flag: ServerFlag): Promise<boolean> {
  return (await evaluate(SERVER_FLAG_KEYS[flag])).value;
}

export type ClientFlagsResponse = {
  flags: ClientFlags;
  /** Flags the app (or the binding) does not have. They read as off. */
  missing: AvailableFlags[];
};

/** Every flag the browser reads, for `/api/flags`. */
export async function readClientFlags(): Promise<ClientFlagsResponse> {
  const entries = Object.entries(CLIENT_FLAG_KEYS) as [
    AvailableFlags,
    string,
  ][];
  const results = await Promise.all(entries.map(([, key]) => evaluate(key)));
  const flags = {} as ClientFlags;
  const missing: AvailableFlags[] = [];
  entries.forEach(([flag], i) => {
    flags[flag] = results[i].value;
    if (results[i].missing) missing.push(flag);
  });
  return { flags, missing };
}
