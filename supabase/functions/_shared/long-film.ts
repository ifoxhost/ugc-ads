import { submitMotionRender } from "./motion-ad.ts";

export const PRISM_MODEL_ID = "minimax-h3-prism-int8_r2v";
export const PRISM_CLIP_SECONDS = 15;
export const FILM_MAX_SECONDS = 600;
export const FILM_DURATIONS = [60, 180, 300, 600] as const;

export interface FilmScenePlan {
  prompt: string;
  duration: number;
}

export interface FilmClip extends FilmScenePlan {
  videoUrl: string;
}

export function filmSceneCount(durationSec: number): number {
  return Math.ceil(durationSec / PRISM_CLIP_SECONDS);
}

export function filmCreditCost(durationSec: number): number {
  return filmSceneCount(durationSec);
}

export function createFilmPlanShell(durationSec: number): FilmScenePlan[] {
  if (!FILM_DURATIONS.includes(durationSec as typeof FILM_DURATIONS[number])) {
    throw new Error("Choose a 1, 3, 5, or 10 minute film.");
  }
  return Array.from({ length: filmSceneCount(durationSec) }, () => ({ prompt: "", duration: PRISM_CLIP_SECONDS }));
}

export function validateFilmPlan(scenes: FilmScenePlan[], requestedDurationSec: number): string | null {
  if (!FILM_DURATIONS.includes(requestedDurationSec as typeof FILM_DURATIONS[number])) return "Choose a 1, 3, 5, or 10 minute film.";
  const expected = filmSceneCount(requestedDurationSec);
  if (scenes.length !== expected) return `This film needs exactly ${expected} scenes.`;
  if (scenes.some(scene => scene.duration !== PRISM_CLIP_SECONDS)) return "Every Prism scene must be 15 seconds.";
  if (scenes.some(scene => !scene.prompt.trim())) return "Write a direction for every scene before generating.";
  if (scenes.some(scene => scene.prompt.length > 7000)) return "Keep each Prism scene direction under 7,000 characters.";
  if (scenes.reduce((sum, scene) => sum + scene.duration, 0) !== requestedDurationSec) return "Scene durations must match the selected film length.";
  return null;
}

export function prismDimensions(aspectRatio: string): { width: number; height: number } {
  if (aspectRatio === "9:16") return { width: 768, height: 1344 };
  if (aspectRatio === "1:1") return { width: 960, height: 960 };
  if (aspectRatio === "4:5") return { width: 896, height: 1120 };
  return { width: 1344, height: 768 };
}

export function buildFilmEdit(clips: FilmClip[], aspectRatio: string) {
  if (!clips.length || clips.length > 40 || clips.some(clip => !/^https:\/\//.test(clip.videoUrl))) {
    throw new Error("Every film scene needs a complete video before assembly.");
  }
  let cursor = 0;
  const videoClips = clips.map(clip => {
    const item = {
      asset: { type: "video", src: clip.videoUrl, volume: 1 },
      start: cursor,
      length: clip.duration,
      fit: "cover",
      transition: { in: "fade", out: "fade" },
    };
    cursor += clip.duration;
    return item;
  });
  if (cursor > FILM_MAX_SECONDS) throw new Error("Long films are limited to 10 minutes.");
  return {
    timeline: { background: "#000000", tracks: [{ clips: videoClips }], cache: false },
    output: { format: "mp4", resolution: "hd", aspectRatio, fps: 24 },
  };
}

export async function submitFilmAssembly(apiKey: string, edit: unknown): Promise<{ renderId: string }> {
  try {
    return await submitMotionRender(apiKey, edit);
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : "The motion renderer could not start the final assembly.";
    throw new Error(`The completed Prism clips are saved, but final film assembly could not start: ${message} Resume the film to retry assembly.`);
  }
}
