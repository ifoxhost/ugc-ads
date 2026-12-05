import { test, expect } from "bun:test";
import { advanceBackgroundQueue } from "../../../supabase/functions/_shared/background-film-queue.ts";
import { lastFrameOffset } from "../../../supabase/functions/_shared/background-film-rules.ts";
import { withFilmWorkerLease } from "../../../supabase/functions/_shared/film-worker-lease.ts";
import { saveFilmContinuation } from "../../../supabase/functions/_shared/film-continuation.ts";

const scene = (index, extra = {}) => ({ index, status: "done", videoUrl: `clip-${index}`, endFrameUrl: `end-${index}`, sourceVideoUrl: index ? `clip-${index - 1}` : null, referenceMode: index ? "previous" : "custom", ...extra });
test("a persisted scene queue advances across separate worker invocations without an open page", async () => {
  const batch = { state: "running", nextIndex: 0, regenerate: true }, scenes = [scene(0), scene(1)];
  const events = [];
  const step = () => advanceBackgroundQueue({ batch: { ...batch }, scenes, render: async index => { batch.nextIndex = index + 1; events.push(`queue-${index}`); scenes[index] = scene(index, { status: "rendering", endFrameUrl: null }); }, saveFrame: async index => { events.push(`frame-${index}`); scenes[index].endFrameUrl = `fresh-${index}`; }, finish: async state => { batch.state = state; events.push(state); } });
  await step(); await step(); // Accepted job stays running: no second submission.
  expect(events).toEqual(["queue-0"]);
  scenes[0].status = "done";
  await step(); await step();
  expect(events).toEqual(["queue-0", "frame-0", "queue-1"]);
  scenes[1].status = "done"; await step(); await step();
  expect(batch.state).toBe("done");
});
test("stop-after-current survives a closed page and never submits another clip", async () => {
  const events = [];
  await advanceBackgroundQueue({ batch: { state: "stopping", nextIndex: 1, regenerate: true }, scenes: [scene(0), scene(1)], render: async () => events.push("render"), saveFrame: async () => events.push("frame"), finish: async state => events.push(state) });
  expect(events).toEqual(["stopped"]);
});
test("failed accepted scenes halt without replaying the job or rendering later scenes", async () => {
  const rendered = [];
  await expect(advanceBackgroundQueue({ batch: { state: "running", nextIndex: 1, regenerate: true }, scenes: [scene(0, { status: "failed" }), scene(1)], render: async index => rendered.push(index), saveFrame: async () => {}, finish: async () => {} })).rejects.toThrow("resume explicitly");
  expect(rendered).toEqual([]);
});
test("background remaining-scenes mode skips saved footage but rebuilds stale references", async () => {
  const rendered = [];
  await advanceBackgroundQueue({ batch: { state: "running", nextIndex: 0, regenerate: false }, scenes: [scene(0), scene(1, { sourceVideoUrl: "outdated" })], render: async index => rendered.push(index), saveFrame: async () => {}, finish: async () => {} });
  expect(rendered).toEqual([1]);
});
test("background continuation extraction uses the last available 24fps frame", () => {
  expect(lastFrameOffset(15, 24)).toBe(14.958);
});
test("a competing worker cannot enter a paid rendering step", async () => {
  let entered = false;
  await expect(withFilmWorkerLease({ rpc: async () => ({ data: false }) }, "owner", "film", async () => { entered = true; })).rejects.toThrow("being updated");
  expect(entered).toBe(false);
});
test("background frame extraction rejects a different owner's clip before contacting Cloudinary", async () => {
  const sb = { storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: "https://storage.test/owner/" } }) }) } };
  await expect(saveFilmContinuation(sb, "owner", "film", { id: "scene", index: 0, prompt: { status: "done", videoUrl: "https://storage.test/other/clip.mp4" } })).rejects.toThrow("completed, saved scene");
});
test("withheld footage cannot enter background continuation extraction", async () => {
  const sb = { storage: { from: () => ({ getPublicUrl: () => ({ data: { publicUrl: "https://storage.test/owner/" } }) }) } };
  await expect(saveFilmContinuation(sb, "owner", "film", { id: "scene", index: 0, prompt: { status: "done", failureCode: "SOGNI_OUTPUT_WITHHELD", videoUrl: "https://storage.test/owner/clip.mp4" } })).rejects.toThrow("completed, saved scene");
});