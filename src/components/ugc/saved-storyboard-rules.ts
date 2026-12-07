import { createStudioDraft, scriptText, type FilmScenePlan, type FilmSceneStatus, type StudioAd, type StudioDraft } from "./studio-types";

export function rebuiltScenePlan(draft: StudioDraft, plans: FilmScenePlan[]): StudioDraft {
  return { ...draft, filmScenes: plans.map(({ prompt, duration }) => ({ prompt, duration })), storyboardId: null, activeFilmId: null, refreshSceneImages: draft.filmScenes.length > 0 };
}

type SceneRow = { id: string; index: number; prompt: unknown; image_url?: string | null };
export function savedStoryboard(ad: StudioAd, rows: SceneRow[]): { draft: StudioDraft; scenes: FilmSceneStatus[] } {
  const draft = { ...createStudioDraft(), ...structuredClone(ad.ad_copy?.draft || {}) };
  const scenes: FilmSceneStatus[] = rows.slice().sort((a, b) => a.index - b.index).map(row => {
    const state = row.prompt && typeof row.prompt === "object" ? row.prompt as Record<string, unknown> : {};
    const plan = draft.filmScenes[row.index];
    return { id: row.id, index: row.index, videoMode:state.videoMode === "references" ? "references" : "first-frame", videoEngine:state.videoEngine === "wan3" ? "wan3" : "h3", wan3Resolution:Number(state.wan3Resolution) || 720, loras:Array.isArray(state.loras) ? state.loras.filter((l): l is {id:string;strength:number} => typeof l?.id === "string" && typeof l?.strength === "number") : plan?.loras || [], prompt: String(state.text || (typeof row.prompt === "string" ? row.prompt : plan?.prompt) || ""), duration: Number(state.duration) || plan?.duration || 15, status: String(state.status || "pending"), startImageUrl: typeof state.startImageUrl === "string" ? state.startImageUrl : row.image_url || plan?.startImageUrl, endFrameUrl: typeof state.endFrameUrl === "string" ? state.endFrameUrl : null, videoUrl: typeof state.videoUrl === "string" ? state.videoUrl : null, referenceMode: state.referenceMode === "custom" ? "custom" : "previous" };
  });
  if (!scenes.length) {
    const motion = ad.ad_copy?.motion as { sourceImages?: string[]; captions?: string[] } | undefined;
    const plans = draft.filmScenes.length ? draft.filmScenes : (motion?.sourceImages || [ad.generated_image_url || ad.product_image_url]).map((image, index) => ({ prompt: motion?.captions?.[index] || draft.cinema?.screenplay || scriptText(draft.scripts[draft.selectedScript]) || ad.prompt_used || "", duration: ad.video_duration || 15, startImageUrl: image }));
    plans.forEach((plan, index) => scenes.push({ ...plan, id: `${ad.id}-${index}`, index, status: ad.status === "completed" ? "done" : ad.status, videoUrl: plans.length === 1 ? ad.generated_video_url : null }));
  }
  return { draft: { ...draft, productName: draft.productName || ad.ad_copy?.productName || ad.ad_copy?.title || "Saved video", aspectRatio: ad.aspect_ratio || draft.aspectRatio, filmScenes: scenes.map(({ prompt, duration, startImageUrl, referenceMode, videoMode, videoEngine, wan3Resolution, loras }) => ({ prompt, duration, startImageUrl, referenceMode, videoMode, videoEngine, wan3Resolution, loras })), activeFilmId: null, storyboardId: null }, scenes };
}
export function sceneImageReferences(draft: StudioDraft, previous?: FilmSceneStatus): string[] {
  return [...new Set([...(previous?.endFrameUrl ? [previous.endFrameUrl] : []), ...draft.productImages])].slice(0, 6);
}
export function sceneImageDraft(draft: StudioDraft, index: number, previous?: FilmSceneStatus): StudioDraft {
  if (!draft.filmScenes[index]?.prompt.trim()) throw new Error("Write this scene's direction before generating its image.");
  return { ...draft, productImages: sceneImageReferences(draft, previous), storyboardScene: index };
}