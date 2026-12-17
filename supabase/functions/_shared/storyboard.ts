import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@4";
import { advanceFilm, resumeFilm } from "./film-runner.ts";
import { storyboardFramePath, storyboardStartFrame } from "./storyboard-rules.ts";
import { mp4MovieDuration, validateH3Loras } from "./h3-scene-rules.ts";
import { loadH3Loras } from "./sogni-prism.ts";
import { withFilmWorkerLease } from "./film-worker-lease.ts";
import { renderGate } from "./runpod-jobs.ts";

const Input = z.object({ action: z.enum(["storyboard-status", "storyboard-save", "storyboard-render", "storyboard-frame", "storyboard-batch", "storyboard-stop"]), regenerate: z.boolean().optional(), adId: z.string().uuid(), index: z.number().int().min(0).max(39).optional(), prompt: z.string().trim().min(1).max(7000).optional(), referenceMode: z.enum(["previous", "custom"]).optional(), imageAdId: z.string().uuid().optional(), path: z.string().max(300).optional(), videoUrl: z.string().url().optional(), videoMode: z.enum(["first-frame", "references"]).optional(), videoEngine: z.enum(["h3", "wan3"]).optional(), wan3Resolution: z.number().int().min(480).max(1080).optional(), loras: z.array(z.object({id:z.string().min(1).max(100),strength:z.number().finite()})).max(8).optional(), referenceVideoPath:z.string().max(300).nullable().optional() });
export async function handleStoryboard(sb: SupabaseClient, userId: string, body: unknown, leaseHeld = false): Promise<any> {
  const parsed = Input.safeParse(body);
  if (!parsed.success) throw Object.assign(new Error("Choose a valid storyboard, scene and reference."), { statusCode: 400 });
  if (leaseHeld || parsed.data.action === "storyboard-status") return handleStoryboardUnlocked(sb, userId, body, leaseHeld);
  return withFilmWorkerLease(sb, userId, parsed.data.adId, () => handleStoryboardUnlocked(sb, userId, body, false));
}
async function handleStoryboardUnlocked(sb: SupabaseClient, userId: string, body: unknown, fromWorker: boolean): Promise<any> {
  const parsed = Input.safeParse(body);
  if (!parsed.success) throw Object.assign(new Error("Choose a valid storyboard, scene and reference."), { statusCode: 400 });
  const input = parsed.data;
  const { data: ad, error } = await sb.from("generated_ads").select("id,status,ad_copy").eq("id", input.adId).eq("user_id", userId).is("deleted_at", null).maybeSingle();
  if (error || !ad || !ad.ad_copy?.film?.storyboard) throw new Error("Choose a new storyboard project; existing films are unchanged.");
  const copy = ad.ad_copy;
  const { data: scenes, error: sceneError } = await sb.from("video_scenes").select("id,index,prompt").eq("ad_id", ad.id).eq("user_id", userId).order("index");
  if (sceneError || !scenes?.length) throw new Error("Could not load the storyboard.");
  if (input.action === "storyboard-status") {
    if (ad.status === "completed") return { adId: ad.id, status: "completed", scenes: scenes.map(s => ({ ...s.prompt, prompt: s.prompt.text, index: s.index, id: s.id })) };
    const batch = copy.film.videoBatch;
    if (ad.status === "failed" && scenes.some(s => s.prompt.error?.includes("Sogni paused this scene"))) return { ...await advanceFilm(sb, userId, ad.id), batch };
    const rendering = scenes.some(s => s.prompt.status === "rendering");
    return { adId: ad.id, batch, stage: copy.pipelineStage, error: copy.film.error || null, status: ad.status === "failed" ? "failed" : rendering || ["running", "stopping"].includes(batch?.state) ? "processing" : scenes.every(s => s.prompt.status === "done") ? "awaiting_assembly" : "storyboard_review", scenes: scenes.map(s => ({ ...s.prompt, prompt: s.prompt.text, index: s.index, id: s.id })) };
  }
  if (ad.status === "completed") throw new Error("This film is saved. Start a new storyboard to make another version.");
  if (input.action === "storyboard-stop") {
    const batch = copy.film.videoBatch;
    if (!batch || !["running", "stopping"].includes(batch.state)) return { stopped: true };
    const active = scenes.some(s => s.prompt.status === "rendering") || copy.film.selectedScene != null;
    const { error } = await sb.from("generated_ads").update({ ad_copy: { ...copy, film: { ...copy.film, videoBatch: { ...batch, state: active ? "stopping" : "stopped" } }, pipelineStage: active ? "Stopping after the current scene" : "Scene batch stopped" } }).eq("id", ad.id).eq("user_id", userId);
    if (error) throw new Error("Could not stop the saved scene batch.");
    return { stopped: !active };
  }
  if (input.action === "storyboard-batch") {
    if (scenes.some(s => s.prompt.status === "rendering") || copy.film.selectedScene != null || ["running", "stopping"].includes(copy.film.videoBatch?.state)) throw new Error("A scene batch is already running. Refresh its saved progress.");
    const { error } = await sb.from("generated_ads").update({ status: "processing", ad_copy: { ...copy, error: null, pipelineStage: "Scene videos queued in background", film: { ...copy.film, backgroundEnabled: true, error: null, videoBatch: { state: "running", nextIndex: 0, regenerate: input.regenerate === true }, state: "queued" } } }).eq("id", ad.id).eq("user_id", userId);
    if (error) throw new Error("Could not save the scene video queue.");
    return { queued: true, batch: { state: "running" } };
  }
  if (!fromWorker && ["running", "stopping"].includes(copy.film.videoBatch?.state)) throw new Error("Stop the scene batch before editing its references.");
  const scene = scenes.find(s => s.index === input.index);
  if (!scene) throw new Error("Choose a storyboard scene.");
  const state = scene.prompt;
  if (scenes.some(s => s.prompt.status === "rendering")) throw new Error("Wait for the rendering scene to finish before editing or rendering another.");
  let frameUrl: string | undefined;
  if (input.path) {
    if (!storyboardFramePath(userId, input.path)) throw new Error("Choose a reference uploaded to your account.");
    const file = input.path.split("/")[1];
    const { data: files, error: fileError } = await sb.storage.from("product-images").list(userId, { search: file });
    if (fileError || !files?.some(f => f.name === file && /^image\/(png|jpeg|webp)$/.test(f.metadata?.mimetype || ""))) throw new Error("The uploaded frame is missing or invalid.");
    frameUrl = sb.storage.from("product-images").getPublicUrl(input.path).data.publicUrl;
  }
  if (input.action === "storyboard-frame") {
    if (!frameUrl || state.status !== "done" || input.videoUrl !== state.videoUrl) throw new Error("Capture the final frame of this scene's current saved clip.");
    const { error: saved } = await sb.from("video_scenes").update({ prompt: { ...state, endFrameUrl: frameUrl } }).eq("id", scene.id).eq("user_id", userId);
    if (saved) throw new Error("Could not save the continuation frame.");
    return { endFrameUrl: frameUrl };
  }
  if (input.action === "storyboard-save") {
    const mode = input.videoMode || state.videoMode || "first-frame";
    if (input.loras?.length && renderGate().provider !== "runpod") validateH3Loras(input.loras, await loadH3Loras(mode));
    let videoPatch = {};
    if (input.referenceVideoPath === null) videoPatch = {referenceVideoPath:null,referenceVideoUrl:null,referenceVideoDuration:null};
    else if (input.referenceVideoPath && input.referenceVideoPath !== state.referenceVideoPath) {
      const path = input.referenceVideoPath;
      if (!path.startsWith(`${userId}/`) || path.split("/").length !== 2 || path.includes("..") || !/\.mp4$/i.test(path)) throw new Error("Choose an MP4 uploaded to your account.");
      const file = path.split("/")[1];
      const {data:files,error:fileError} = await sb.storage.from("product-images").list(userId,{search:file});
      const stored = files?.find(f=>f.name===file);
      if (fileError || !stored || stored.metadata?.mimetype !== "video/mp4" || !Number(stored.metadata?.size) || Number(stored.metadata.size) > 50 * 1024 * 1024) throw new Error("Use an MP4 reference up to 50 MB.");
      const {data:blob,error:downloadError} = await sb.storage.from("product-images").download(path);
      if (downloadError || !blob || blob.size > 50 * 1024 * 1024) throw new Error("Could not verify the uploaded video reference.");
      const duration = mp4MovieDuration(new Uint8Array(await blob.arrayBuffer()));
      videoPatch = {referenceVideoPath:path,referenceVideoUrl:sb.storage.from("product-images").getPublicUrl(path).data.publicUrl,referenceVideoDuration:duration};
    }
    if (input.imageAdId) {
      const { data: image } = await sb.from("generated_ads").select("generated_image_url,status,ad_copy").eq("id", input.imageAdId).eq("user_id", userId).maybeSingle();
      if (!image || image.ad_copy?.draft?.storyboardScene !== scene.index || image.ad_copy?.draft?.storyboardId !== ad.id) throw new Error("Choose an image generated for this scene.");
      if (image.status === "completed" && image.generated_image_url) frameUrl = image.generated_image_url;
      else if (!["processing", "finalizing"].includes(image.status)) throw new Error("This scene image failed. Keep the current reference or generate a new image.");
    }
    const updated = { ...state, ...videoPatch, ...(input.videoMode ? {videoMode:input.videoMode}:{}), ...(input.videoEngine ? {videoEngine:input.videoEngine}:{}), ...(input.wan3Resolution ? {wan3Resolution:input.wan3Resolution}:{}), ...(input.loras ? {loras:input.loras}:{}), ...(input.prompt ? { text: input.prompt } : {}), ...(input.referenceMode ? { referenceMode: input.referenceMode } : {}), ...(input.imageAdId ? { pendingImageAdId: frameUrl ? null : input.imageAdId } : {}), ...(frameUrl ? { startImageUrl: frameUrl, referenceMode: "custom", imageAdId: input.imageAdId || null, pendingImageAdId: null } : {}) };
    const { error: saved } = await sb.from("video_scenes").update({ prompt: updated }).eq("id", scene.id).eq("user_id", userId);
    if (saved) throw new Error("Could not save the scene.");
    const filmScenes = (copy.draft?.filmScenes || []).map((s: Record<string, unknown>, index: number) => index === scene.index ? { ...s, prompt: updated.text, videoMode:updated.videoMode, videoEngine:updated.videoEngine || "h3", wan3Resolution:updated.wan3Resolution || 720, loras:updated.loras || [], referenceVideoPath:updated.referenceVideoPath || null, referenceVideoUrl:updated.referenceVideoUrl || null, referenceVideoDuration:updated.referenceVideoDuration || null, startImageUrl: updated.startImageUrl || null, referenceMode: updated.referenceMode, imageAdId: updated.pendingImageAdId || updated.imageAdId || null } : s);
    const { error: draftError } = await sb.from("generated_ads").update({ad_copy:{...copy,draft:{...copy.draft,storyboardId:ad.id,filmScenes}}}).eq("id",ad.id).eq("user_id",userId);
    if (draftError) throw new Error("Scene saved but draft could not be updated. Refresh before editing again.");
    return { saved: true };
  }
  const previous = scenes.find(s => s.index === scene.index - 1);
  storyboardStartFrame({ ...state, index: scene.index }, previous ? { ...previous.prompt, index: previous.index } : undefined);
  if (state.failureCode === "SOGNI_OUTPUT_WITHHELD") throw new Error(state.error || "The provider withheld this scene. Change the scene before starting a new request.");
  if (state.workflowId && (state.providerPaused || state.error?.includes("Sogni paused this scene"))) {
    if (fromWorker) throw new Error(state.error || "This scene is paused. Resume explicitly before continuing the batch.");
    return resumeFilm(sb, userId, ad.id, true);
  }
  const updated = { ...state, status: "pending", workflowId: null, error: null, endFrameUrl: null, versions: [...(state.versions || []), ...(state.status === "done" && state.videoUrl ? [state.videoUrl] : [])], attempt: Number(state.attempt || 0) + (state.status === "done" ? 1 : 0), ...(state.status === "done" ? { parts: null, creditUsed: false } : {}) };
  const queuedCopy = { ...copy, error: null, film: { ...copy.film, backgroundEnabled: true, ...(fromWorker && copy.film.videoBatch ? { videoBatch: { ...copy.film.videoBatch, nextIndex: scene.index + 1 } } : {}), selectedScene: scene.index, state: "queued", error: null } };
  const { data: claimed, error: claimError } = await sb.rpc("queue_storyboard_scene", { _ad_id: ad.id, _user_id: userId, _scene_id: scene.id, _copy: queuedCopy, _prompt: updated });
  if (claimError || !claimed) throw new Error("Could not queue the scene. Another request may be in progress; refresh its saved status.");
  try { return await advanceFilm(sb, userId, ad.id, true); }
  catch (e) {
    // Keep the atomic queued scene and its attempt: an accepted job may not yet have been recorded.
    throw e;
  }
}