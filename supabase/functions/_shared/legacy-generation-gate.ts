// Older generation routes start images or videos with previous providers. Once the Runpod switch is on,
// they refuse new work so nothing bypasses the studio; status polling and finishing of existing jobs are separate routes.
export function retiredWhenRunpod(headers: Record<string, string>): Response | null {
  if ((Deno.env.get("UGC_RUNPOD_ENABLED") || "").trim().toLowerCase() !== "true") return null;
  return new Response(JSON.stringify({ error: "This generation route is retired. Create new images and videos in the studio.", code: "ROUTE_RETIRED" }), { status: 410, headers: { ...headers, "Content-Type": "application/json" } });
}
