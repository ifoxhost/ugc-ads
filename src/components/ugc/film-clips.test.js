import { expect, test } from "bun:test";
import { completedFilmClips } from "./film-clips";

const parent = { id: "film", ad_copy: { productName: "Everyday Watch", film: { state: "failed" } }, deleted_at: null, status: "failed", aspect_ratio: "16:9" };
const scene = { id: "scene-1", ad_id: "film", index: 0, updated_at: "2026-12-05T01:47:00Z", prompt: { status: "done", duration: 15, videoUrl: "https://example.com/scene-1.mp4", text: "Morning desk" } };
test("a completed 15-second scene remains available when its full film fails", () => {
  const clips = completedFilmClips([parent], [scene]);
  expect(clips.length).toBe(1);
  expect(clips[0].videoUrl).toBe("https://example.com/scene-1.mp4");
  expect(clips[0].duration).toBe(15);
});
test("unfinished scenes are not shown as generated videos", () => {
  expect(completedFilmClips([parent], [{ ...scene, prompt: { ...scene.prompt, status: "failed" } }])).toEqual([]);
});
test("scenes without a visible parent and trashed film scenes stay excluded", () => {
  expect(completedFilmClips([], [scene])).toEqual([]);
  expect(completedFilmClips([{ ...parent, deleted_at: "2026-12-05" }], [scene])).toEqual([]);
});