import type { FilmSceneStatus } from "./studio-types";
import { storyboardStartFrame } from "../../../supabase/functions/_shared/storyboard-rules";

export function sceneNeedsVideo(scene: FilmSceneStatus, scenes: FilmSceneStatus[]) {
  const previous = scenes.find(item => item.index === scene.index - 1);
  return scene.status !== "done" || !scene.videoUrl || (scene.index > 0 && scene.referenceMode !== "custom" && scene.sourceVideoUrl !== previous?.videoUrl);
}

export function allSceneVideosReady(scenes: FilmSceneStatus[], count: number) {
  return count > 0 && scenes.length === count && scenes.every(scene => !sceneNeedsVideo(scene, scenes));
}

export async function renderSceneVideoBatch(options: {
  count: number;
  regenerate: boolean;
  stopped: () => boolean;
  read: () => Promise<FilmSceneStatus[]>;
  render: (index: number) => Promise<void>;
  finish: (index: number) => Promise<void>;
}) {
  for (let index = 0; index < options.count; index++) {
    if (options.stopped()) return false;
    const scenes = await options.read();
    if (options.stopped()) return false;
    const scene = scenes.find(item => item.index === index);
    if (!scene) throw new Error(`Scene ${index + 1} is missing. Refresh the storyboard.`);
    if (!options.regenerate && !sceneNeedsVideo(scene, scenes)) continue;
    storyboardStartFrame(scene, scenes.find(item => item.index === index - 1));
    await options.render(index);
    // Never submit the next scene before this clip and its continuation frame are saved.
    await options.finish(index);
  }
  return !options.stopped();
}