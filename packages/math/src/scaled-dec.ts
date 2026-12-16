import type { Dec } from "@osmosis-labs/unit";

// Keep access to Dec's protected fixed-point representation in one place.
// This avoids a string round trip without widening the public Dec API.
export function scaledDec(value: Dec): bigint {
  return value["int"];
}
