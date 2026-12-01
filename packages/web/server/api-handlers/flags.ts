import { readClientFlags } from "~/utils/server-flags";

/**
 * GET `/api/flags`: every browser feature flag, evaluated by Flagship.
 *
 * Not cached at the edge or in the browser. Evaluation is local to the Worker, and a
 * cached copy would delay a kill switch by its TTL on top of Flagship's own propagation.
 */
export async function flagsHandler(req: Request) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }
  const flags = await readClientFlags();
  const headers = { "Cache-Control": "no-store" };
  if (!flags) {
    return Response.json(
      { error: "Flags unavailable" },
      { status: 503, headers }
    );
  }
  return Response.json(flags, { headers });
}
