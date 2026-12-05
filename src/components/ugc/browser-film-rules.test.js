import { test, expect } from "bun:test";
import { concatArguments, concatManifest } from "./browser-film-rules";
import { orderedAssemblyClips, browserFilmPath } from "../../../supabase/functions/_shared/browser-film-rules";
test("browser FFmpeg joins four clips in order without re-encoding or discarding native audio", () => {
  expect(concatManifest(4)).toBe("file 'clip-0.mp4'\nfile 'clip-1.mp4'\nfile 'clip-2.mp4'\nfile 'clip-3.mp4'");
  expect(concatArguments()).toEqual(["-f", "concat", "-safe", "0", "-i", "clips.txt", "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-movflags", "+faststart", "-y", "film.mp4"]);
});
test("joining accepts up to forty clips and rejects empty or oversized scene plans", () => {
  expect(concatManifest(40).split("\n")).toHaveLength(40);
  expect(() => concatManifest(0)).toThrow(); expect(() => concatManifest(41)).toThrow();
});
test("only completed scenes are assembled in their original scene order", () => {
  const scene = index => ({ index, prompt: { status: "done", videoUrl: `https://example.com/${index}.mp4`, duration: 15 } });
  expect(orderedAssemblyClips([scene(1), scene(0)], 2).map(c => c.index)).toEqual([0, 1]);
  expect(() => orderedAssemblyClips([scene(0)], 2)).toThrow();
  expect(() => orderedAssemblyClips([scene(0), scene(0)], 2)).toThrow();
  expect(() => orderedAssemblyClips([{ index: 0, prompt: { status: "rendering" } }], 1)).toThrow();
});
test("joined-film uploads are scoped to their owner, film and upload attempt", () => {
  expect(browserFilmPath("owner", "film", "attempt")).toBe("owner/film-film-browser-attempt.mp4");
  expect(browserFilmPath("other", "film", "attempt")).not.toBe(browserFilmPath("owner", "film", "attempt"));
});