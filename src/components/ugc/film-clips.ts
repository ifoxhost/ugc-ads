import type { StudioAd } from "./studio-types";

export interface FilmClip {
  id: string;
  adId: string;
  title: string;
  index: number;
  duration: number;
  videoUrl: string;
  prompt: string;
  createdAt: string;
  aspectRatio: string;
}

export function completedFilmClips(ads: StudioAd[], scenes: { id: string; ad_id: string; index: number; prompt: unknown; updated_at: string }[]): FilmClip[] {
  const parents = new Map(ads.filter(ad => ad.ad_copy?.film && !ad.deleted_at).map(ad => [ad.id, ad]));
  return scenes.flatMap(scene => {
    const ad = parents.get(scene.ad_id);
    const state = scene.prompt && typeof scene.prompt === "object" ? scene.prompt as Record<string, unknown> : {};
    if (!ad || state.status !== "done" || typeof state.videoUrl !== "string" || !/^https?:\/\//.test(state.videoUrl)) return [];
    return [{ id: scene.id, adId: ad.id, title: `${ad.ad_copy?.productName || "Prism film"} · Scene ${scene.index + 1}`, index: scene.index, duration: Number(state.duration) || 15, videoUrl: state.videoUrl, prompt: String(state.text || state.prompt || ""), createdAt: scene.updated_at, aspectRatio: ad.aspect_ratio || "16:9" }];
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.index - b.index);
}