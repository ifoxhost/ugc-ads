import { test, expect } from "bun:test";
import { renderSceneVideoBatch, allSceneVideosReady } from "./scene-video-batch";

const scene = (index, extra = {}) => ({ id: `scene-${index}`, index, prompt: "Traveler walks", duration: 15, status: "done", videoUrl: `clip-${index}`, startImageUrl: `image-${index}`, endFrameUrl: `end-${index}`, referenceMode: index ? "previous" : "custom", sourceVideoUrl: index ? `clip-${index - 1}` : null, ...extra });
test("regenerate all renders every scene in order after saving each fresh continuation frame", async () => {
  const scenes = [scene(0), scene(1), scene(2)];
  const events = [];
  await renderSceneVideoBatch({ count: 3, regenerate: true, stopped: () => false, read: async () => scenes,
    render: async index => { events.push(`render-${index}`); if (index) expect(scenes[index - 1].endFrameUrl).toBe(`fresh-end-${index - 1}`); },
    finish: async index => { events.push(`frame-${index}`); scenes[index].endFrameUrl = `fresh-end-${index}`; }
  });
  expect(events).toEqual(["render-0", "frame-0", "render-1", "frame-1", "render-2", "frame-2"]);
});
test("missing-scene rendering preserves complete clips but refreshes stale continuity", async () => {
  const scenes = [scene(0), scene(1, { sourceVideoUrl: "old-clip" })];
  const rendered = [];
  await renderSceneVideoBatch({ count: 2, regenerate: false, stopped: () => false, read: async () => scenes, render: async index => rendered.push(index), finish: async () => {} });
  expect(rendered).toEqual([1]);
});
test("provider failure stops the batch without replay or submission of later scenes", async () => {
  const rendered = [];
  await expect(renderSceneVideoBatch({ count: 2, regenerate: true, stopped: () => false, read: async () => [scene(0), scene(1)], render: async index => rendered.push(index), finish: async () => { throw new Error("safety_review_required"); } })).rejects.toThrow("safety_review_required");
  expect(rendered).toEqual([0]);
});
test("stop after current scene preserves the accepted job and prevents the next render", async () => {
  let stopped = false;
  const rendered = [];
  const complete = await renderSceneVideoBatch({ count: 2, regenerate: true, stopped: () => stopped, read: async () => [scene(0), scene(1)], render: async index => rendered.push(index), finish: async () => { stopped = true; } });
  expect(complete).toBe(false);
  expect(rendered).toEqual([0]);
});
test("full-film joining requires every completed clip and current scene references", () => {
  expect(allSceneVideosReady([scene(0), scene(1)], 2)).toBe(true);
  expect(allSceneVideosReady([scene(0), scene(1, { sourceVideoUrl: "old" })], 2)).toBe(false);
  expect(allSceneVideosReady([scene(0)], 2)).toBe(false);
});