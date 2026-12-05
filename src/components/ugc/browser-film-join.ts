import { FFmpeg } from "@ffmpeg/ffmpeg";
import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";
import workerURL from "@ffmpeg/ffmpeg/worker?worker&url";
import { BROWSER_FILM_MAX_BYTES, concatArguments, concatManifest } from "./browser-film-rules";

export async function joinFilmClips(urls: string[], signal: AbortSignal, onStage: (stage: string) => void): Promise<Blob> {
  const ffmpeg = new FFmpeg();
  const abort = () => { try { ffmpeg.terminate(); } catch { /* not yet started */ } };
  signal.addEventListener("abort", abort);
  let lastLog = "";
  ffmpeg.on("log", ({ message }) => { lastLog = message; });
  try {
    signal.throwIfAborted();
    const manifest = concatManifest(urls.length);
    onStage("Loading FFmpeg…");
    await ffmpeg.load({ coreURL: new URL(coreURL, window.location.origin).href, wasmURL: new URL(wasmURL, window.location.origin).href, classWorkerURL: new URL(workerURL, window.location.origin).href }, { signal });
    let total = 0;
    for (let index = 0; index < urls.length; index++) {
      signal.throwIfAborted();
      onStage(`Loading clip ${index + 1} of ${urls.length}…`);
      const response = await fetch(urls[index], { signal, credentials: "omit" });
      if (!response.ok) throw new Error(`Clip ${index + 1} could not be downloaded (${response.status}). Saved clips are unchanged.`);
      const declared = Number(response.headers.get("content-length") || 0);
      if (total + declared > BROWSER_FILM_MAX_BYTES) throw new Error("This film is too large for the browser joiner (256 MB). Download the clips to join them on your computer.");
      const bytes = new Uint8Array(await response.arrayBuffer());
      total += bytes.length;
      if (total > BROWSER_FILM_MAX_BYTES) throw new Error("This film is too large for the browser joiner (256 MB). Download the clips to join them on your computer.");
      if (bytes.length < 1024) throw new Error(`Clip ${index + 1} is empty or incomplete.`);
      await ffmpeg.writeFile(`clip-${index}.mp4`, bytes);
    }
    await ffmpeg.writeFile("clips.txt", new TextEncoder().encode(manifest));
    onStage("Joining clips with original audio…");
    const code = await ffmpeg.exec(concatArguments(), -1, { signal });
    if (code !== 0) throw new Error(`FFmpeg could not join these clips. ${/Invalid|codec|Could not/i.test(lastLog) ? lastLog.slice(0, 200) : "Check that the clips have matching video and audio formats."}`);
    const output = await ffmpeg.readFile("film.mp4");
    if (typeof output === "string" || output.length < 1024) throw new Error("FFmpeg did not produce a complete MP4.");
    return new Blob([new Uint8Array(output)], { type: "video/mp4" });
  } finally {
    signal.removeEventListener("abort", abort);
    abort();
  }
}