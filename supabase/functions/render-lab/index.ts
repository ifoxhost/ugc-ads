// Owner-only Render Lab: stages private inputs, sends one explicit render to the
// private Runpod endpoint, and verifies the result before handing back a short-lived link.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@4";
import { createHash } from "node:crypto";
import {
  RENDER_BUCKET, RENDER_OP_IDS, RENDER_OPS, IMAGE_EXTS, AUDIO_EXTS, IMAGE_MAX_BYTES, MEDIA_MAX_BYTES, PROMPT_MAX, SEED_MAX, OFFSET_MAX, OWNED_IMAGE_BUCKETS,
  buildWorkerPayload, inputKind, inputMaxBytes, inputName, isInFlight, isUuidV4, nameMatchesContent, ownedObjectError, renderPath, renderSpecError, resultName, signedUrlMatches, sniffMedia,
  type RenderOp,
} from "../_shared/render-lab-rules.ts";
import { EXPECTED_STORAGE_HOST, IN_FLIGHT_WINDOW_MS, SUBMIT_GRACE_MS, classifyRun, classifyStatus, healthSummary, resultVerified, runpodConfig, type HttpOutcome } from "../_shared/render-lab-runpod.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const uuid = z.string().refine(isUuidV4, "Use a lowercase version-4 id.");
const anyUuid = z.string().uuid();
const imageSource = z.discriminatedUnion("source", [
  z.object({ source: z.literal("upload"), ext: z.enum(IMAGE_EXTS), size: z.number().int().positive().max(IMAGE_MAX_BYTES) }).strict(),
  z.object({ source: z.literal("character"), characterId: anyUuid, index: z.number().int().min(0).max(2) }).strict(),
  z.object({ source: z.literal("owned"), bucket: z.enum(OWNED_IMAGE_BUCKETS), path: z.string().min(1).max(400) }).strict(),
  z.object({ source: z.literal("render"), jobId: uuid }).strict(),
]);
const Prepare = z.object({
  action: z.literal("prepare"), requestId: uuid, operation: z.enum(RENDER_OP_IDS as [RenderOp, ...RenderOp[]]),
  prompt: z.string().trim().min(1).max(PROMPT_MAX), aspect: z.enum(["16:9", "9:16", "1:1"]), seconds: z.number().int().min(1).max(5),
  seed: z.number().int().min(0).max(SEED_MAX).nullable(), audioStart: z.number().int().min(0).max(OFFSET_MAX), videoStart: z.number().int().min(0).max(OFFSET_MAX),
  consent: z.boolean(), images: z.array(imageSource).max(3),
  video: z.discriminatedUnion("source", [z.object({ source: z.literal("upload"), size: z.number().int().positive().max(MEDIA_MAX_BYTES) }).strict(), z.object({ source: z.literal("render"), jobId: uuid }).strict()]).nullable(),
  audio: z.object({ source: z.literal("upload"), ext: z.enum(AUDIO_EXTS), size: z.number().int().positive().max(MEDIA_MAX_BYTES) }).strict().nullable(),
}).strict();
const ById = z.object({ action: z.enum(["submit", "status", "delete"]), requestId: uuid }).strict();

type Row = Record<string, any>;
const bucket = (sb: SupabaseClient) => sb.storage.from(RENDER_BUCKET);

async function runpod(url: string, apiKey: string, init: RequestInit, timeoutMs: number): Promise<HttpOutcome> {
  try {
    const res = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch { return { networkError: true }; }
}
async function removeFolder(sb: SupabaseClient, userId: string, requestId: string) {
  const { data } = await bucket(sb).list(`${userId}/${requestId}`, { limit: 100 });
  if (data?.length) await bucket(sb).remove(data.map(f => `${userId}/${requestId}/${f.name}`));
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
function publicJob(row: Row, resultUrl: string | null = null) {
  return {
    id: row.id, operation: row.operation, prompt: row.prompt, aspect: row.aspect, seconds: row.seconds, seed: row.seed, audioStart: row.audio_start, videoStart: row.video_start,
    inputs: Array.isArray(row.inputs) ? row.inputs.map((i: Row) => ({ name: i.name, source: i.source })) : [], status: row.status, error: row.error_message,
    format: row.result_format, bytes: row.result_bytes, createdAt: row.created_at, submittedAt: row.submitted_at, completedAt: row.completed_at, resultUrl,
  };
}
async function resultLink(sb: SupabaseClient, row: Row): Promise<string | null> {
  if (row.status !== "completed" || !row.result_format) return null;
  const { data } = await bucket(sb).createSignedUrl(renderPath(row.user_id, row.id, `result.${row.result_format}`), 600);
  return data?.signedUrl || null;
}
async function setStatus(sb: SupabaseClient, row: Row, from: string[], patch: Row): Promise<Row> {
  const { data } = await sb.from("render_lab_jobs").update(patch).eq("id", row.id).eq("user_id", row.user_id).in("status", from).select().maybeSingle();
  if (data) return data;
  const { data: current } = await sb.from("render_lab_jobs").select().eq("id", row.id).eq("user_id", row.user_id).maybeSingle();
  return current || row;
}

/** Re-read a job's real state. Never sends or re-sends a render. */
async function refresh(sb: SupabaseClient, row: Row): Promise<{ row: Row; note?: string }> {
  const age = row.submitted_at ? Date.now() - new Date(row.submitted_at).getTime() : 0;
  if (row.status === "submitting" && age > SUBMIT_GRACE_MS) row = await setStatus(sb, row, ["submitting"], { status: "unknown", error_message: "Runpod did not confirm whether this render started. It was not sent again, to avoid a second charge." });
  if (row.status === "unknown") {
    if (age <= IN_FLIGHT_WINDOW_MS) return { row, note: "Waiting for the unconfirmed render's time window to pass before another can start." };
    await bucket(sb).remove([renderPath(row.user_id, row.id, resultName(row.operation))]);
    return { row: await setStatus(sb, row, ["unknown"], { status: "failed", completed_at: new Date().toISOString(), error_message: "Runpod never confirmed this render and it was not sent again. Check your Runpod usage if you want to confirm whether it was charged." }) };
  }
  if ((row.status !== "queued" && row.status !== "running") || !row.provider_job_id) return { row };
  const cfg = runpodConfig(Deno.env.get("UGC_RUNPOD_API_KEY"), Deno.env.get("UGC_RUNPOD_ENDPOINT_ID"));
  if (!cfg.ok) return { row, note: "The render worker is not connected, so this job cannot be checked yet." };
  const format = RENDER_OPS[row.operation as RenderOp].format;
  const outcome = classifyStatus(await runpod(`${cfg.base}/status/${encodeURIComponent(row.provider_job_id)}`, cfg.apiKey, { method: "GET" }, 20000), { requestId: row.id, format });
  const done = { completed_at: new Date().toISOString() };
  if (outcome.kind === "transient") return { row, note: outcome.note };
  if (outcome.kind === "missing") return age > IN_FLIGHT_WINDOW_MS ? { row: await setStatus(sb, row, ["queued", "running"], { status: "failed", ...done, error_message: "Runpod no longer has this render and no result arrived." }) } : { row, note: "Runpod has not listed this render yet. Checking again shortly." };
  if (outcome.kind === "queued" || outcome.kind === "running") return { row: row.status === outcome.kind ? row : await setStatus(sb, row, ["queued", "running"], { status: outcome.kind }) };
  if (outcome.kind === "failed") return { row: await setStatus(sb, row, ["queued", "running"], { status: "failed", ...done, error_message: outcome.message }) };
  const path = renderPath(row.user_id, row.id, `result.${format}`);
  const { data: signed } = await bucket(sb).createSignedUrl(path, 120);
  const stored = signed?.signedUrl ? await sha256Of(signed.signedUrl) : null;
  if (!stored) return { row, note: "The result could not be read back for checking yet. Checking again shortly." };
  if (!resultVerified(outcome, stored)) {
    await bucket(sb).remove([path]);
    console.error("render-lab: result integrity mismatch");
    return { row: await setStatus(sb, row, ["queued", "running"], { status: "failed", ...done, error_message: "The saved result did not match what the worker reported, so it was discarded." }) };
  }
  return { row: await setStatus(sb, row, ["queued", "running"], { status: "completed", ...done, result_format: format, result_bytes: stored.bytes, result_sha256: stored.sha256, error_message: null }) };
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const url = Deno.env.get("SUPABASE_URL") || "", serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!url || !serviceKey || !anonKey) return json({ error: "Not available." }, 503);
  const token = req.headers.get("Authorization")?.replace(/^Bearer /i, "") || "";
  if (!token) return json({ error: "Sign in to continue." }, 401);
  const sb = createClient(url, serviceKey, { auth: { persistSession: false } });
  const { data: { user }, error: authError } = await sb.auth.getUser(token);
  if (authError || !user) return json({ error: "Sign in to continue." }, 401);
  const body = await req.json().catch(() => null);
  const action = typeof body?.action === "string" ? body.action : "";
  // Both conditions (the one owner account AND the admin role) are decided in the database for the caller's own verified token.
  const asUser = createClient(url, anonKey, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: isOwner, error: ownerError } = await asUser.rpc("is_render_lab_owner");
  if (ownerError || isOwner !== true) return action === "access" ? json({ allowed: false }) : json({ error: "Not found." }, 404);

  const uid = user.id;
  const cfg = runpodConfig(Deno.env.get("UGC_RUNPOD_API_KEY"), Deno.env.get("UGC_RUNPOD_ENDPOINT_ID"));
  const notReady = () => json({ error: cfg.ok ? "" : cfg.reason === "mismatch" ? "The saved render endpoint is not the expected private one, so the lab stays off." : "The render worker is not connected yet.", code: "NOT_CONFIGURED" }, 503);
  try {
    if (action === "access") {
      const host = new URL(url).host;
      return json({ allowed: true, configured: cfg.ok, setup: cfg.ok ? null : cfg.reason, storageHost: host, storageHostMatches: host === EXPECTED_STORAGE_HOST });
    }
    if (action === "health") {
      if (!cfg.ok) return notReady();
      return json(healthSummary(await runpod(`${cfg.base}/health`, cfg.apiKey, { method: "GET" }, 15000)));
    }
    if (action === "history") {
      const { data, error } = await sb.from("render_lab_jobs").select().eq("user_id", uid).neq("status", "staging").order("created_at", { ascending: false }).limit(40);
      if (error) return json({ error: "Could not load render history." }, 500);
      const jobs = await Promise.all((data || []).map(async row => publicJob(row, await resultLink(sb, row))));
      return json({ jobs });
    }

    if (action === "prepare") {
      if (!cfg.ok) return notReady();
      const parsed = Prepare.safeParse(body);
      if (!parsed.success) return json({ error: "Check the render settings and try again.", fields: z.flattenError(parsed.error).fieldErrors }, 400);
      const p = parsed.data;
      const specError = renderSpecError({ operation: p.operation, prompt: p.prompt, aspect: p.aspect, seconds: p.seconds, seed: p.seed ?? 0, audioStart: p.audioStart, videoStart: p.videoStart, imageCount: p.images.length, hasVideo: !!p.video, hasAudio: !!p.audio, consent: p.consent });
      if (specError) return json({ error: specError }, 400);
      const { data: mine } = await sb.from("render_lab_jobs").select("id,status").eq("user_id", uid).in("status", ["staging", "submitting", "queued", "running", "unknown"]);
      if (mine?.some(r => isInFlight(r.status))) return json({ error: "A render is already in progress. Wait for it to finish before starting another.", code: "IN_FLIGHT" }, 409);
      for (const stale of mine || []) { await removeFolder(sb, uid, stale.id); await sb.from("render_lab_jobs").delete().eq("id", stale.id).eq("user_id", uid).eq("status", "staging"); }

      const op = RENDER_OPS[p.operation];
      const seed = p.seed ?? (crypto.getRandomValues(new Uint32Array(1))[0] & SEED_MAX);
      const { error: insertError } = await sb.from("render_lab_jobs").insert({ id: p.requestId, user_id: uid, operation: p.operation, prompt: p.prompt, aspect: p.aspect, seconds: op.format === "png" ? 1 : p.seconds, seed, audio_start: op.audio ? p.audioStart : 0, video_start: op.video ? p.videoStart : 0, consent: p.consent, status: "staging" });
      if (insertError) return json({ error: insertError.code === "23505" ? "This render request was already used. Start a new one." : "Could not stage this render." }, insertError.code === "23505" ? 409 : 500);
      const fail = async (message: string, status = 400) => { await removeFolder(sb, uid, p.requestId); await sb.from("render_lab_jobs").delete().eq("id", p.requestId).eq("user_id", uid).eq("status", "staging"); return json({ error: message }, status); };
      const inputs: { name: string; source: string }[] = [], uploads: { name: string; path: string; token: string }[] = [];
      const stageUpload = async (name: string) => {
        const path = renderPath(uid, p.requestId, name);
        const { data, error } = await bucket(sb).createSignedUploadUrl(path);
        if (error || !data?.token) throw new Error("Could not prepare an upload.");
        uploads.push({ name, path, token: data.token });
      };
      const priorResult = async (jobId: string, format: "png" | "mp4") => {
        const { data } = await sb.from("render_lab_jobs").select("id").eq("id", jobId).eq("user_id", uid).eq("status", "completed").eq("result_format", format).maybeSingle();
        if (!data) throw new Error("That earlier result is not available to reuse.");
        return renderPath(uid, jobId, `result.${format}`);
      };
      const copyIn = async (fromBucket: string, fromPath: string, name: string) => {
        const { error } = await sb.storage.from(fromBucket).copy(fromPath, renderPath(uid, p.requestId, name), { destinationBucket: RENDER_BUCKET });
        if (error) throw new Error("Could not copy the selected media. Pick it again.");
      };
      try {
        for (const [i, image] of p.images.entries()) {
          if (image.source === "upload") { const name = inputName("image", i, image.ext); await stageUpload(name); inputs.push({ name, source: "upload" }); continue; }
          let fromBucket = RENDER_BUCKET, fromPath = "";
          if (image.source === "render") fromPath = await priorResult(image.jobId, "png");
          else if (image.source === "character") {
            const { data: character } = await sb.from("ugc_characters").select("image_paths").eq("id", image.characterId).eq("user_id", uid).maybeSingle();
            fromPath = character?.image_paths?.[image.index] || "";
            if (!fromPath.startsWith(`${uid}/`) || fromPath.includes("..")) throw new Error("That character photo is not available.");
            fromBucket = "character-references";
          } else {
            const owned = ownedObjectError(image.bucket, image.path, uid);
            if (owned) throw new Error(owned);
            fromBucket = image.bucket; fromPath = image.path;
          }
          const ext = (fromPath.split(".").pop() || "").toLowerCase();
          if (!(IMAGE_EXTS as readonly string[]).includes(ext)) throw new Error("Use a PNG, JPG or WEBP image.");
          const name = inputName("image", i, ext);
          await copyIn(fromBucket, fromPath, name); inputs.push({ name, source: image.source });
        }
        if (p.video) {
          if (p.video.source === "upload") await stageUpload("source.mp4"); else await copyIn(RENDER_BUCKET, await priorResult(p.video.jobId, "mp4"), "source.mp4");
          inputs.push({ name: "source.mp4", source: p.video.source });
        }
        if (p.audio) { const name = inputName("audio", 0, p.audio.ext); await stageUpload(name); inputs.push({ name, source: "upload" }); }
      } catch (e) { return await fail(e instanceof Error ? e.message : "Could not stage this render."); }
      const { error: saveError } = await sb.from("render_lab_jobs").update({ inputs }).eq("id", p.requestId).eq("user_id", uid).eq("status", "staging");
      if (saveError) return await fail("Could not stage this render.", 500);
      return json({ requestId: p.requestId, seed, uploads });
    }

    const parsed = ById.safeParse(body);
    if (!parsed.success) return json({ error: "Unknown request." }, 400);
    const { requestId } = parsed.data;
    const { data: found } = await sb.from("render_lab_jobs").select().eq("id", requestId).eq("user_id", uid).maybeSingle();
    if (!found) return json({ error: "Render not found." }, 404);
    let row: Row = found;

    if (action === "status") {
      const result = await refresh(sb, row);
      return json({ job: publicJob(result.row, await resultLink(sb, result.row)), note: result.note || null });
    }
    if (action === "delete") {
      if (isInFlight(row.status)) return json({ error: "This render is still in progress." }, 409);
      await removeFolder(sb, uid, requestId);
      await sb.from("render_lab_jobs").delete().eq("id", requestId).eq("user_id", uid).in("status", ["staging", "completed", "failed"]);
      return json({ deleted: true });
    }

    // submit: the only place a render is ever sent, and only once per request id.
    if (row.status !== "staging") return json({ job: publicJob(row, await resultLink(sb, row)), alreadySent: true });
    if (!cfg.ok) return notReady();
    const discard = async (message: string) => { await removeFolder(sb, uid, requestId); await sb.from("render_lab_jobs").delete().eq("id", requestId).eq("user_id", uid).eq("status", "staging"); return json({ error: message }, 400); };
    const expected: string[] = (row.inputs || []).map((i: Row) => String(i.name));
    const { data: files } = await bucket(sb).list(`${uid}/${requestId}`, { limit: 100 });
    const present = (files || []).map(f => f.name).sort();
    if (present.length !== expected.length || [...expected].sort().some((n, i) => n !== present[i])) return await discard("Some inputs did not finish uploading. Add them again and render.");
    for (const file of files || []) {
      const size = Number(file.metadata?.size || 0);
      if (!size || size > inputMaxBytes(file.name)) return await discard(inputKind(file.name) === "image" ? "Images must be 10 MB or smaller." : "Video and audio must be 45 MB or smaller.");
      const { data: peek } = await bucket(sb).createSignedUrl(renderPath(uid, requestId, file.name), 60);
      const head = peek?.signedUrl ? await fetch(peek.signedUrl, { headers: { Range: "bytes=0-31" } }).then(async r => { const b = r.body?.getReader(); const first = b ? (await b.read()).value : undefined; await b?.cancel(); return first || new Uint8Array(); }).catch(() => new Uint8Array()) : new Uint8Array();
      if (!nameMatchesContent(file.name, sniffMedia(head.slice(0, 32)))) return await discard(`${file.name.startsWith("image") ? "An image" : file.name.endsWith(".mp4") ? "The video" : "The voiceover"} is not a supported file. Use PNG, JPG, WEBP, MP4, MP3 or WAV.`);
    }
    const spec = RENDER_OPS[row.operation as RenderOp];
    const paths = expected.map(n => renderPath(uid, requestId, n));
    const { data: reads } = paths.length ? await bucket(sb).createSignedUrls(paths, 3600) : { data: [] as { path: string | null; signedUrl: string }[] };
    const readUrl = (name: string) => { const path = renderPath(uid, requestId, name); const hit = reads?.find(r => r.path === path)?.signedUrl || ""; return signedUrlMatches(hit, url, "read", path) ? hit : ""; };
    const images = expected.filter(n => inputKind(n) === "image").sort().map(readUrl);
    const videoName = expected.find(n => inputKind(n) === "video"), audioName = expected.find(n => inputKind(n) === "audio");
    const video = videoName ? readUrl(videoName) : null, audio = audioName ? readUrl(audioName) : null;
    const resultPath = renderPath(uid, requestId, `result.${spec.format}`);
    const { data: up } = await bucket(sb).createSignedUploadUrl(resultPath);
    if (images.some(u => !u) || video === "" || audio === "" || !up?.signedUrl || !signedUrlMatches(up.signedUrl, url, "upload", resultPath)) return json({ error: "Could not create private links for this render. Nothing was sent." }, 500);
    let payload;
    try { payload = buildWorkerPayload({ requestId, operation: row.operation, prompt: row.prompt, aspect: row.aspect, seconds: row.seconds, seed: row.seed, audioStart: row.audio_start, videoStart: row.video_start, images, video, audio, upload: up.signedUrl }); }
    catch (e) { return await discard(e instanceof Error ? e.message : "This render could not be prepared."); }

    // Atomic claim: the database allows one in-flight render per owner, and a request leaves staging exactly once.
    const { data: claimed, error: claimError } = await sb.from("render_lab_jobs").update({ status: "submitting", submitted_at: new Date().toISOString() }).eq("id", requestId).eq("user_id", uid).eq("status", "staging").select().maybeSingle();
    if (claimError) return json({ error: claimError.code === "23505" ? "A render is already in progress. Wait for it to finish before starting another." : "Could not start this render. Nothing was sent.", code: claimError.code === "23505" ? "IN_FLIGHT" : undefined }, claimError.code === "23505" ? 409 : 500);
    if (!claimed) { const { data: now } = await sb.from("render_lab_jobs").select().eq("id", requestId).eq("user_id", uid).maybeSingle(); return json({ job: publicJob(now || row), alreadySent: true }); }
    const outcome = classifyRun(await runpod(`${cfg.base}/run`, cfg.apiKey, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }, 30000));
    if (outcome.kind === "accepted") row = await setStatus(sb, claimed, ["submitting"], { status: "queued", provider_job_id: outcome.jobId, error_message: null });
    else if (outcome.kind === "ambiguous") row = await setStatus(sb, claimed, ["submitting"], { status: "unknown", error_message: outcome.message });
    else row = await setStatus(sb, claimed, ["submitting"], { status: "failed", completed_at: new Date().toISOString(), error_message: outcome.message });
    return json({ job: publicJob(row) });
  } catch {
    console.error("render-lab: unexpected failure in", action || "request");
    return json({ error: "The render lab hit an unexpected problem. Nothing new was sent." }, 500);
  }
});
