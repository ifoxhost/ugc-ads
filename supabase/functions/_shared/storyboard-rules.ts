export const STORYBOARD_MODEL = "minimax-h3-fl2va-fp8_i2v";
export const STORYBOARD_SELECTOR = "minimax-h3-i2v";
export interface StoryboardFrame { index: number; status: string; videoUrl?: string | null; endFrameUrl?: string | null; startImageUrl?: string | null; referenceMode?: string; sourceVideoUrl?: string | null }
export function storyboardStartFrame(scene: StoryboardFrame, previous?: StoryboardFrame): string {
  if (scene.index > 0 && scene.referenceMode !== "custom") {
    if (previous?.status !== "done" || !previous.videoUrl || !previous.endFrameUrl) throw new Error("Finish the previous scene and save its last frame first.");
    return previous.endFrameUrl;
  }
  if (!scene.startImageUrl) throw new Error("Generate or replace this scene's opening image first.");
  return scene.startImageUrl;
}
export function storyboardFramePath(userId: string, path: string): boolean {
  return path.startsWith(`${userId}/`) && path.split("/").length === 2 && !path.includes("..") && /\.(png|jpg|jpeg|webp)$/i.test(path);
}