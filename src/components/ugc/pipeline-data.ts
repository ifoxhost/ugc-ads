import type { StudioAd } from "./studio-types";

export interface PipelineSceneRow {
  id: string; ad_id: string; index: number; prompt: unknown; updated_at: string;
  start_sec: number; end_sec: number; image_url: string | null; image_status: string; error_message: string | null;
}
export interface PipelineScene { id: string; index: number; text: string; duration: number; status: string; videoUrl?: string; imageUrl?: string; error?: string }
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
export function isPipelineVideo(ad: StudioAd) {
  return !ad.deleted_at && Boolean(ad.generated_video_url || ad.ad_copy?.film || ["video", "motion", "film"].includes(ad.ad_copy?.draft?.mediaType || "") || ["ugc-video", "ugc-motion", "prism-long-film"].includes(ad.style_template));
}
export function pipelineScenes(ad: StudioAd, rows: PipelineSceneRow[]): PipelineScene[] {
  const scenes = rows.filter(row => row.ad_id === ad.id).sort((a,b) => a.index-b.index).map(row => {
    const state = record(row.prompt);
    return { id: row.id, index: row.index, text: String(state.text || state.prompt || ""), duration: Number(state.duration) || Math.max(0, row.end_sec-row.start_sec), status: String(state.status || row.image_status || "pending"), videoUrl: typeof state.videoUrl === "string" ? state.videoUrl : undefined, imageUrl: row.image_url || undefined, error: String(state.error || row.error_message || "") };
  });
  if (scenes.length) return scenes;
  if (ad.ad_copy?.film) return (ad.ad_copy.draft?.filmScenes || []).map((scene,index) => ({ id: `${ad.id}-${index}`, index, text: scene.prompt, duration: scene.duration, status: "pending" }));
  const motion = record(ad.ad_copy?.motion);
  if (Array.isArray(motion.sourceImages) && motion.sourceImages.length) return motion.sourceImages.map((url,index) => ({ id: `${ad.id}-${index}`, index, text: [ad.ad_copy?.headline, ad.ad_copy?.draft?.scripts[ad.ad_copy.draft.selectedScript]?.body, ad.ad_copy?.cta][index] || "", duration: Number(motion.durationSec || 0)/3, status: ad.status, imageUrl: String(url) }));
  return [{ id: ad.id, index: 0, text: ad.ad_copy?.headline || ad.prompt_used || "", duration: ad.video_duration || 0, status: ad.status, videoUrl: ad.generated_video_url || undefined, imageUrl: ad.generated_image_url || undefined, error: ad.ad_copy?.error }];
}
export function pipelineDuration(ad: StudioAd, scenes: PipelineScene[]) {
  return ad.video_duration || Number(ad.ad_copy?.film?.durationSec) || Number(record(ad.ad_copy?.motion).durationSec) || scenes.reduce((sum,scene) => sum+scene.duration,0);
}
// Estimated clip cost is not a billing ledger. Historical jobs can lack a recorded charge.
export function pipelineCredits(ad: StudioAd, admin: boolean): number | null {
  if (admin) return 0;
  const charged = ad.ad_copy?.creditsUsed;
  return typeof charged === "number" && Number.isFinite(charged) && charged >= 0 ? charged : null;
}
export function formatFilmLength(seconds: number) { return seconds > 0 ? `${Math.floor(seconds/60)}:${String(Math.round(seconds%60)).padStart(2,"0")}` : "Not recorded"; }