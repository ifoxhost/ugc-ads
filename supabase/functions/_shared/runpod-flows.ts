// Server-only: the studio's image, Product Motion, talking-video and film-scene flows on the private render worker.
// Each flow saves its request ids before anything is sent, so a retry or a second poll can never send a render twice.
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import {
  FRAME_SHORT, IDENTITY_SHORT, MEDIA_MAX_BYTES, MOTION_SHORT, REALISM_SHORT,
  aspectError, audioDuration, fitPrompt, ownedPublicObject, pickReferences, planParts, sniffMedia, type RenderOp,
} from "./render-rules.ts";
import type { ProviderGate } from "./render-runpod.ts";
import { RenderError, ensureRender, isInFlightStatus, loadRender, refreshRender, renderStage, resultBytes, resultReadUrl, type MediaSource, type Purpose, type RenderRequest } from "./runpod-jobs.ts";
import { CLOUD_MISSING, cloudDestroy, cloudEnv, cloudJoin, cloudLastFrame, cloudUploadVideo } from "./cloudinary-video.ts";
import { synthesizeVoice } from "./fal-ugc.ts";
import { buildMotionEdit, MOTION_CREDIT_COST, submitMotionRender } from "./motion-ad.ts";

type Copy = Record<string, any>;
type Ad = { id: string; user_id: string; status: string; ad_copy: Copy | null; aspect_ratio: string | null; generated_image_url: string | null; generated_video_url: string | null };
export interface PartState { id: string; start: number; seconds: number; status: "pending" | "done"; cloud?: string | null }
import { RUNPOD_FILM_MODEL } from "./long-film.ts";
const STALE_CLAIM_MS = 5 * 60 * 1000;
const storageUrl = () => Deno.env.get("SUPABASE_URL") || "";
const generated = (sb: SupabaseClient) => sb.storage.from("ugc-generated");

/** Reference photos must already be in the caller's own folder of this app's storage; links to other sites are refused. */
export function urlSources(urls: string[], userId: string): MediaSource[] {
  return urls.filter(Boolean).map(url => {
    const owned = ownedPublicObject(url, userId, storageUrl());
    if (!owned) throw new RenderError("One of your reference photos is not stored in this studio. Upload it instead of linking it, then try again. Nothing was started or charged.");
    return { kind: "object", bucket: owned.bucket, path: owned.path };
  });
}
export const characterSources = (paths: string[]): MediaSource[] => paths.map(path => ({ kind: "object", bucket: "character-references", path }));
export function chooseReferences(product: string[], characterPaths: string[], userId: string) {
  return pickReferences(urlSources(product, userId), characterSources(characterPaths));
}

async function readAd(sb: SupabaseClient, userId: string, adId: string): Promise<Ad> {
  const { data, error } = await sb.from("generated_ads").select("id,user_id,status,ad_copy,aspect_ratio,generated_image_url,generated_video_url").eq("id", adId).eq("user_id", userId).maybeSingle();
  if (error || !data) throw new RenderError("Job not found.", 404);
  return data as Ad;
}
/** Merge into the latest saved copy so unrelated keys are preserved. */
async function patchAd(sb: SupabaseClient, userId: string, adId: string, change: (copy: Copy) => Copy, values: Record<string, unknown> = {}): Promise<Copy> {
  const ad = await readAd(sb, userId, adId);
  const next = change({ ...(ad.ad_copy || {}) });
  const { error } = await sb.from("generated_ads").update({ ...values, ad_copy: next }).eq("id", adId).eq("user_id", userId);
  if (error) throw new Error("Could not save render progress. Nothing new was sent.");
  return next;
}
/** One caller moves a job from one step to the next; everyone else sees the step as already taken. */
async function claimStep(sb: SupabaseClient, ad: Ad, from: string, to: string): Promise<boolean> {
  const copy = ad.ad_copy || {};
  const { data } = await sb.from("generated_ads").update({ ad_copy: { ...copy, render: { ...copy.render, state: to, claimedAt: new Date().toISOString() } } }).eq("id", ad.id).eq("user_id", ad.user_id).eq("status", "processing").eq("ad_copy->render->>state", from).select("id").maybeSingle();
  return !!data;
}
async function failAd(sb: SupabaseClient, ad: Ad, message: string) {
  await patchAd(sb, ad.user_id, ad.id, copy => ({ ...copy, error: message, pipelineStage: "failed", render: { ...copy.render, state: "failed" } }), { status: "failed" });
  return { adId: ad.id, status: "failed", error: message };
}
/** A request id is saved a moment before its row exists, so a very recent job is still being prepared, not lost. */
const stillPreparing = (render: Copy) => !!render.startedAt && Date.now() - new Date(render.startedAt).getTime() < 3 * 60 * 1000;
const staleClaim = (render: Copy) => !render.claimedAt || Date.now() - new Date(render.claimedAt).getTime() > STALE_CLAIM_MS;
async function publish(sb: SupabaseClient, path: string, bytes: Uint8Array, contentType: string): Promise<string> {
  const { error } = await generated(sb).upload(path, bytes, { contentType, upsert: true });
  if (error) throw new Error("Could not save the finished file. It is still stored privately; checking again shortly.");
  return generated(sb).getPublicUrl(path).data.publicUrl;
}
const rejected = (row: Copy) => new RenderError(row.error_message || "The render worker did not accept this request. Nothing was charged.", 502, "RENDER_REJECTED");

// ---------- Images (Image Studio, image ads, generated references, storyboard scene images) ----------
export async function startRunpodImage(sb: SupabaseClient, gate: ProviderGate, o: { userId: string; adId: string; direction: string; aspect: string; product: string[]; characterPaths: string[]; consent: boolean }) {
  const badAspect = aspectError(o.aspect); if (badAspect) throw new RenderError(badAspect);
  const refs = chooseReferences(o.product, o.characterPaths, o.userId);
  if (refs.used.length && !o.consent) throw new RenderError("Confirm you are 18 or older and have permission to use the people shown in these references.");
  const fitted = fitPrompt(o.direction, [refs.used.length ? IDENTITY_SHORT : "", REALISM_SHORT]);
  const requestId = crypto.randomUUID();
  await patchAd(sb, o.userId, o.adId, copy => ({ ...copy, imageEngine: "runpod", imageModel: RUNPOD_FILM_MODEL, imageModelLabel: "Image", pipelineStage: "Image queued", render: { provider: "runpod", startedAt: new Date().toISOString(), kind: "image", state: "queued", requestId, referencesUsed: refs.used.length, referencesDropped: refs.dropped, promptTrimmed: fitted.trimmed } }));
  const row = await ensureRender(sb, gate, { requestId, userId: o.userId, adId: o.adId, purpose: "image", operation: refs.used.length ? "reference_image" : "image", prompt: fitted.prompt, aspect: o.aspect, seconds: 1, images: refs.used, consent: o.consent });
  if (row.status === "failed") throw rejected(row);
  return { requestId, referencesDropped: refs.dropped, promptTrimmed: fitted.trimmed };
}

async function finishImage(sb: SupabaseClient, ad: Ad, admin: boolean) {
  const copy = ad.ad_copy || {}, render = copy.render || {};
  if (render.state === "saving" && !staleClaim(render)) return { adId: ad.id, status: "finalizing", stage: "Saving image" };
  const found = await loadRender(sb, ad.user_id, String(render.requestId || ""));
  if ((!found || found.status === "staging") && stillPreparing(render)) return { adId: ad.id, status: "processing", stage: "Image · Preparing" };
  if (!found || found.status === "staging") return failAd(sb, ad, "This image was never sent to the render worker, so nothing was charged. Generate it again.");
  const { row, note } = await refreshRender(sb, found);
  if (row.status === "failed") return failAd(sb, ad, `${row.error_message || "The image could not be rendered."} No plan credit was charged.`);
  if (row.status !== "completed") { const stage = `Image · ${renderStage(row, note)}`; return { adId: ad.id, status: "processing", stage }; }
  if (render.state !== "saving" && !await claimStep(sb, ad, String(render.state), "saving")) return { adId: ad.id, status: "finalizing", stage: "Saving image" };
  const path = `${ad.user_id}/render-${ad.id}.png`;
  const url = await publish(sb, path, await resultBytes(sb, row), "image/png");
  if (!admin && !render.charged) {
    // Marked before charging, so a repeated save can never take a second credit for the same image.
    await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, render: { ...c.render, charged: true } }));
    const { data: charged, error } = await sb.rpc("consume_credit", { _user_id: ad.user_id, _amount: 1 });
    if (error || charged !== true) { await generated(sb).remove([path]); return failAd(sb, ad, "No plan credits remain. No image credit was charged."); }
  }
  const saved = await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, creditsUsed: admin ? 0 : 1, pipelineStage: "done", error: null, render: { ...c.render, state: "done" } }), { status: "completed", generated_image_url: url, completed_at: new Date().toISOString() });
  await sb.from("notifications").insert({ user_id: ad.user_id, type: "ad_completed", title: "Your image is ready", body: String(saved.productName || "Image"), url: `/library?ad=${ad.id}` });
  return { adId: ad.id, status: "completed", generatedImageUrl: url };
}

// ---------- Ordered parts: a shot longer than 5 seconds is rendered part by part, each continuing from the previous last frame ----------
export function plannedParts(existing: unknown, totalSeconds: number): PartState[] {
  const plan = planParts(totalSeconds);
  const saved = Array.isArray(existing) ? existing as PartState[] : [];
  const reusable = saved.length === plan.length && saved.every((p, i) => p && typeof p.id === "string" && p.start === plan[i].start && p.seconds === plan[i].seconds);
  return reusable ? saved.map(p => ({ ...p })) : plan.map(p => ({ id: crypto.randomUUID(), start: p.start, seconds: p.seconds, status: "pending" as const, cloud: null }));
}
type PartSpec = Pick<RenderRequest, "operation" | "prompt" | "images" | "audio" | "audioStart" | "consent">;
async function partFrame(sb: SupabaseClient, userId: string, parts: PartState[], index: number, save: (parts: PartState[]) => Promise<void>): Promise<Uint8Array> {
  const env = cloudEnv(); if (!env) throw new RenderError(CLOUD_MISSING, 503, "JOIN_UNAVAILABLE");
  const row = await loadRender(sb, userId, parts[index].id);
  if (!row || row.status !== "completed") throw new Error("The previous part is not saved yet.");
  const publicId = `ugc-parts/${userId}/${parts[index].id}`;
  const meta = await cloudUploadVideo(env, await resultReadUrl(sb, row), publicId);
  parts[index] = { ...parts[index], cloud: publicId }; await save(parts);
  return cloudLastFrame(env, publicId, meta);
}
async function driveParts(sb: SupabaseClient, gate: ProviderGate, o: { userId: string; adId: string; sceneId?: string | null; purpose: Purpose; aspect: string; parts: PartState[]; save: (parts: PartState[]) => Promise<void>; spec: (part: PartState, index: number, previousFrame: () => Promise<Uint8Array>) => Promise<PartSpec>; accepted?: (index: number) => Promise<void> }): Promise<{ state: "running"; status: string } | { state: "failed"; error: string } | { state: "ready" }> {
  const total = o.parts.length;
  for (let i = 0; i < total; i++) {
    const part = o.parts[i];
    if (part.status === "done") continue;
    let row = await loadRender(sb, o.userId, part.id);
    if (!row || row.status === "staging") {
      const spec = await o.spec(part, i, () => partFrame(sb, o.userId, o.parts, i - 1, o.save));
      try { row = await ensureRender(sb, gate, { ...spec, requestId: part.id, userId: o.userId, adId: o.adId, sceneId: o.sceneId || null, purpose: o.purpose, part: i, aspect: o.aspect, seconds: part.seconds }); }
      catch (e) {
        if (e instanceof RenderError && e.code === "RENDER_BUSY") return { state: "running", status: "Waiting for a free render slot" };
        // Switching the worker off never fails a shot that is part-way through; it waits until the worker is back.
        if (e instanceof RenderError && e.code === "RENDER_NOT_READY") return { state: "running", status: "Paused · the render worker is switched off" };
        throw e;
      }
      // Still being prepared by another check: nothing has been sent yet, so nothing is counted or charged.
      if (row.status === "staging") return { state: "running", status: `${total > 1 ? `part ${i + 1} of ${total} · ` : ""}Preparing` };
      if (row.status !== "failed") await o.accepted?.(i);
    }
    let note: string | undefined;
    if (isInFlightStatus(row.status)) ({ row, note } = await refreshRender(sb, row));
    if (row.status === "failed") {
      // A failed request id is finished for good; a later retry of this part uses a new id.
      o.parts[i] = { ...part, id: crypto.randomUUID(), cloud: null }; await o.save(o.parts);
      return { state: "failed", error: `${total > 1 ? `Part ${i + 1} of ${total}: ` : ""}${row.error_message || "The render failed."}` };
    }
    if (row.status !== "completed") return { state: "running", status: `${total > 1 ? `part ${i + 1} of ${total} · ` : ""}${renderStage(row, note)}` };
    o.parts[i] = { ...o.parts[i], status: "done" }; await o.save(o.parts);
  }
  return { state: "ready" };
}
async function joinParts(sb: SupabaseClient, userId: string, parts: PartState[], save: (parts: PartState[]) => Promise<void>): Promise<Uint8Array> {
  const rows = [];
  for (const part of parts) { const row = await loadRender(sb, userId, part.id); if (!row || row.status !== "completed") throw new Error("A rendered part is missing, so the shot was not joined."); rows.push(row); }
  if (parts.length === 1) return resultBytes(sb, rows[0]);
  const env = cloudEnv(); if (!env) throw new RenderError(CLOUD_MISSING, 503, "JOIN_UNAVAILABLE");
  for (const [i, part] of parts.entries()) {
    if (part.cloud) continue;
    const publicId = `ugc-parts/${userId}/${part.id}`;
    await cloudUploadVideo(env, await resultReadUrl(sb, rows[i]), publicId);
    parts[i] = { ...part, cloud: publicId }; await save(parts);
  }
  const ids = parts.map(p => String(p.cloud));
  const bytes = await cloudJoin(env, ids);
  // Forget the temporary copies before deleting them, so a save that fails afterwards simply uploads and joins again.
  for (const i of parts.keys()) parts[i] = { ...parts[i], cloud: null };
  await save(parts);
  await cloudDestroy(env, ids).catch(() => undefined);
  return bytes;
}
const partHint = (index: number, total: number) => total === 1 ? "" : `Part ${index + 1} of ${total} of one continuous shot: ${index === 0 ? "begin the action" : "continue the action seamlessly"}${index === total - 1 ? " and complete it" : ""}.`;

// ---------- Film and storyboard scenes ----------
export interface SceneDrive { userId: string; adId: string; sceneId: string; direction: string; aspect: string; duration: number; parts: unknown; first: { operation: Extract<RenderOp, "image_video" | "reference_video" | "text_video">; images: MediaSource[] }; save: (parts: PartState[]) => Promise<void> }
export type SceneResult = { state: "running"; status: string; parts: PartState[] } | { state: "failed"; error: string; parts: PartState[] } | { state: "done"; bytes: Uint8Array; parts: PartState[] };
/** Before spending anything: the scene must fit what the worker can render. */
export function sceneSupportError(o: { aspect: string; duration: number; referenceVideoUrl?: string | null }): string | null {
  if (o.referenceVideoUrl) return "Reference videos are not supported by the current renderer. Remove the reference video from this scene, then render it. Nothing was started or charged.";
  if (!Number.isInteger(o.duration) || o.duration < 1) return "Scenes need a whole number of seconds.";
  if (o.duration > 5 && !cloudEnv()) return CLOUD_MISSING;
  return aspectError(o.aspect);
}
export async function driveRunpodScene(sb: SupabaseClient, gate: ProviderGate, o: SceneDrive): Promise<SceneResult> {
  const parts = plannedParts(o.parts, o.duration);
  await o.save(parts);
  let trimmed = false;
  const progress = await driveParts(sb, gate, {
    userId: o.userId, adId: o.adId, sceneId: o.sceneId, purpose: "scene_part", aspect: o.aspect, parts, save: o.save,
    spec: async (_part, index, previousFrame) => {
      const first = index === 0;
      const images = first ? o.first.images : [{ kind: "bytes" as const, bytes: await previousFrame(), ext: "png" }];
      const operation: RenderOp = first ? o.first.operation : "image_video";
      const fitted = fitPrompt(o.direction, [partHint(index, parts.length), operation === "image_video" ? FRAME_SHORT : operation === "reference_video" ? IDENTITY_SHORT : "", MOTION_SHORT, REALISM_SHORT]);
      trimmed = trimmed || fitted.trimmed;
      return { operation, prompt: fitted.prompt, images, consent: null };
    },
  });
  if (progress.state === "failed") return { state: "failed", error: progress.error, parts };
  if (progress.state === "running") return { state: "running", status: `${progress.status}${trimmed ? " · the scene direction was shortened to fit the renderer" : ""}`, parts };
  return { state: "done", bytes: await joinParts(sb, o.userId, parts, o.save), parts };
}

// ---------- Product Motion: three stills, then the existing voiceover and motion finishing ----------
export async function startRunpodMotion(sb: SupabaseClient, gate: ProviderGate, o: { userId: string; adId: string; baseCopy: Copy; direction: string; shots: string[]; aspect: string; product: string[]; characterPaths: string[]; durationSec: number; captions: string[] }) {
  const badAspect = aspectError(o.aspect); if (badAspect) throw new RenderError(badAspect);
  const refs = chooseReferences(o.product, o.characterPaths, o.userId);
  const frames = o.shots.map(() => crypto.randomUUID());
  await patchAd(sb, o.userId, o.adId, copy => ({ ...copy, ...o.baseCopy, imageEngine: "runpod", imageModel: RUNPOD_FILM_MODEL, pipelineStage: `Creating ${frames.length} shot images`, motion: { provider: "shotstack", state: "preparing", durationSec: o.durationSec, sourceImages: [], captions: o.captions }, render: { provider: "runpod", startedAt: new Date().toISOString(), kind: "motion", state: "frames", frames, referencesUsed: refs.used.length, referencesDropped: refs.dropped } }));
  for (const [i, requestId] of frames.entries()) {
    const fitted = fitPrompt(`${o.shots[i]} ${o.direction}`, ["One standalone advertising frame, not a collage, storyboard or split screen.", refs.used.length ? IDENTITY_SHORT : "", REALISM_SHORT]);
    const row = await ensureRender(sb, gate, { requestId, userId: o.userId, adId: o.adId, purpose: "motion_frame", part: i, operation: refs.used.length ? "reference_image" : "image", prompt: fitted.prompt, aspect: o.aspect, seconds: 1, images: refs.used, consent: null });
    if (row.status === "failed") throw rejected(row);
  }
}
async function advanceMotion(sb: SupabaseClient, ad: Ad, admin: boolean) {
  const copy = ad.ad_copy || {}, render = copy.render || {}, draft = copy.draft || {};
  if (render.state === "finishing") return staleClaim(render) ? failAd(sb, ad, "Product Motion finishing was interrupted. Generate it again; no plan credit was charged for this attempt.") : { adId: ad.id, status: "processing", stage: "Adding motion" };
  const ids: string[] = Array.isArray(render.frames) ? render.frames : [];
  const rows = [];
  for (const id of ids) {
    const found = await loadRender(sb, ad.user_id, id);
    if ((!found || found.status === "staging") && stillPreparing(render)) return { adId: ad.id, status: "processing", stage: "Creating shot images" };
    if (!found || found.status === "staging") return failAd(sb, ad, "A shot image was never sent to the render worker. Generate Product Motion again; no plan credit was charged.");
    const { row } = await refreshRender(sb, found);
    if (row.status === "failed") return failAd(sb, ad, `${row.error_message || "A shot image could not be rendered."} No plan credit was charged.`);
    rows.push(row);
  }
  const ready = rows.filter(row => row.status === "completed").length;
  if (ready < rows.length || !rows.length) { const stage = `Creating shot images · ${ready} of ${rows.length} ready`; await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, pipelineStage: stage })); return { adId: ad.id, status: "processing", stage }; }
  const motionKey = Deno.env.get("SHOTSTACK_API_KEY");
  if (!motionKey) return failAd(sb, ad, "Product Motion finishing is not configured. No plan credit was charged.");
  if (!await claimStep(sb, ad, "frames", "finishing")) return { adId: ad.id, status: "processing", stage: "Adding motion" };
  const sourceImages: string[] = [];
  for (const [i, row] of rows.entries()) sourceImages.push(await publish(sb, `${ad.user_id}/ugc-${ad.id}-motion-${i + 1}.png`, await resultBytes(sb, row), "image/png"));
  const script = draft.scripts?.[draft.selectedScript] || {};
  const audioUrl = draft.motionVoiceover ? await synthesizeVoice([script.hook, script.body, script.cta].filter(Boolean).join(" "), String(draft.demographics?.gender || "").toLowerCase().startsWith("m") ? "am_michael" : "af_heart") : null;
  const job = await submitMotionRender(motionKey, buildMotionEdit(sourceImages, copy.motion.captions, audioUrl, draft.aspectRatio, Number(copy.motion.durationSec) as 15 | 30));
  if (!admin) {
    const { data: charged, error } = await sb.rpc("consume_credit", { _user_id: ad.user_id, _amount: MOTION_CREDIT_COST });
    if (error || charged !== true) { await failAd(sb, ad, "No credits left."); return { adId: ad.id, status: "failed", error: "An active plan with available credits is required.", code: "NO_SUBSCRIPTION" }; }
  }
  await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, pipelineStage: "animating three shots", render: { ...c.render, state: "done" }, motion: { ...c.motion, state: "rendering", renderId: job.renderId, sourceImages, voiceoverUrl: audioUrl } }), { generated_image_url: sourceImages[0] });
  return { adId: ad.id, status: "processing", stage: "Adding motion" };
}

// ---------- Talking video: a portrait still, the existing voiceover, then lip-synced parts ----------
const TALK_DIRECTION = "The person in the image speaks the voiceover naturally to camera with accurate lip sync, subtle head movement, natural blinking and a steady friendly expression. Keep the framing, product, clothing and background unchanged.";
export async function startRunpodTalk(sb: SupabaseClient, gate: ProviderGate, o: { userId: string; adId: string; baseCopy: Copy; direction: string; aspect: string; product: string[]; characterPaths: string[] }) {
  const badAspect = aspectError(o.aspect); if (badAspect) throw new RenderError(badAspect);
  const refs = chooseReferences(o.product, o.characterPaths, o.userId);
  const fitted = fitPrompt(o.direction, [refs.used.length ? IDENTITY_SHORT : "", REALISM_SHORT]);
  const portraitId = crypto.randomUUID();
  await patchAd(sb, o.userId, o.adId, copy => ({ ...copy, ...o.baseCopy, pipelineStage: "Creating the creator shot", render: { provider: "runpod", startedAt: new Date().toISOString(), kind: "talk", state: "portrait", portraitId, referencesUsed: refs.used.length, referencesDropped: refs.dropped, promptTrimmed: fitted.trimmed } }));
  const row = await ensureRender(sb, gate, { requestId: portraitId, userId: o.userId, adId: o.adId, purpose: "portrait", operation: refs.used.length ? "reference_image" : "image", prompt: fitted.prompt, aspect: o.aspect, seconds: 1, images: refs.used, consent: null });
  if (row.status === "failed") throw rejected(row);
}
async function advanceTalk(sb: SupabaseClient, gate: ProviderGate, ad: Ad, admin: boolean): Promise<Copy> {
  let copy = ad.ad_copy || {}, render = copy.render || {};
  const draft = copy.draft || {};
  const interrupted = () => failAd(sb, ad, `The talking video was interrupted while ${render.state === "voice" ? "recording the voiceover" : "joining its parts"}. Generate it again.${render.charged ? "" : " No plan credit was charged."}`);
  if (render.state === "portrait") {
    const found = await loadRender(sb, ad.user_id, String(render.portraitId || ""));
    if ((!found || found.status === "staging") && stillPreparing(render)) return { adId: ad.id, status: "processing", stage: "Creator shot · Preparing" };
    if (!found || found.status === "staging") return failAd(sb, ad, "The creator shot was never sent to the render worker. Generate the video again; no plan credit was charged.");
    const { row, note } = await refreshRender(sb, found);
    if (row.status === "failed") return failAd(sb, ad, `${row.error_message || "The creator shot could not be rendered."} No plan credit was charged.`);
    if (row.status !== "completed") return { adId: ad.id, status: "processing", stage: `Creator shot · ${renderStage(row, note)}` };
    if (!await claimStep(sb, ad, "portrait", "voice")) return { adId: ad.id, status: "processing", stage: "Recording voiceover" };
    const portraitUrl = await publish(sb, `${ad.user_id}/ugc-${ad.id}.png`, await resultBytes(sb, row), "image/png");
    await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, pipelineStage: "recording voiceover" }), { generated_image_url: portraitUrl });
    const script = draft.scripts?.[draft.selectedScript] || {};
    const voiceUrl = await synthesizeVoice([script.hook, script.body, script.cta].filter(Boolean).join(" "), String(draft.demographics?.gender || "").toLowerCase().startsWith("m") ? "am_michael" : "af_heart");
    const response = await fetch(voiceUrl, { signal: AbortSignal.timeout(60000) });
    if (!response.ok) return failAd(sb, ad, "The voiceover could not be downloaded. No plan credit was charged.");
    const audio = new Uint8Array(await response.arrayBuffer());
    const kind = sniffMedia(audio.slice(0, 32)), seconds = audioDuration(audio);
    if ((kind !== "wav" && kind !== "mp3") || audio.length > MEDIA_MAX_BYTES || !seconds || seconds <= 0) return failAd(sb, ad, "The voiceover's length could not be read, so nothing was rendered or charged. Try again, or shorten the script.");
    let parts: PartState[];
    try { parts = plannedParts(null, Math.max(1, Math.ceil(seconds))); } catch (e) { return failAd(sb, ad, e instanceof Error ? e.message : "The voiceover is too long."); }
    if (parts.length > 1 && !cloudEnv()) return failAd(sb, ad, CLOUD_MISSING.replace("keep the shot to 5 seconds", "shorten the script to about 5 seconds of speech"));
    const audioPath = `${ad.user_id}/ugc-${ad.id}-voice.${kind}`;
    const publicVoice = await publish(sb, audioPath, audio, kind === "wav" ? "audio/wav" : "audio/mpeg");
    copy = await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, voiceoverUrl: publicVoice, pipelineStage: `Rendering talking video · ${parts.length} part${parts.length > 1 ? "s" : ""}`, render: { ...c.render, state: "parts", parts, audio: { path: audioPath, seconds: Math.ceil(seconds) }, charged: false } }));
    render = copy.render;
  }
  if (render.state === "voice" || render.state === "joining") return staleClaim(render) ? interrupted() : { adId: ad.id, status: "processing", stage: render.state === "voice" ? "Recording voiceover" : "Joining the parts" };
  if (render.state !== "parts") return { adId: ad.id, status: ad.status, videoUrl: ad.generated_video_url };
  const parts = plannedParts(render.parts, Number(render.audio?.seconds));
  const save = async (next: PartState[]) => { await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, render: { ...c.render, parts: next } })); };
  const progress = await driveParts(sb, gate, {
    userId: ad.user_id, adId: ad.id, purpose: "talk_part", aspect: String(draft.aspectRatio || ad.aspect_ratio || "9:16"), parts, save,
    spec: async (part, index, previousFrame) => ({
      operation: "talk", prompt: fitPrompt(TALK_DIRECTION, [partHint(index, parts.length), MOTION_SHORT]).prompt, consent: null, audioStart: part.start,
      images: [index === 0 ? { kind: "result", requestId: String(render.portraitId), format: "png" } : { kind: "bytes", bytes: await previousFrame(), ext: "png" }],
      audio: { kind: "object", bucket: "ugc-generated", path: String(render.audio.path) },
    }),
    accepted: async index => {
      // One plan credit per talking video, taken once when its first part is accepted.
      if (index !== 0 || admin) return;
      const latest = await readAd(sb, ad.user_id, ad.id);
      if (latest.ad_copy?.render?.charged) return;
      await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, render: { ...c.render, charged: true } }));
      const { error } = await sb.rpc("consume_credit", { _user_id: ad.user_id, _amount: 1 });
      if (error) console.error("consume_credit failed for a talking video");
    },
  });
  if (progress.state === "failed") return failAd(sb, ad, `${progress.error} Finished parts are kept, but this video was not completed.`);
  if (progress.state === "running") { const stage = `Talking video · ${progress.status}`; await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, pipelineStage: stage })); return { adId: ad.id, status: "processing", stage }; }
  const fresh = await readAd(sb, ad.user_id, ad.id);
  if (!await claimStep(sb, fresh, "parts", "joining")) return { adId: ad.id, status: "processing", stage: "Joining the parts" };
  let videoUrl: string;
  try { videoUrl = await publish(sb, `${ad.user_id}/ugc-${ad.id}.mp4`, await joinParts(sb, ad.user_id, parts, save), "video/mp4"); }
  catch (e) {
    // Every part is saved; put the job back so the next check tries the join again.
    await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, render: { ...c.render, state: "parts" } }));
    return { adId: ad.id, status: "processing", stage: e instanceof Error ? e.message : "Joining will be tried again" };
  }
  const saved = await patchAd(sb, ad.user_id, ad.id, c => ({ ...c, pipelineStage: "done", completedVideoUrl: videoUrl, error: null, render: { ...c.render, state: "done" } }), { status: "completed", generated_video_url: videoUrl, video_duration: Number(render.audio?.seconds) || null, completed_at: new Date().toISOString() });
  await sb.from("notifications").insert({ user_id: ad.user_id, type: "ad_completed", title: "Your UGC video ad is ready", body: String(saved.productName || "Video ad"), url: `/library?ad=${ad.id}` });
  return { adId: ad.id, status: "completed", videoUrl };
}

/** Which saved jobs this module finishes. Film scenes are driven by the film runner instead. */
export function runpodAdKind(copy: Copy | null | undefined): "image" | "motion" | "talk" | null {
  const render = copy?.render;
  if (render?.provider !== "runpod") return null;
  if (render.kind === "image" || render.kind === "talk") return render.kind;
  return render.kind === "motion" && ["frames", "finishing"].includes(render.state) ? "motion" : null;
}
/** Move one saved Runpod job forward. Safe to call from the page, a refresh or the scheduled poller, in any order. */
export async function advanceRunpodAd(sb: SupabaseClient, gate: ProviderGate, userId: string, adId: string, admin: boolean): Promise<Copy> {
  const ad = await readAd(sb, userId, adId);
  const kind = runpodAdKind(ad.ad_copy);
  if (!kind || ad.status !== "processing") return { adId, status: ad.status, generatedImageUrl: ad.generated_image_url, videoUrl: ad.generated_video_url, error: ad.ad_copy?.error || null };
  return kind === "image" ? finishImage(sb, ad, admin) : kind === "motion" ? advanceMotion(sb, ad, admin) : advanceTalk(sb, gate, ad, admin);
}
/** Scheduled poller: finish saved Runpod images, Product Motion stills and talking videos even when no page is open. */
export async function processRunpodAds(sb: SupabaseClient, gate: ProviderGate, limit = 6): Promise<number> {
  const { data: ads, error } = await sb.from("generated_ads").select("id,user_id,ad_copy").eq("status", "processing").is("deleted_at", null).eq("ad_copy->render->>provider", "runpod").in("ad_copy->render->>kind", ["image", "motion", "talk"]).order("video_last_checked_at", { nullsFirst: true }).limit(limit);
  if (error) throw new Error("Could not check saved renders.");
  let processed = 0;
  for (const ad of ads || []) {
    if (!runpodAdKind(ad.ad_copy)) continue;
    try {
      const { data: admin } = await sb.rpc("has_role", { _user_id: ad.user_id, _role: "admin" });
      await advanceRunpodAd(sb, gate, ad.user_id, ad.id, Boolean(admin)); processed++;
    } catch (e) {
      const message = e instanceof Error ? e.message : "The render could not be finished.";
      if (e instanceof RenderError && e.code !== "RENDER_BUSY") await sb.from("generated_ads").update({ status: "failed", ad_copy: { ...ad.ad_copy, error: message, pipelineStage: "failed" } }).eq("id", ad.id).eq("user_id", ad.user_id).eq("status", "processing");
      else console.error("Saved render will be checked again", { adId: ad.id });
    }
    await sb.from("generated_ads").update({ video_last_checked_at: new Date().toISOString() }).eq("id", ad.id).eq("user_id", ad.user_id);
  }
  return processed;
}
