import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { orderedAssemblyClips, browserFilmPath } from "./browser-film-rules.ts";

async function readyFilm(sb: SupabaseClient, userId: string, adId: string) {
  const [{ data: ad, error }, { data: scenes, error: sceneError }] = await Promise.all([
    sb.from("generated_ads").select("id,ad_copy,deleted_at").eq("id", adId).eq("user_id", userId).maybeSingle(),
    sb.from("video_scenes").select("index,prompt").eq("ad_id", adId).eq("user_id", userId).order("index"),
  ]);
  if (error || sceneError || !ad || ad.deleted_at) throw new Error("Film not found.");
  const copy = ad.ad_copy as Record<string, any>;
  if (!copy?.film) throw new Error("This is not a film project.");
  const clips = orderedAssemblyClips(scenes || [], Number(copy.film.sceneCount));
  const base = sb.storage.from("ugc-generated").getPublicUrl(`${userId}/`).data.publicUrl;
  if (clips.some(clip => clip.videoUrl !== `${base}film-${adId}-scene-${clip.index + 1}${copy.film.storyboard ? `-attempt-${clip.attempt}` : ""}.mp4`)) throw new Error("The film references must be saved clips belonging to this project.");
  return { copy, clips };
}

export async function prepareBrowserFilm(sb: SupabaseClient, userId: string, adId: string) {
  const { copy, clips } = await readyFilm(sb, userId, adId);
  return { adId, title: String(copy.productName || "Film"), clips };
}

export async function beginBrowserFilmUpload(sb: SupabaseClient, userId: string, adId: string) {
  const { copy } = await readyFilm(sb, userId, adId);
  const path = browserFilmPath(userId, adId, crypto.randomUUID());
  const { data, error } = await sb.storage.from("ugc-generated").createSignedUploadUrl(path);
  if (error || !data) throw new Error("Could not prepare the film upload. Your local MP4 can still be downloaded.");
  const { error: saveError } = await sb.from("generated_ads").update({ ad_copy: { ...copy, film: { ...copy.film, browserUploadPath: path } } }).eq("id", adId).eq("user_id", userId);
  if (saveError) throw new Error("Could not record the film upload.");
  return { path, token: data.token };
}

export async function completeBrowserFilm(sb: SupabaseClient, userId: string, adId: string, path: string) {
  const { copy, clips } = await readyFilm(sb, userId, adId);
  if (path !== copy.film.browserUploadPath || !path.startsWith(`${userId}/film-${adId}-browser-`)) throw new Error("This upload does not belong to this film.");
  const file = path.split("/")[1];
  const { data, error } = await sb.storage.from("ugc-generated").list(userId, { search: file });
  const object = data?.find(item => item.name === file);
  if (error || !object || object.metadata?.mimetype !== "video/mp4" || Number(object.metadata?.size || 0) < 1024) throw new Error("Upload the completed MP4 before saving the film.");
  const videoUrl = sb.storage.from("ugc-generated").getPublicUrl(path).data.publicUrl;
  const { error: saveError } = await sb.from("generated_ads").update({
    status: "completed", generated_video_url: videoUrl, video_progress: 100,
    video_duration: Math.round(clips.reduce((total, clip) => total + clip.duration, 0)), completed_at: new Date().toISOString(),
    ad_copy: { ...copy, error: null, pipelineStage: "done", film: { ...copy.film, assemblyProvider: "browser-ffmpeg", state: "done", renderId: null, error: null, completedVideoUrl: videoUrl } },
  }).eq("id", adId).eq("user_id", userId);
  if (saveError) throw new Error("Could not save the joined film. Your local MP4 is still available.");
  return { adId, status: "completed", videoUrl };
}