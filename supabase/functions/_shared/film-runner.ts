import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { filmCreditCost, PRISM_CLIP_SECONDS, PRISM_MODEL_ID, validateFilmPlan } from "./long-film.ts";
import { cancelPrismClip, checkPrismClip, resumePrismCapacityPause, renewSogniResultUrl, submitPrismClip, submitStoryboardClip } from "./sogni-prism.ts";
import { storyboardStartFrame } from "./storyboard-rules.ts";
import { SOGNI_OUTPUT_WITHHELD } from "./sogni-result-rules.ts";
import { referenceVideoDurationValid, type H3SceneSettings } from "./h3-scene-rules.ts";
import { withFilmWorkerLease } from "./film-worker-lease.ts";

interface FilmSceneState extends H3SceneSettings {
  text?: string;
  prompt?: string;
  duration: number;
  status: "pending" | "rendering" | "done" | "failed";
  workflowId?: string | null;
  videoUrl?: string | null;
  error?: string | null;
  attempt?: number;
  failureCode?: string | null;
  providerPaused?: boolean;
  downloadExhausted?: boolean;
  startImageUrl?: string | null;
  endFrameUrl?: string | null;
  sourceVideoUrl?: string | null;
  referenceMode?: "previous" | "custom";
  imageAdId?: string | null;
  versions?: string[];
  pendingImageAdId?: string | null;
}

function sceneState(scene: { prompt: unknown }): FilmSceneState {
  return (scene.prompt || {}) as FilmSceneState;
}

function publicScenes(rows: { id: string; index: number; prompt: unknown }[]) {
  return rows.map(row => {
    const state = sceneState(row);
    return {
      id: row.id,
      index: row.index,
      prompt: state.text || state.prompt || "",
      duration: Number(state.duration || PRISM_CLIP_SECONDS),
      status: state.status,
      videoUrl: state.videoUrl || null,
      error: state.error || null,
      startImageUrl: state.startImageUrl || null, endFrameUrl: state.endFrameUrl || null,
      referenceMode: state.referenceMode, sourceVideoUrl: state.sourceVideoUrl || null, imageAdId: state.imageAdId || null, pendingImageAdId: state.pendingImageAdId || null,
      videoMode:state.videoMode, videoEngine:state.videoEngine, wan3Resolution:state.wan3Resolution, loras:state.loras || [], referenceVideoPath:state.referenceVideoPath || null, referenceVideoUrl:state.referenceVideoUrl || null, referenceVideoDuration:state.referenceVideoDuration || null,
    };
  });
}

async function loadFilm(sb: SupabaseClient, userId: string, adId: string) {
  const [{ data: ad, error: adError }, { data: scenes, error: sceneError }] = await Promise.all([
    sb.from("generated_ads").select("id,user_id,status,ad_copy,aspect_ratio,generated_video_url").eq("id", adId).eq("user_id", userId).maybeSingle(),
    sb.from("video_scenes").select("id,index,prompt").eq("ad_id", adId).eq("user_id", userId).order("index", { ascending: true }),
  ]);
  if (adError || sceneError || !ad) throw new Error("The film project could not be loaded.");
  return { ad, scenes: scenes || [] };
}

async function saveAd(sb: SupabaseClient, adId: string, adCopy: Record<string, unknown>, values: Record<string, unknown>) {
  const { error } = await sb.from("generated_ads").update({ ...values, ad_copy: adCopy }).eq("id", adId);
  if (error) throw new Error("Could not save film progress. Your completed clips remain stored.");
}

export async function downloadVideo(url: string, label: string, attempts = 3, delayMs = 2000, renew?: (url: string) => Promise<string>): Promise<Uint8Array> {
  let lastError = "unknown error";
  let currentUrl = url;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(currentUrl);
      if (!response.ok) lastError = `HTTP ${response.status}`;
      else {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length >= 1024) return bytes;
        lastError = "the file was empty or incomplete";
      }
    } catch {
      lastError = "the file could not be reached";
    }
    if (renew && attempt + 1 < attempts) {
      try { currentUrl = await renew(currentUrl); } catch (error) {
        throw new Error(`${label} download address could not be renewed: ${error instanceof Error ? error.message : "Sogni is unavailable"}. Resume to retry the existing render.`);
      }
    }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, delayMs * (attempt + 1)));
  }
  throw new Error(`${label} could not be downloaded (${lastError}).`);
}

export async function initializeFilm(sb: SupabaseClient, userId: string, adId: string, draft: { filmScenes: (H3SceneSettings & { prompt: string; duration: number; referenceMode?: "previous" | "custom" })[] }) {
  const rows = draft.filmScenes.map((scene, index) => ({
    ad_id: adId,
    user_id: userId,
    index,
    start_sec: index * PRISM_CLIP_SECONDS,
    end_sec: (index + 1) * PRISM_CLIP_SECONDS,
    image_status: "pending",
    prompt: { text: scene.prompt.trim(), duration: scene.duration, videoMode:scene.videoMode || "first-frame", videoEngine:scene.videoEngine || "h3", wan3Resolution:scene.wan3Resolution || 720, loras:scene.loras || [], status: "pending", workflowId: null, videoUrl: null, error: null, referenceMode: scene.referenceMode || (index > 0 ? "previous" : "custom") },
  }));
  const { error } = await sb.from("video_scenes").insert(rows);
  if (error) throw new Error("Could not save the film scene plan.");
}

export async function advanceFilm(sb: SupabaseClient, userId: string, adId: string, leaseHeld = false): Promise<any> {
  if (!leaseHeld) return withFilmWorkerLease(sb, userId, adId, () => advanceFilm(sb, userId, adId, true));
  const { ad, scenes } = await loadFilm(sb, userId, adId);
  const copy = (ad.ad_copy || {}) as Record<string, any>;
  const film = (copy.film || {}) as Record<string, any>;
  const total = scenes.length;
  if (ad.status === "completed") return { adId, status: "completed", videoUrl: ad.generated_video_url, scenes: publicScenes(scenes) };

  const active = scenes.find(scene => sceneState(scene).status === "rendering" && sceneState(scene).workflowId);
  if (ad.status === "failed" && !active) {
    const failed = scenes.find(scene => sceneState(scene).status === "failed");
    const state = failed ? sceneState(failed) : null;
    if (failed && state?.workflowId && state.error?.includes("Sogni paused this scene")) {
      const result = await checkPrismClip(state.workflowId);
      if (result.state === "failed") {
        const corrected = { ...state, error: result.error, failureCode: result.code || null, providerPaused: Boolean(result.paused) };
        await sb.from("video_scenes").update({ prompt: corrected, error_message: result.error }).eq("id", failed.id);
        await saveAd(sb, adId, { ...copy, error: result.error, film: { ...film, error: result.error } }, { status: "failed" });
        return { adId, status: "failed", error: result.error, scenes: publicScenes(scenes.map(scene => scene.id === failed.id ? { ...scene, prompt: corrected } : scene)) };
      }
    }
    return { adId, status: "failed", error: state?.error || film.error || copy.error, scenes: publicScenes(scenes) };
  }
  if (active) {
    const state = sceneState(active);
    const result = await checkPrismClip(String(state.workflowId));
    if (result.state === "running") {
      const stage = `Rendering Prism scene ${active.index + 1} of ${total} · ${result.status}`;
      await saveAd(sb, adId, { ...copy, pipelineStage: stage }, { video_progress: Math.round(scenes.filter(scene => sceneState(scene).status === "done").length / total * 90) });
      return { adId, status: "processing", stage, scenes: publicScenes(scenes) };
    }
    if (result.state === "failed") {
      const failedState = { ...state, status: "failed", error: result.error, failureCode: result.code || null, providerPaused: Boolean(result.paused), attempt: Math.max(0, Math.floor(Number(state.attempt || 0))) + (result.paused ? 0 : 1) };
      await sb.from("video_scenes").update({ prompt: failedState, error_message: result.error }).eq("id", active.id);
      await saveAd(sb, adId, { ...copy, film: { ...film, ...(film.storyboard ? { selectedScene: null } : {}), state: "failed", error: result.error }, pipelineStage: "failed", error: result.error }, { status: "failed" });
      const refreshed = scenes.map(scene => scene.id === active.id ? { ...scene, prompt: failedState } : scene);
      return { adId, status: "failed", error: result.error, scenes: publicScenes(refreshed) };
    }
    let bytes: Uint8Array;
    try {
      bytes = await downloadVideo(result.videoUrl, `Prism scene ${active.index + 1}`, 3, 2000, renewSogniResultUrl);
    } catch (downloadError) {
      const message = downloadError instanceof Error ? downloadError.message : `Prism scene ${active.index + 1} could not be downloaded.`;
      const renewalUnavailable = message.includes("download address could not be renewed");
      const expiredState = { ...state, status: renewalUnavailable ? "rendering" : "failed", downloadExhausted: !renewalUnavailable, error: message, attempt: Math.max(0, Math.floor(Number(state.attempt || 0))) + (renewalUnavailable ? 0 : 1) };
      await sb.from("video_scenes").update({ prompt: expiredState, error_message: message }).eq("id", active.id);
      await saveAd(sb, adId, { ...copy, film: { ...film, ...(film.storyboard ? { selectedScene: null } : {}), state: "failed", error: message }, pipelineStage: "failed", error: message }, { status: "failed" });
      const refreshed = scenes.map(scene => scene.id === active.id ? { ...scene, prompt: expiredState } : scene);
      return { adId, status: "failed", error: renewalUnavailable ? message : `${message} Sogni's renewed address is still unavailable. Resume to re-render only this scene; a new render may use credits.`, scenes: publicScenes(refreshed) };
    }
    const path = `${userId}/film-${adId}-scene-${active.index + 1}${film.storyboard ? `-attempt-${Number(state.attempt || 0)}` : ""}.mp4`;
    const { error: uploadError } = await sb.storage.from("ugc-generated").upload(path, bytes, { contentType: "video/mp4", upsert: true });
    if (uploadError) throw new Error(`Prism scene ${active.index + 1} could not be saved. Resume to retry.`);
    const storedUrl = sb.storage.from("ugc-generated").getPublicUrl(path).data.publicUrl;
    const doneState = { ...state, status: "done", videoUrl: storedUrl, error: null };
    const { error: sceneSaveError } = await sb.from("video_scenes").update({ prompt: doneState, error_message: null }).eq("id", active.id);
    if (sceneSaveError) throw new Error("A completed Prism scene could not be recorded. Resume before starting another clip.");
    const refreshed = scenes.map(scene => scene.id === active.id ? { ...scene, prompt: doneState } : scene);
    const stage = `Prism scene ${active.index + 1} of ${total} is ready`;
    await saveAd(sb, adId, { ...copy, pipelineStage: stage }, { video_progress: Math.round(refreshed.filter(scene => sceneState(scene).status === "done").length / total * 90) });
    return advanceFilm(sb, userId, adId, true);
  }

  const next = scenes.find(scene => sceneState(scene).status === "pending" && (!film.storyboard || scene.index === film.selectedScene));
  if (next) {
    const state = sceneState(next);
    const { data: admin } = await sb.rpc("has_role", { _user_id: userId, _role: "admin" });
    if (!admin) {
      const { data: subscription } = await sb.from("subscriptions").select("credits,credits_used,renew_date,status").eq("user_id", userId).eq("status", "active").maybeSingle();
      if (!subscription || new Date(subscription.renew_date) <= new Date() || subscription.credits <= subscription.credits_used) {
        const error = "No plan credits remain. Completed film scenes are preserved; add credits, then resume.";
        await saveAd(sb, adId, { ...copy, film: { ...film, ...(film.storyboard ? { selectedScene: null } : {}), state: "failed", error }, pipelineStage: "failed", error }, { status: "failed" });
        return { adId, status: "failed", error, scenes: publicScenes(scenes) };
      }
    }
    const draft = copy.draft as { aspectRatio?: string; productImages?: string[]; characterId?: string; characterSnapshot?: { imagePaths?: string[] } };
    const referenceImages = [...(draft.productImages || [])];
    let characterPaths = draft.characterSnapshot?.imagePaths || [];
    if (film.storyboard && draft.characterId) {
      const {data:character,error:characterError}=await sb.from("ugc_characters").select("image_paths").eq("id",draft.characterId).eq("user_id",userId).maybeSingle();
      if(characterError || !character) throw new Error("The storyboard character is unavailable. Choose a saved character before rendering.");
      characterPaths=character.image_paths;
    }
    if ((!film.storyboard || state.videoMode === "references") && characterPaths.length) {
      const { data: signed, error: signedError } = await sb.storage.from("character-references").createSignedUrls(characterPaths, 3600);
      if (signedError || !signed || signed.some(image => image.error || !image.signedUrl)) throw new Error("Character references could not be renewed. Resume after checking the saved character photos.");
      const urls = signed.flatMap(image => image.signedUrl ? [image.signedUrl] : []);
      if (film.storyboard) referenceImages.unshift(...urls); else referenceImages.push(...urls);
    }
    const previous = scenes.find(scene => scene.index === next.index - 1);
    const startImageUrl = film.storyboard ? storyboardStartFrame({ ...state, index: next.index }, previous ? { ...sceneState(previous), index: previous.index } : undefined) : null;
    if (film.storyboard && state.videoMode === "references" && state.referenceVideoUrl && (!state.referenceVideoPath?.startsWith(`${userId}/`) || !referenceVideoDurationValid(Number(state.referenceVideoDuration)))) throw new Error("Save a verified MP4 reference shorter than 15 seconds before rendering.");
    const job = film.storyboard && startImageUrl ? await submitStoryboardClip({ adId, sceneIndex: next.index, attempt: Number(state.attempt || 0), prompt: String(state.text || ""), startImageUrl, imageUrls:referenceImages, videoEngine:state.videoEngine, videoMode:state.videoMode, wan3Resolution:state.wan3Resolution, loras:state.loras, referenceVideoUrl:state.referenceVideoUrl, aspectRatio: String(draft.aspectRatio || "16:9"), duration: Number(state.duration || 15) }) : await submitPrismClip({
      adId,
      sceneIndex: next.index,
      prompt: String(state.text || state.prompt || ""),
      duration: Number(state.duration || PRISM_CLIP_SECONDS),
      imageUrls: referenceImages,
      aspectRatio: String(draft.aspectRatio || ad.aspect_ratio || "16:9"),
      attempt: Math.max(0, Math.floor(Number(state.attempt || 0))),
    });
    const renderingState = { ...state, ...(film.storyboard ? { startImageUrl, endFrameUrl: null, sourceVideoUrl: state.referenceMode !== "custom" && previous ? sceneState(previous).videoUrl : null } : {}), status: "rendering", workflowId: job.workflowId, error: null, attempt: Math.max(0, Math.floor(Number(state.attempt || 0))) };
    const { error: renderingSaveError } = await sb.from("video_scenes").update({ prompt: renderingState, error_message: null }).eq("id", next.id);
    if (renderingSaveError) throw new Error("The Prism job was accepted but could not be recorded. Resume uses the same idempotent job before charging again.");
    if (!admin) {
      const { data: charged, error: creditError } = await sb.rpc("consume_credit", { _user_id: userId, _amount: 1 });
      if (creditError || charged !== true) {
        await cancelPrismClip(job.workflowId);
        const error = "No plan credits remain. The new Prism clip was cancelled and completed scenes are preserved.";
        const failedState = { ...renderingState, status: "failed", error, attempt: Math.max(0, Math.floor(Number(renderingState.attempt || 0))) + 1 };
        await sb.from("video_scenes").update({ prompt: failedState, error_message: error }).eq("id", next.id);
        await saveAd(sb, adId, { ...copy, film: { ...film, ...(film.storyboard ? { selectedScene: null } : {}), state: "failed", error }, pipelineStage: "failed", error }, { status: "failed" });
        return { adId, status: "failed", error, scenes: publicScenes(scenes.map(scene => scene.id === next.id ? { ...scene, prompt: failedState } : scene)) };
      }
    }
    const stage = `Prism accepted scene ${next.index + 1} of ${total} · ${admin ? "Admin credit bypass" : "1 plan credit used"}`;
    await saveAd(sb, adId, { ...copy, film: { ...film, state: "rendering" }, pipelineStage: stage }, { status: "processing" });
    const refreshed = scenes.map(scene => scene.id === next.id ? { ...scene, prompt: renderingState } : scene);
    return { adId, status: "processing", stage, scenes: publicScenes(refreshed) };
  }

  if (film.storyboard && scenes.some(scene => sceneState(scene).status !== "done")) {
    const stage = "Storyboard · Review and render each scene";
    await saveAd(sb, adId, { ...copy, film: { ...film, selectedScene: null, state: "storyboard_review" }, pipelineStage: stage }, { status: "processing" });
    return { adId, status: "storyboard_review", stage, scenes: publicScenes(scenes) };
  }
  const clips = scenes.map(scene => {
    const state = sceneState(scene);
    if (state.status !== "done" || !state.videoUrl) throw new Error("Every scene must finish before final assembly.");
    return { videoUrl: state.videoUrl, duration: Number(state.duration || PRISM_CLIP_SECONDS), prompt: String(state.text || state.prompt || "") };
  });
  if (!clips.length) throw new Error("This film has no saved clips to join.");
  const stage = "Clips ready · Join in browser";
  await saveAd(sb, adId, { ...copy, film: { ...film, ...(film.storyboard ? { selectedScene: null } : {}), assemblyProvider: "browser-ffmpeg", state: "awaiting_assembly", renderId: null, error: null }, pipelineStage: stage, error: null }, { status: "processing", video_progress: 95 });
  return { adId, status: "awaiting_assembly", stage, scenes: publicScenes(scenes) };
}

export async function resumeFilm(sb: SupabaseClient, userId: string, adId: string, leaseHeld = false): Promise<any> {
  const { ad, scenes } = await loadFilm(sb, userId, adId);
  const copy = (ad.ad_copy || {}) as Record<string, any>;
  if (!copy.film) throw new Error("This is not a Prism long-film project.");
  if (ad.status === "completed") return { adId, status: "completed", videoUrl: ad.generated_video_url, scenes: publicScenes(scenes) };
  const failed = scenes.find(scene => sceneState(scene).status === "failed");
  if (failed && sceneState(failed).failureCode === SOGNI_OUTPUT_WITHHELD) return { adId, status: "failed", error: sceneState(failed).error, scenes: publicScenes(scenes) };
  if (!leaseHeld) return withFilmWorkerLease(sb, userId, adId, () => resumeFilm(sb, userId, adId, true));
  if (failed) {
    const state = sceneState(failed);
    if (state.failureCode === SOGNI_OUTPUT_WITHHELD) return { adId, status: "failed", error: state.error, scenes: publicScenes(scenes) };
    let recoverExisting = false;
    // Pauses are accepted jobs, not failed renders. Also recover historical generic pauses.
    if (state.workflowId && (state.providerPaused || state.error?.includes("Sogni paused this scene"))) {
      let existing = await checkPrismClip(state.workflowId);
      if (existing.state === "failed" && existing.paused && existing.code === "SOGNI_PERMISSION_REQUIRED" && /daily fair-use capacity/i.test(existing.error)) {
        await resumePrismCapacityPause(state.workflowId);
        existing = await checkPrismClip(state.workflowId);
      }
      if (existing.state === "failed") {
        const blocked = { ...state, providerPaused: Boolean(existing.paused), failureCode: existing.code || null, error: existing.error };
        await sb.from("video_scenes").update({ prompt: blocked, error_message: existing.error }).eq("id", failed.id);
        await saveAd(sb, adId, { ...copy, error: existing.error, film: { ...copy.film, error: existing.error } }, { status: "failed" });
        return { adId, status: "failed", error: existing.error, scenes: publicScenes(scenes.map(scene => scene.id === failed.id ? { ...scene, prompt: blocked } : scene)) };
      }
      recoverExisting = true;
    }
    // Historical 404 failures may actually be withheld outputs. Inspect before submitting a paid retry.
    if (state.workflowId && state.error?.includes("could not be downloaded")) {
      const existing = await checkPrismClip(state.workflowId);
      if (existing.state === "failed" && existing.code === SOGNI_OUTPUT_WITHHELD) {
        const blocked = { ...state, failureCode: existing.code, error: existing.error };
        await sb.from("video_scenes").update({ prompt: blocked, error_message: existing.error }).eq("id", failed.id);
        await saveAd(sb, adId, { ...copy, error: existing.error, film: { ...copy.film, error: existing.error } }, { status: "failed" });
        return { adId, status: "failed", error: existing.error, scenes: publicScenes(scenes.map(scene => scene.id === failed.id ? { ...scene, prompt: blocked } : scene)) };
      }
      recoverExisting = !state.downloadExhausted && (existing.state === "done" || existing.state === "running");
    }
    await sb.from("video_scenes").update({ prompt: { ...state, status: recoverExisting ? "rendering" : "pending", workflowId: recoverExisting ? state.workflowId : null, providerPaused: false, failureCode: null, downloadExhausted: false, error: null }, error_message: null }).eq("id", failed.id);
  }
  await saveAd(sb, adId, { ...copy, film: { ...copy.film, ...(copy.film.storyboard && failed ? { selectedScene: failed.index } : {}), ...(copy.film.videoBatch ? { videoBatch: { ...copy.film.videoBatch, state: "running" } } : {}), backgroundEnabled: true, state: "queued", renderId: null, error: null }, pipelineStage: "Resuming long film", error: null }, { status: "processing" });
  return advanceFilm(sb, userId, adId, true);
}

export function filmStartValidation(draft: { filmScenes: { prompt: string; duration: number }[]; filmDuration: number }) {
  const invalid = validateFilmPlan(draft.filmScenes, draft.filmDuration);
  if (invalid) return invalid;
  const expected = filmCreditCost(draft.filmDuration);
  return expected === draft.filmScenes.length ? null : "The film credit estimate does not match its scene plan.";
}

export const FILM_MODEL_LABEL = `MiniMax H3 Prism (${PRISM_MODEL_ID})`;
