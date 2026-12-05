export const BROWSER_FILM_MAX_BYTES = 256 * 1024 * 1024;
export function concatManifest(count: number) {
  if (!Number.isInteger(count) || count < 1 || count > 40) throw new Error("Choose one to forty saved film clips.");
  return Array.from({ length: count }, (_, index) => `file 'clip-${index}.mp4'`).join("\n");
}
export const concatArguments = () => ["-f", "concat", "-safe", "0", "-i", "clips.txt", "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-movflags", "+faststart", "-y", "film.mp4"];