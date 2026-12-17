// Server-only: stages owner-scoped inputs in the private ugc-renders bucket, sends each render request
// to the private Runpod worker exactly once, and verifies the result before anything uses it.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { createHash } from "node:crypto";
import {
  AUDIO_EXTS, IMAGE_EXTS, RENDER_BUCKET, RENDER_OPS, SEED_MAX, SOURCE_BUCKETS,
  buildWorkerPayload, inputKind, inputMaxBytes, inputName, isUuidV4, nameMatchesContent, renderPath, renderSpecError, signedUrlMatches, sniffMedia,
  type RenderOp,
} from "./render-rules.ts";
import { IN_FLIGHT_WINDOW_MS, MAX_IN_FLIGHT, NOT_READY_MESSAGE, SUBMIT_GRACE_MS, classifyRun, classifyStatus, providerGate, resultVerified, runpodConfig, type HttpOutcome, type ProviderGate } from "./render-runpod.ts";

const TABLE = "ugc_render_jobs";
export type JobRow = Record<string, any>;
export type Purpose = "image" | "portrait" | "motion_frame" | "scene_part" | "talk_part";
export type MediaSource =
  | { kind: "object"; bucket: string; path: string }
  | { kind: "bytes"; bytes: Uint8Array; ext: string }
  | { kind: "result"; requestId: string; format: "png" | "mp4" };
export interface RenderRequest {
  requestId: string; userId: string; adId?: string | null; sceneId?: string | null; purpose: Purpose; part?: number;
  operation: RenderOp; prompt: string; aspect: string; seconds: number; seed?: number; audioStart?: number; videoStart?: number;
  images?: MediaSource[]; video?: MediaSource | null; audio?: MediaSource | null;
  /** true/false where the flow asks for likeness permission; null where the existing flow has no such step. */
  consent: boolean | null;
}
export class RenderError extends Error {
  statusCode: number; code: string;
  constructor(message: string, statusCode = 400, code = "RENDER_INPUT") { super(message); this.statusCode = statusCode; this.code = code; }
}
export const renderGate = (): ProviderGate => providerGate(Deno.env.get("UGC_RUNPOD_ENABLED"), Deno.env.get("UGC_RUNPOD_API_KEY"), Deno.env.get("UGC_RUNPOD_ENDPOINT_ID"));
export const isInFlightStatus = (status: string) => ["submitting", "queued", "running", "unknown"].includes(status);
const bucket = (sb: SupabaseClient) => sb.storage.from(RENDER_BUCKET);
const storageUrl = () => Deno.env.get("SUPABASE_URL") || "";
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", mp4: "video/mp4", mp3: "audio/mpeg", wav: "audio/wav" };

async function runpod(url: string, apiKey: string, init: RequestInit, timeoutMs: number): Promise<HttpOutcome> {
  try {
    const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch { return { networkError: true }; }
}
async function removeFolder(sb: SupabaseClient, userId: string, requestId: string, keepResult = false) {
  const { data } = await bucket(sb).list(`${userId}/${requestId}`, { limit: 100 });
  const names = (data || []).map(f => f.name).filter(name => !keepResult || !name.startsWith("result."));
  if (names.length) await bucket(sb).remove(names.map(name => `${userId}/${requestId}/${name}`));
}
async function sha256Of(signedUrl: string): Promise<{ bytes: number; sha256: string } | null> {
  try {
    const res = await fetch(signedUrl);
    if (!res.ok || !res.body) { await res.body?.cancel(); return null; }
    const hash = createHash("sha256"); let bytes = 0;
    for await (const chunk of res.body) { hash.update(chunk); bytes += chunk.byteLength; }
    return { bytes, sha256: hash.digest("hex") };
  } catch { return null; }
}
async function setStatus(sb: SupabaseClient, row: JobRow, from: string[], patch: JobRow): Promise<JobRow> {
  const { data } = await sb.from(TABLE).update(patch).eq("id", row.id).eq("user_id", row.user_id).in("status", from).select().maybeSingle();
  if (data) return data;
  const { data: current } = await sb.from(TABLE).select().eq("id", row.id).eq("user_id", row.user_id).maybeSingle();
  return current || row;
}
export async function loadRender(sb: SupabaseClient, userId: string, requestId: string): Promise<JobRow | null> {
  if (!isUuidV4(requestId)) return null;
  const { data } = await sb.from(TABLE).select().eq("id", requestId).eq("user_id", userId).maybeSingle();
  return data || null;
}

/** Only files in the caller's own folder of this app's storage can be staged. */
function sourceError(source: MediaSource, userId: string, kind: "image" | "video" | "audio"): string | null {
  const exts: readonly string[] = kind === "image" ? IMAGE_EXTS : kind === "video" ? ["mp4"] : AUDIO_EXTS;
  if (source.kind === "bytes") return exts.includes(source.ext.toLowerCase()) && source.bytes.length > 0 ? null : "Unsupported input file.";
  if (source.kind === "result") return isUuidV4(source.requestId) && exts.includes(source.format) ? null : "That earlier result cannot be reused here.";
  if (!(SOURCE_BUCKETS as readonly string[]).includes(source.bucket)) return "That file is not in this app's storage.";
  if (!source.path.startsWith(`${userId}/`) || source.path.includes("..") || source.path.includes("//") || source.path.length > 400) return "That file does not belong to your account.";
  return exts.includes((source.path.split(".").pop() || "").toLowerCase()) ? null : kind === "image" ? "Use a PNG, JPG or WEBP image." : kind === "video" ? "Use an MP4 video." : "Use an MP3 or WAV voiceover.";
}
const sourceExt = (source: MediaSource) => (source.kind === "bytes" ? source.ext : source.kind === "result" ? source.format : source.path.split(".").pop() || "").toLowerCase();

async function stage(sb: SupabaseClient, userId: string, requestId: string, name: string, source: MediaSource) {
  const dest = renderPath(userId, requestId, name);
  const contentType = MIME[name.split(".").pop() || ""] || "application/octet-stream";
  if (source.kind === "bytes") {
    const { error } = await bucket(sb).upload(dest, source.bytes, { contentType, upsert: true });
    if (error) throw new Error("Could not stage a render input.");
    return;
  }
  let fromBucket: string = RENDER_BUCKET, fromPath = "";
  if (source.kind === "result") {
    const { data } = await sb.from(TABLE).select("id").eq("id", source.requestId).eq("user_id", userId).eq("status", "completed").eq("result_format", source.format).maybeSingle();
    if (!data) throw new Error("That earlier result is not available to reuse.");
    fromPath = renderPath(userId, source.requestId, `result.${source.format}`);
  } else { fromBucket = source.bucket; fromPath = source.path; }
  const copied = await sb.storage.from(fromBucket).copy(fromPath, dest, { destinationBucket: RENDER_BUCKET });
  if (!copied.error) return;
  const { data: blob, error } = await sb.storage.from(fromBucket).download(fromPath);
  if (error || !blob) throw new Error("One of the selected files is missing. Add it again, then retry.");
  const uploaded = await bucket(sb).upload(dest, new Uint8Array(await blob.arrayBuffer()), { contentType, upsert: true });
  if (uploaded.error) throw new Error("Could not stage a render input.");
}

/**
 * Make sure this request id has been sent to the worker at most once. A request that already left staging is
 * returned as it is and never sent again; anything that fails before sending is discarded without a charge.
 */
export async function ensureRender(sb: SupabaseClient, gate: ProviderGate, req: RenderRequest): Promise<JobRow> {
  if (!isUuidV4(req.requestId)) throw new RenderError("Invalid render request.");
  const { data: existing } = await sb.from(TABLE).select().eq("id", req.requestId).maybeSingle();
  if (existing && existing.user_id !== req.userId) throw new RenderError("Render not found.", 404);
  if (existing && existing.status !== "staging") return existing;
  if (gate.provider !== "runpod" || !gate.ready) throw new RenderError(NOT_READY_MESSAGE, 503, "RENDER_NOT_READY");

  const op = RENDER_OPS[req.operation];
  const images = req.images || [], video = req.video || null, audio = req.audio || null;
  const seconds = op.format === "png" ? 1 : req.seconds;
  const seed = existing?.seed ?? req.seed ?? (crypto.getRandomValues(new Uint32Array(1))[0] & SEED_MAX);
  const audioStart = op.audio ? req.audioStart ?? 0 : 0, videoStart = op.video ? req.videoStart ?? 0 : 0;
  const specError = renderSpecError({ operation: req.operation, prompt: req.prompt, aspect: req.aspect, seconds, seed, audioStart, videoStart, imageCount: images.length, hasVideo: !!video, hasAudio: !!audio, consent: req.consent !== false });
  if (specError) throw new RenderError(specError);
  const plan: { name: string; source: MediaSource }[] = [];
  for (const [i, image] of images.entries()) { const bad = sourceError(image, req.userId, "image"); if (bad) throw new RenderError(bad); plan.push({ name: inputName("image", i, sourceExt(image)), source: image }); }
  if (video) { const bad = sourceError(video, req.userId, "video"); if (bad) throw new RenderError(bad); plan.push({ name: "source.mp4", source: video }); }
  if (audio) { const bad = sourceError(audio, req.userId, "audio"); if (bad) throw new RenderError(bad); plan.push({ name: inputName("audio", 0, sourceExt(audio)), source: audio }); }

  let mine = false;
  if (!existing) {
    const { error } = await sb.from(TABLE).insert({
      id: req.requestId, user_id: req.userId, ad_id: req.adId || null, scene_id: req.sceneId || null, purpose: req.purpose, part: req.part || 0, provider: "runpod",
      operation: req.operation, prompt: req.prompt.trim(), aspect: req.aspect, seconds, seed, audio_start: audioStart, video_start: videoStart,
      inputs: plan.map(p => ({ name: p.name, source: p.source.kind })), consent: req.consent === true, status: "staging",
    });
    if (error && error.code !== "23505") throw new RenderError("Could not prepare this render. Nothing was sent.", 500, "RENDER_STAGE");
    mine = !error;
  }
  if (!mine) {
    // Another call may be preparing this request right now, so its files are left alone. Only a preparation
    // untouched for two minutes (a crashed call) is taken over, and by exactly one caller.
    const cutoff = new Date(Date.now() - SUBMIT_GRACE_MS).toISOString();
    const { data: taken } = await sb.from(TABLE).update({ status: "staging" }).eq("id", req.requestId).eq("user_id", req.userId).eq("status", "staging").lt("updated_at", cutoff).select().maybeSingle();
    if (!taken) {
      const current = await loadRender(sb, req.userId, req.requestId);
      if (current) return current;
      throw new RenderError("Could not prepare this render. Nothing was sent.", 500, "RENDER_STAGE");
    }
  }
  const { userId, requestId } = req;
  const discard = async (message: string, status = 400, code = "RENDER_INPUT"): Promise<never> => {
    await removeFolder(sb, userId, requestId);
    await sb.from(TABLE).delete().eq("id", requestId).eq("user_id", userId).eq("status", "staging");
    throw new RenderError(message, status, code);
  };
  try { await removeFolder(sb, userId, requestId); for (const item of plan) await stage(sb, userId, requestId, item.name, item.source); }
  catch (e) { return await discard(e instanceof Error ? e.message : "Could not stage this render."); }

  const expected = plan.map(p => p.name);
  const { data: files } = await bucket(sb).list(`${userId}/${requestId}`, { limit: 100 });
  const present = (files || []).map(f => f.name).sort();
  if (present.length !== expected.length || [...expected].sort().some((n, i) => n !== present[i])) return await discard("Some inputs could not be prepared. Add them again, then retry. Nothing was sent.");
  for (const file of files || []) {
    const size = Number(file.metadata?.size || 0);
    if (!size || size > inputMaxBytes(file.name)) return await discard(inputKind(file.name) === "image" ? "Images must be 10 MB or smaller." : "Video and audio must be 45 MB or smaller.");
    const { data: peek } = await bucket(sb).createSignedUrl(renderPath(userId, requestId, file.name), 60);
    const head = peek?.signedUrl ? await fetch(peek.signedUrl, { headers: { Range: "bytes=0-31" } }).then(async r => { const reader = r.body?.getReader(); const first = reader ? (await reader.read()).value : undefined; await reader?.cancel(); return first || new Uint8Array(); }).catch(() => new Uint8Array()) : new Uint8Array();
    if (!nameMatchesContent(file.name, sniffMedia(head.slice(0, 32)))) return await discard(`${file.name.startsWith("image") ? "An image" : file.name.endsWith(".mp4") ? "The video" : "The voiceover"} is not a supported file. Use PNG, JPG, WEBP, MP4, MP3 or WAV.`);
  }
  const paths = expected.map(n => renderPath(userId, requestId, n));
  const { data: reads } = paths.length ? await bucket(sb).createSignedUrls(paths, 3600) : { data: [] as { path: string | null; signedUrl: string }[] };
  const readUrl = (name: string) => { const path = renderPath(userId, requestId, name); const hit = reads?.find(r => r.path === path)?.signedUrl || ""; return signedUrlMatches(hit, storageUrl(), "read", path) ? hit : ""; };
  const imageUrls = expected.filter(n => inputKind(n) === "image").sort().map(readUrl);
  const videoName = expected.find(n => inputKind(n) === "video"), audioName = expected.find(n => inputKind(n) === "audio");
  const videoUrl = videoName ? readUrl(videoName) : null, audioUrl = audioName ? readUrl(audioName) : null;
  const resultPath = renderPath(userId, requestId, `result.${op.format}`);
  const { data: up } = await bucket(sb).createSignedUploadUrl(resultPath, { upsert: true });
  if (imageUrls.some(u => !u) || videoUrl === "" || audioUrl === "" || !up?.signedUrl || !signedUrlMatches(up.signedUrl, storageUrl(), "upload", resultPath)) return await discard("Could not create private links for this render. Nothing was sent.", 500, "RENDER_STAGE");
  let payload;
  try { payload = buildWorkerPayload({ requestId, operation: req.operation, prompt: req.prompt, aspect: req.aspect, seconds, seed, audioStart, videoStart, images: imageUrls, video: videoUrl, audio: audioUrl, upload: up.signedUrl }); }
  catch (e) { return await discard(e instanceof Error ? e.message : "This render could not be prepared."); }

  const { data: claim, error: claimError } = await sb.rpc("claim_ugc_render", { _id: requestId, _user_id: userId, _max: MAX_IN_FLIGHT });
  if (claimError) return await discard("Could not start this render. Nothing was sent.", 500, "RENDER_STAGE");
  if (claim === "busy") return await discard("Too many renders are in progress on this account. Wait for one to finish, then try again. Nothing was sent or charged.", 429, "RENDER_BUSY");
  const { data: claimed } = await sb.from(TABLE).select().eq("id", requestId).eq("user_id", userId).maybeSingle();
  if (claim !== "claimed" || !claimed) return claimed || await discard("Could not start this render. Nothing was sent.", 500, "RENDER_STAGE");
  // The single POST for this request id. Anything that might have been accepted is never sent again.
  const outcome = classifyRun(await runpod(`${gate.base}/run`, gate.apiKey, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, 30000));
  if (outcome.kind === "accepted") return await setStatus(sb, claimed, ["submitting"], { status: "queued", provider_job_id: outcome.jobId, error_message: null });
  if (outcome.kind === "ambiguous") return await setStatus(sb, claimed, ["submitting"], { status: "unknown", error_message: outcome.message });
  await removeFolder(sb, userId, requestId);
  return await setStatus(sb, claimed, ["submitting"], { status: "failed", completed_at: new Date().toISOString(), error_message: outcome.message });
}

/** Re-read a job's real state. Never sends or re-sends a render; works even after the switch is turned off. */
export async function refreshRender(sb: SupabaseClient, row: JobRow): Promise<{ row: JobRow; note?: string }> {
  const age = row.submitted_at ? Date.now() - new Date(row.submitted_at).getTime() : 0;
  if (row.status === "submitting" && age > SUBMIT_GRACE_MS) row = await setStatus(sb, row, ["submitting"], { status: "unknown", error_message: "The render worker did not confirm whether this render started. It was not sent again, to avoid a second charge." });
  if (row.status === "unknown") {
    if (age <= IN_FLIGHT_WINDOW_MS) return { row, note: "Waiting for the render worker to confirm this request. It is not sent twice." };
    await removeFolder(sb, row.user_id, row.id);
    return { row: await setStatus(sb, row, ["unknown"], { status: "failed", completed_at: new Date().toISOString(), error_message: "The render worker never confirmed this render and it was not sent again." }) };
  }
  if ((row.status !== "queued" && row.status !== "running") || !row.provider_job_id) return { row };
  const cfg = runpodConfig(Deno.env.get("UGC_RUNPOD_API_KEY"), Deno.env.get("UGC_RUNPOD_ENDPOINT_ID"));
  if (!cfg.ok) return { row, note: "The render worker is not connected, so this job cannot be checked yet." };
  const format = RENDER_OPS[row.operation as RenderOp].format;
  const outcome = classifyStatus(await runpod(`${cfg.base}/status/${encodeURIComponent(row.provider_job_id)}`, cfg.apiKey, { method: "GET" }, 20000), { requestId: row.id, format });
  const done = { completed_at: new Date().toISOString() };
  const fail = async (message: string) => { await removeFolder(sb, row.user_id, row.id); return { row: await setStatus(sb, row, ["queued", "running"], { status: "failed", ...done, error_message: message }) }; };
  if (outcome.kind === "transient") return { row, note: outcome.note };
  if (outcome.kind === "missing") return age > IN_FLIGHT_WINDOW_MS ? await fail("The render worker no longer has this render and no result arrived.") : { row, note: "The render worker has not listed this render yet. Checking again shortly." };
  if (outcome.kind === "queued" || outcome.kind === "running") return { row: row.status === outcome.kind ? row : await setStatus(sb, row, ["queued", "running"], { status: outcome.kind }) };
  if (outcome.kind === "failed") return await fail(outcome.message);
  const path = renderPath(row.user_id, row.id, `result.${format}`);
  const { data: signed } = await bucket(sb).createSignedUrl(path, 120);
  const stored = signed?.signedUrl ? await sha256Of(signed.signedUrl) : null;
  if (!stored) return { row, note: "The result could not be read back for checking yet. Checking again shortly." };
  if (!resultVerified(outcome, stored)) {
    console.error("render: result integrity mismatch");
    return await fail("The saved result did not match what the render worker reported, so it was discarded.");
  }
  const completed = await setStatus(sb, row, ["queued", "running"], { status: "completed", ...done, result_format: format, result_bytes: stored.bytes, result_sha256: stored.sha256, error_message: null });
  await removeFolder(sb, row.user_id, row.id, true);
  return { row: completed };
}

export async function resultBytes(sb: SupabaseClient, row: JobRow): Promise<Uint8Array> {
  if (row.status !== "completed" || !row.result_format) throw new Error("This render has no verified result.");
  const { data, error } = await bucket(sb).download(renderPath(row.user_id, row.id, `result.${row.result_format}`));
  if (error || !data) throw new Error("The verified result could not be read. Checking again shortly.");
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.length !== Number(row.result_bytes) || createHash("sha256").update(bytes).digest("hex") !== String(row.result_sha256 || "").toLowerCase()) throw new Error("The verified result changed in storage, so it was not used.");
  return bytes;
}
export async function resultReadUrl(sb: SupabaseClient, row: JobRow, seconds = 600): Promise<string> {
  const path = renderPath(row.user_id, row.id, `result.${row.result_format}`);
  const { data } = await bucket(sb).createSignedUrl(path, seconds);
  if (!data?.signedUrl || !signedUrlMatches(data.signedUrl, storageUrl(), "read", path)) throw new Error("Could not create a private link for a saved part.");
  // The file is checked against the verified checksum again before anything else is allowed to read it.
  const stored = await sha256Of(data.signedUrl);
  if (!stored || !row.result_sha256 || !resultVerified({ bytes: Number(row.result_bytes), sha256: String(row.result_sha256).toLowerCase() }, stored)) throw new Error("A saved part changed in storage, so it was not used.");
  return data.signedUrl;
}
export function renderStage(row: JobRow, note?: string): string {
  if (note) return note;
  return row.status === "queued" ? "Queued · the render worker can take a few minutes to start" : row.status === "running" ? "Rendering" : row.status === "unknown" ? "Waiting for the render worker to confirm this request" : row.status === "submitting" ? "Sending to the render worker" : "Preparing";
}
