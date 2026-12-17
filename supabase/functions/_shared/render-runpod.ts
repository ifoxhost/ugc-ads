// Server-only Runpod rules for the private render worker. Never import this from browser code.
export const EXPECTED_ENDPOINT_ID = "npyysrpaenyf11";
export const EXPECTED_STORAGE_HOST = "eqiwbtxomiskpekgrsph.supabase.co";
/** Queue ttl + execution timeout + margin: after this an unconfirmed job can no longer be running. */
export const IN_FLIGHT_WINDOW_MS = 1800000 + 900000 + 300000;
export const SUBMIT_GRACE_MS = 120000;

export type RunpodConfig = { ok: true; base: string; apiKey: string } | { ok: false; reason: "missing" | "mismatch" };
/** Only the expected private endpoint is ever used; anything else is treated as not set up. */
export function runpodConfig(apiKey: string | undefined, endpointId: string | undefined): RunpodConfig {
  const key = (apiKey || "").trim(), id = (endpointId || "").trim();
  if (!key || !id) return { ok: false, reason: "missing" };
  if (id !== EXPECTED_ENDPOINT_ID) return { ok: false, reason: "mismatch" };
  return { ok: true, base: `https://api.runpod.ai/v2/${id}`, apiKey: key };
}

export interface HttpOutcome { networkError?: boolean; status?: number; body?: unknown }
export type RunOutcome = { kind: "accepted"; jobId: string } | { kind: "rejected"; message: string } | { kind: "rate_limited"; message: string } | { kind: "ambiguous"; message: string };
const obj = (v: unknown): Record<string, unknown> | null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;

/** Decide what a POST /run answer means. Anything that might have been accepted is ambiguous and is never sent again. */
export function classifyRun(o: HttpOutcome): RunOutcome {
  const ambiguous: RunOutcome = { kind: "ambiguous", message: "Runpod did not confirm whether this render started. It was not sent again, to avoid a second charge. It will be re-checked automatically." };
  if (o.networkError || typeof o.status !== "number") return ambiguous;
  if (o.status >= 200 && o.status < 300) {
    const id = obj(o.body)?.id;
    return typeof id === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(id) ? { kind: "accepted", jobId: id } : ambiguous;
  }
  if (o.status === 429) return { kind: "rate_limited", message: "Runpod is limiting requests right now, so nothing was started or charged. Render again in a few minutes." };
  if (o.status === 401 || o.status === 403) return { kind: "rejected", message: "Runpod rejected the saved key, so nothing was started. Check the UGC_RUNPOD_API_KEY secret." };
  if (o.status === 404) return { kind: "rejected", message: "Runpod could not find the render endpoint, so nothing was started. Check the UGC_RUNPOD_ENDPOINT_ID secret." };
  if (o.status === 400 || o.status === 422) return { kind: "rejected", message: "Runpod did not accept this request, so nothing was started." };
  return ambiguous;
}

export type StatusOutcome =
  | { kind: "transient"; note: string }
  | { kind: "missing" }
  | { kind: "queued" } | { kind: "running" }
  | { kind: "failed"; message: string }
  | { kind: "verify"; bytes: number; sha256: string; format: "png" | "mp4" };
/** Decide what a GET /status answer means for a job we already hold an accepted id for. */
export function classifyStatus(o: HttpOutcome, expected: { requestId: string; format: "png" | "mp4" }): StatusOutcome {
  if (o.networkError || typeof o.status !== "number") return { kind: "transient", note: "Could not reach Runpod. Checking again shortly." };
  if (o.status === 429) return { kind: "transient", note: "Runpod is limiting status checks. Checking again shortly." };
  if (o.status === 404) return { kind: "missing" };
  if (o.status < 200 || o.status >= 300) return { kind: "transient", note: "Runpod did not answer the status check. Checking again shortly." };
  const body = obj(o.body);
  switch (body?.status) {
    case "IN_QUEUE": return { kind: "queued" };
    case "IN_PROGRESS": return { kind: "running" };
    case "FAILED": return { kind: "failed", message: "The render failed on the worker." };
    case "CANCELLED": return { kind: "failed", message: "The render was cancelled on Runpod." };
    case "TIMED_OUT": return { kind: "failed", message: "The render ran out of time on the worker." };
    case "COMPLETED": {
      const out = obj(body.output);
      if (!out || out.version !== 1) return { kind: "failed", message: "The worker finished without a usable result." };
      if (out.ok !== true) return { kind: "failed", message: "The worker reported that this render failed." };
      const sha = typeof out.sha256 === "string" ? out.sha256.toLowerCase() : "";
      if (out.request_id !== expected.requestId || out.format !== expected.format || typeof out.bytes !== "number" || !Number.isSafeInteger(out.bytes) || out.bytes <= 0 || !/^[0-9a-f]{64}$/.test(sha)) return { kind: "failed", message: "The worker's result did not match this request, so it was not saved." };
      return { kind: "verify", bytes: out.bytes, sha256: sha, format: expected.format };
    }
    default: return { kind: "transient", note: "Runpod returned an unexpected status. Checking again shortly." };
  }
}
/** Compare the worker's claim with what is actually in storage. */
export function resultVerified(claim: { bytes: number; sha256: string }, stored: { bytes: number; sha256: string }): boolean {
  return claim.bytes === stored.bytes && claim.sha256 === stored.sha256.toLowerCase();
}
/** A coarse warm/cold reading; worker details are never passed on. */
export function healthSummary(o: HttpOutcome): { state: "warm" | "cold" | "unavailable"; waiting: number } {
  const body = o.networkError || o.status !== 200 ? null : obj(o.body);
  const workers = obj(body?.workers), jobs = obj(body?.jobs);
  if (!workers) return { state: "unavailable", waiting: 0 };
  const n = (v: unknown) => typeof v === "number" && v > 0 ? v : 0;
  return { state: n(workers.idle) + n(workers.ready) + n(workers.running) > 0 ? "warm" : "cold", waiting: n(jobs?.inQueue) + n(jobs?.inProgress) };
}

export type ProviderGate =
  | { provider: "legacy" }
  | { provider: "runpod"; ready: true; base: string; apiKey: string }
  | { provider: "runpod"; ready: false; reason: "missing" | "mismatch" };
/** New image and video jobs go to Runpod only when UGC_RUNPOD_ENABLED is exactly "true". Once on, there is no fallback to another provider. */
export function providerGate(enabled: string | undefined, apiKey: string | undefined, endpointId: string | undefined): ProviderGate {
  if ((enabled || "").trim().toLowerCase() !== "true") return { provider: "legacy" };
  const cfg = runpodConfig(apiKey, endpointId);
  return cfg.ok ? { provider: "runpod", ready: true, base: cfg.base, apiKey: cfg.apiKey } : { provider: "runpod", ready: false, reason: cfg.reason };
}
export const NOT_READY_MESSAGE = "Rendering is switched to the new render worker, but it is not connected yet. Nothing was started or charged.";
/** How many renders one account may have in progress at once. */
export const MAX_IN_FLIGHT = 12;
