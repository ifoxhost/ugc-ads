import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { advanceFilm } from "./film-runner.ts";
import { handleStoryboard } from "./storyboard.ts";
import { withFilmWorkerLease } from "./film-worker-lease.ts";
import { saveFilmContinuation } from "./film-continuation.ts";
import { advanceBackgroundQueue } from "./background-film-queue.ts";
import { PRISM_MODEL_ID, RUNPOD_FILM_MODEL, isFilmModel } from "./long-film.ts";

export async function processBackgroundFilm(sb: SupabaseClient, userId: string, adId: string) {
  return withFilmWorkerLease(sb, userId, adId, async () => {
    const read = async () => {
      const { data: ad, error } = await sb.from("generated_ads").select("ad_copy,status").eq("id", adId).eq("user_id", userId).is("deleted_at", null).single();
      if (error || !ad) throw new Error("Could not load saved film progress.");
      return ad;
    };
    try {
    let ad = await read();
    if (ad.status !== "processing" || !isFilmModel(ad.ad_copy?.film?.model)) return;
    let film = ad.ad_copy.film;
    const { data: active } = await sb.from("video_scenes").select("id").eq("ad_id", adId).eq("user_id", userId).eq("prompt->>status", "rendering").limit(1);
    if (active?.length || film.selectedScene != null || !film.storyboard && ["queued", "rendering"].includes(film.state)) {
      const result = await advanceFilm(sb, userId, adId, true);
      if (result.status === "failed") {
        const failed = await read();
        if (failed.ad_copy.film.videoBatch) await sb.from("generated_ads").update({ ad_copy: { ...failed.ad_copy, film: { ...failed.ad_copy.film, videoBatch: { ...failed.ad_copy.film.videoBatch, state: "failed" } } } }).eq("id", adId).eq("user_id", userId);
        return;
      }
    }
    ad = await read(); film = ad.ad_copy.film;
    if (ad.status !== "processing" || !film.storyboard) return;
    const { data: rows, error } = await sb.from("video_scenes").select("id,index,prompt").eq("ad_id", adId).eq("user_id", userId).order("index");
    if (error || !rows?.length) throw new Error("Could not load saved scene progress.");
    if (rows.some(s => s.prompt.status === "rendering")) return;
    const saveFrame = async (index: number) => {
      const scene = rows.find(s => s.index === index);
      if (!scene) throw new Error("The continuation scene is missing.");
      await saveFilmContinuation(sb, userId, adId, scene);
    };
    if (["running", "stopping"].includes(film.videoBatch?.state)) {
      await advanceBackgroundQueue({ batch: film.videoBatch, scenes: rows.map(s => ({ ...s.prompt, index: s.index })), saveFrame,
        render: async index => { await handleStoryboard(sb, userId, { action: "storyboard-render", adId, index }, true); },
        finish: async state => {
          const { error } = await sb.from("generated_ads").update({ ad_copy: { ...ad.ad_copy, film: { ...film, videoBatch: { ...film.videoBatch, state } }, pipelineStage: state === "done" ? "All scene videos ready · Join clips in browser" : "Scene batch stopped" } }).eq("id", adId).eq("user_id", userId);
          if (error) throw new Error("Could not record the scene batch result.");
          if (state === "done") await advanceFilm(sb, userId, adId, true);
        },
      });
    } else if (film.backgroundEnabled) {
      const unfinishedFrame = rows.find(s => s.prompt.status === "done" && s.prompt.videoUrl && !s.prompt.endFrameUrl);
      if (unfinishedFrame) await saveFrame(unfinishedFrame.index);
      else {
        const { error } = await sb.from("generated_ads").update({ ad_copy: { ...ad.ad_copy, film: { ...film, backgroundEnabled: false } } }).eq("id", adId).eq("user_id", userId);
        if (error) throw new Error("Could not record background completion.");
      }
    }
    } catch (error) {
      const current = await read();
      const copy = current.ad_copy;
      const message = error instanceof Error ? error.message : "Background rendering paused. Saved clips remain available.";
      const { error: saved } = await sb.from("generated_ads").update({ status: "failed", ad_copy: { ...copy, error: message, pipelineStage: "failed", film: { ...copy.film, state: "failed", error: message, ...(copy.film.videoBatch ? { videoBatch: { ...copy.film.videoBatch, state: "failed" } } : {}) } } }).eq("id", adId).eq("user_id", userId);
      if (saved) throw new Error("Could not record a paused background render. Its accepted job remains saved.");
      throw error;
    }
  });
}

export async function processBackgroundFilms(sb: SupabaseClient) {
  const { data: ads, error } = await sb.from("generated_ads").select("id,user_id,ad_copy").eq("status", "processing").is("deleted_at", null).in("ad_copy->film->>model", [PRISM_MODEL_ID, RUNPOD_FILM_MODEL]).or("ad_copy->film->>backgroundEnabled.eq.true,ad_copy->film->>state.in.(queued,rendering),ad_copy->film->videoBatch->>state.in.(running,stopping)").order("video_last_checked_at", { nullsFirst: true }).limit(1);
  if (error) throw new Error("Could not check background films.");
  let processed = 0;
  for (const ad of ads || []) {
    const film = ad.ad_copy?.film;
    if (!film || !film.backgroundEnabled && !["queued", "rendering"].includes(film.state) && !["running", "stopping"].includes(film.videoBatch?.state)) continue;
    try { await processBackgroundFilm(sb, ad.user_id, ad.id); processed++; }
    catch (error) {
      if ((error as { statusCode?: number }).statusCode === 409) continue;
      // Failure was recorded while the lease was held; never overwrite a subsequent owner resume.
      console.error("Background film paused", { adId: ad.id });
    }
    await sb.from("generated_ads").update({ video_last_checked_at: new Date().toISOString() }).eq("id", ad.id).eq("user_id", ad.user_id);
  }
  return processed;
}