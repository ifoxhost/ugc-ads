import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { checkMotionRender } from "./motion-ad.ts";
import { buildFilmEdit, filmCreditCost, PRISM_CLIP_SECONDS, PRISM_MODEL_ID, submitFilmAssembly, validateFilmPlan } from "./long-film.ts";
import { cancelPrismClip, checkPrismClip, submitPrismClip } from "./sogni-prism.ts";

interface FilmSceneState {
  text?: string;
  prompt?: string;
  duration: number;
  status: "pending" | "rendering" | "done" | "failed";
  workflowId?: string | null;
  videoUrl?: string | null;
  error?: string | null;
  attempt?: number;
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

export async function downloadVideo(url: string, label: string, attempts = 3, delayMs = 2000): Promise<Uint8Array> {
  let lastError = "unknown error";
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url);
      if (!response.ok) lastError = `HTTP ${response.status}`;
      else {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length >= 1024) return bytes;
        lastError = "the file was empty or incomplete";
      }
    } catch {
      lastError = "the file could not be reached";
    }
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, delayMs * (attempt + 1)));
  }
  throw new Error(`${label} could not be downloaded (${lastError}).`);
}

async function saveFinalFilm(sb: SupabaseClient, userId: string, ad: { id: string }, copy: Record<string, unknown>, videoUrl: string, duration: number) {
  const bytes = await downloadVideo(videoUrl, "The assembled film");
  const path = `${userId}/film-${ad.id}-final.mp4`;
  const { error: uploadError } = await sb.storage.from("ugc-generated").upload(path, bytes, { contentType: "video/mp4", upsert: true });
  if (uploadError) throw new Error("The assembled film could not be saved. Resume to retry.");
  const publicUrl = sb.storage.from("ugc-generated").getPublicUrl(path).data.publicUrl;
  const film = { ...((copy.film || {}) as Record<string, unknown>), state: "done", completedVideoUrl: publicUrl };
  await saveAd(sb, ad.id, { ...copy, film, pipelineStage: "done", error: null }, {
    status: "completed",
    generated_video_url: publicUrl,
    video_duration: Math.round(duration),
    video_progress: 100,
    completed_at: new Date().toISOString(),
  });
  await sb.from("notifications").insert({ user_id: userId, type: "ad_completed", title: "Your long film is ready", body: String(copy.productName || "MiniMax H3 Prism film"), url: `/library?ad=${ad.id}` });
  return publicUrl;
}

export async function initializeFilm(sb: SupabaseClient, userId: string, adId: string, draft: { filmScenes: { prompt: string; duration: number }[] }) {
  const rows = draft.filmScenes.map((scene, index) => ({
    ad_id: adId,
    user_id: userId,
    index,
    start_sec: index * PRISM_CLIP_SECONDS,
    end_sec: (index + 1) * PRISM_CLIP_SECONDS,
    image_status: "pending",
    prompt: { text: scene.prompt.trim(), duration: scene.duration, status: "pending", workflowId: null, videoUrl: null, error: null },
  }));
  const { error } = await sb.from("video_scenes").insert(rows);
  if (error) throw new Error("Could not save the film scene plan.");
}

export async function advanceFilm(sb: SupabaseClient, userId: string, adId: string) {
  const { ad, scenes } = await loadFilm(sb, userId, adId);
  const copy = (ad.ad_copy || {}) as Record<string, any>;
  const film = (copy.film || {}) as Record<string, any>;
  const shotstackKey = Deno.env.get("SHOTSTACK_API_KEY");
  const total = scenes.length;

  if (film.renderId) {
    if (!shotstackKey) throw new Error("Final film assembly is not configured. Completed Prism clips are preserved.");
    let result;
    try {
      result = await checkMotionRender(shotstackKey, String(film.renderId), Number(film.durationSec || 60));
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "The film assembler could not be reached.";
      throw new Error(`The film assembler could not be reached: ${message} Completed Prism clips are preserved; resume to retry.`);
    }
    if (result.state === "running") return { adId, status: "processing", stage: "Assembling the final film", scenes: publicScenes(scenes) };
    if (result.state === "failed") {
      const error = "Final film assembly failed. Completed Prism clips are preserved; resume to retry assembly.";
      await saveAd(sb, adId, { ...copy, film: { ...film, state: "failed", renderId: null, error }, pipelineStage: "failed", error }, { status: "failed" });
      return { adId, status: "failed", error, scenes: publicScenes(scenes) };
    }
    let finalUrl: string;
    try {
      finalUrl = await saveFinalFilm(sb, userId, ad, copy, result.videoUrl, result.duration || Number(film.durationSec || 60));
    } catch (downloadError) {
      const message = downloadError instanceof Error ? downloadError.message : "The assembled film could not be downloaded.";
      await saveAd(sb, adId, { ...copy, film: { ...film, state: "failed", renderId: null, error: message }, pipelineStage: "failed", error: message }, { status: "failed" });
      return { adId, status: "failed", error: `${message} Resume to re-assemble the film.`, scenes: publicScenes(scenes) };
    }
    return { adId, status: "completed", videoUrl: finalUrl, scenes: publicScenes(scenes) };
  }

  const active = scenes.find(scene => sceneState(scene).status === "rendering" && sceneState(scene).workflowId);
  if (active) {
    const state = sceneState(active);
    const result = await checkPrismClip(String(state.workflowId));
    if (result.state === "running") {
      const stage = `Rendering Prism scene ${active.index + 1} of ${total} · ${result.status}`;
      await saveAd(sb, adId, { ...copy, pipelineStage: stage }, { video_progress: Math.round(scenes.filter(scene => sceneState(scene).status === "done").length / total * 90) });
      return { adId, status: "processing", stage, scenes: publicScenes(scenes) };
    }
    if (result.state === "failed") {
      const failedState = { ...state, status: "failed", error: result.error, attempt: Math.max(0, Math.floor(Number(state.attempt || 0))) + 1 };
      await sb.from("video_scenes").update({ prompt: failedState, error_message: result.error }).eq("id", active.id);
      await saveAd(sb, adId, { ...copy, film: { ...film, state: "failed", error: result.error }, pipelineStage: "failed", error: result.error }, { status: "failed" });
      const refreshed = scenes.map(scene => scene.id === active.id ? { ...scene, prompt: failedState } : scene);
      return { adId, status: "failed", error: result.error, scenes: publicScenes(refreshed) };
    }
    let bytes: Uint8Array;
    try {
      bytes = await downloadVideo(result.videoUrl, `Prism scene ${active.index + 1}`);
    } catch (downloadError) {
      const message = downloadError instanceof Error ? downloadError.message : `Prism scene ${active.index + 1} could not be downloaded.`;
      const expiredState = { ...state, status: "failed", error: message, attempt: Math.max(0, Math.floor(Number(state.attempt || 0))) + 1 };
      await sb.from("video_scenes").update({ prompt: expiredState, error_message: message }).eq("id", active.id);
      await saveAd(sb, adId, { ...copy, film: { ...film, state: "failed", error: message }, pipelineStage: "failed", error: message }, { status: "failed" });
      const refreshed = scenes.map(scene => scene.id === active.id ? { ...scene, prompt: expiredState } : scene);
      return { adId, status: "failed", error: `${message} Resume to re-render this scene.`, scenes: publicScenes(refreshed) };
    }
    const path = `${userId}/film-${adId}-scene-${active.index + 1}.mp4`;
    const { error: uploadError } = await sb.storage.from("ugc-generated").upload(path, bytes, { contentType: "video/mp4", upsert: true });
    if (uploadError) throw new Error(`Prism scene ${active.index + 1} could not be saved. Resume to retry.`);
    const storedUrl = sb.storage.from("ugc-generated").getPublicUrl(path).data.publicUrl;
    const doneState = { ...state, status: "done", videoUrl: storedUrl, error: null };
    const { error: sceneSaveError } = await sb.from("video_scenes").update({ prompt: doneState, error_message: null }).eq("id", active.id);
    if (sceneSaveError) throw new Error("A completed Prism scene could not be recorded. Resume before starting another clip.");
    const refreshed = scenes.map(scene => scene.id === active.id ? { ...scene, prompt: doneState } : scene);
    const stage = `Prism scene ${active.index + 1} of ${total} is ready`;
    await saveAd(sb, adId, { ...copy, pipelineStage: stage }, { video_progress: Math.round(refreshed.filter(scene => sceneState(scene).status === "done").length / total * 90) });
    return advanceFilm(sb, userId, adId);
  }

  const next = scenes.find(scene => sceneState(scene).status === "pending");
  if (next) {
    const state = sceneState(next);
    const { data: admin } = await sb.rpc("has_role", { _user_id: userId, _role: "admin" });
    if (!admin) {
      const { data: subscription } = await sb.from("subscriptions").select("credits,credits_used,renew_date,status").eq("user_id", userId).eq("status", "active").maybeSingle();
      if (!subscription || new Date(subscription.renew_date) <= new Date() || subscription.credits <= subscription.credits_used) {
        const error = "No plan credits remain. Completed film scenes are preserved; add credits, then resume.";
        await saveAd(sb, adId, { ...copy, film: { ...film, state: "failed", error }, pipelineStage: "failed", error }, { status: "failed" });
        return { adId, status: "failed", error, scenes: publicScenes(scenes) };
      }
    }
    const draft = copy.draft as { aspectRatio?: string; productImages?: string[]; characterSnapshot?: { imagePaths?: string[] } };
    const referenceImages = [...(draft.productImages || [])];
    if (draft.characterSnapshot?.imagePaths?.length) {
      const { data: signed, error: signedError } = await sb.storage.from("character-references").createSignedUrls(draft.characterSnapshot.imagePaths, 3600);
      if (signedError || !signed || signed.some(image => image.error || !image.signedUrl)) throw new Error("Character references could not be renewed. Resume after checking the saved character photos.");
      referenceImages.push(...signed.flatMap(image => image.signedUrl ? [image.signedUrl] : []));
    }
    const job = await submitPrismClip({
      adId,
      sceneIndex: next.index,
      prompt: String(state.text || state.prompt || ""),
      duration: Number(state.duration || PRISM_CLIP_SECONDS),
      imageUrls: referenceImages,
      aspectRatio: String(draft.aspectRatio || ad.aspect_ratio || "16:9"),
      attempt: Math.max(0, Math.floor(Number(state.attempt || 0))),
    });
    const renderingState = { ...state, status: "rendering", workflowId: job.workflowId, error: null, attempt: Math.max(0, Math.floor(Number(state.attempt || 0))) };
    const { error: renderingSaveError } = await sb.from("video_scenes").update({ prompt: renderingState, error_message: null }).eq("id", next.id);
    if (renderingSaveError) throw new Error("The Prism job was accepted but could not be recorded. Resume uses the same idempotent job before charging again.");
    if (!admin) {
      const { data: charged, error: creditError } = await sb.rpc("consume_credit", { _user_id: userId, _amount: 1 });
      if (creditError || charged !== true) {
        await cancelPrismClip(job.workflowId);
        const error = "No plan credits remain. The new Prism clip was cancelled and completed scenes are preserved.";
        const failedState = { ...renderingState, status: "failed", error, attempt: Math.max(0, Math.floor(Number(renderingState.attempt || 0))) + 1 };
        await sb.from("video_scenes").update({ prompt: failedState, error_message: error }).eq("id", next.id);
        await saveAd(sb, adId, { ...copy, film: { ...film, state: "failed", error }, pipelineStage: "failed", error }, { status: "failed" });
        return { adId, status: "failed", error, scenes: publicScenes(scenes.map(scene => scene.id === next.id ? { ...scene, prompt: failedState } : scene)) };
      }
    }
    const stage = `Prism accepted scene ${next.index + 1} of ${total} · ${admin ? "Admin credit bypass" : "1 plan credit used"}`;
    await saveAd(sb, adId, { ...copy, film: { ...film, state: "rendering" }, pipelineStage: stage }, { status: "processing" });
    const refreshed = scenes.map(scene => scene.id === next.id ? { ...scene, prompt: renderingState } : scene);
    return { adId, status: "processing", stage, scenes: publicScenes(refreshed) };
  }

  const clips = scenes.map(scene => {
    const state = sceneState(scene);
    if (state.status !== "done" || !state.videoUrl) throw new Error("Every scene must finish before final assembly.");
    return { videoUrl: state.videoUrl, duration: Number(state.duration || PRISM_CLIP_SECONDS), prompt: String(state.text || state.prompt || "") };
  });
  if (!shotstackKey) throw new Error("Final film assembly is not configured. Completed Prism clips are preserved.");
  const edit = buildFilmEdit(clips, String(ad.aspect_ratio || "16:9"));
  const job = await submitFilmAssembly(shotstackKey, edit);
  const nextFilm = { ...film, state: "assembling", renderId: job.renderId, error: null };
  await saveAd(sb, adId, { ...copy, film: nextFilm, pipelineStage: "Assembling all Prism scenes with native audio", error: null }, { status: "processing", video_progress: 95 });
  return { adId, status: "processing", stage: "Assembling the final film", scenes: publicScenes(scenes) };
}

export async function resumeFilm(sb: SupabaseClient, userId: string, adId: string) {
  const { ad, scenes } = await loadFilm(sb, userId, adId);
  const copy = (ad.ad_copy || {}) as Record<string, any>;
  if (!copy.film) throw new Error("This is not a Prism long-film project.");
  const failed = scenes.find(scene => sceneState(scene).status === "failed");
  if (failed) {
    const state = sceneState(failed);
    await sb.from("video_scenes").update({ prompt: { ...state, status: "pending", workflowId: null, error: null }, error_message: null }).eq("id", failed.id);
  }
  await saveAd(sb, adId, { ...copy, film: { ...copy.film, state: "queued", renderId: null, error: null }, pipelineStage: "Resuming long film", error: null }, { status: "processing" });
  return advanceFilm(sb, userId, adId);
}

export function filmStartValidation(draft: { filmScenes: { prompt: string; duration: number }[]; filmDuration: number }) {
  const invalid = validateFilmPlan(draft.filmScenes, draft.filmDuration);
  if (invalid) return invalid;
  const expected = filmCreditCost(draft.filmDuration);
  return expected === draft.filmScenes.length ? null : "The film credit estimate does not match its scene plan.";
}

export const FILM_MODEL_LABEL = `MiniMax H3 Prism (${PRISM_MODEL_ID})`;
