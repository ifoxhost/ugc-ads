export interface AssemblyScene { index: number; prompt: unknown }
export function orderedAssemblyClips(scenes: AssemblyScene[], expected: number) {
  if (!expected || scenes.length !== expected) throw new Error("Every scene must finish before joining the film.");
  const ordered = [...scenes].sort((a, b) => a.index - b.index);
  return ordered.map((scene, index) => {
    const state = scene.prompt as { status?: string; videoUrl?: string; duration?: number; attempt?: number; referenceMode?: string; sourceVideoUrl?: string };
    if (scene.index !== index || state?.status !== "done" || !state.videoUrl?.startsWith("https://")) throw new Error("Every scene must finish before joining the film.");
    const previous = index > 0 ? ordered[index - 1].prompt as { videoUrl?: string } : undefined;
    if (state.referenceMode === "previous" && state.sourceVideoUrl && previous?.videoUrl !== state.sourceVideoUrl) throw new Error(`Scene ${index + 1} needs regeneration after the previous clip changed.`);
    return { index, videoUrl: state.videoUrl, duration: Number(state.duration || 15), attempt: Number(state.attempt || 0) };
  });
}
export function browserFilmPath(userId: string, adId: string, attempt: string) {
  return `${userId}/film-${adId}-browser-${attempt}.mp4`;
}