export interface BackgroundScene { index: number; status: string; videoUrl?: string | null; sourceVideoUrl?: string | null; referenceMode?: string; endFrameUrl?: string | null }
export function sceneNeedsVideo(scene: BackgroundScene, scenes: BackgroundScene[]) {
  const previous = scenes.find(item => item.index === scene.index - 1);
  return scene.status !== "done" || !scene.videoUrl || (scene.index > 0 && scene.referenceMode !== "custom" && scene.sourceVideoUrl !== previous?.videoUrl);
}
export function nextBatchScene(scenes: BackgroundScene[], batch: { nextIndex: number; regenerate: boolean; state: string }) {
  if (batch.state !== "running" || scenes.some(s => s.status === "rendering")) return null;
  return scenes.find(s => s.index >= batch.nextIndex && (batch.regenerate || sceneNeedsVideo(s, scenes))) || null;
}
export function lastFrameOffset(duration: number, fps = 24) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("The saved clip has no valid duration.");
  return Math.max(0, Math.floor((duration - 1 / fps) * 1000) / 1000);
}