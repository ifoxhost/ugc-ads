import { nextBatchScene, type BackgroundScene } from "./background-film-rules.ts";

// Each invocation is one durable step, not a loop tied to a page or an edge runtime lifetime.
export async function advanceBackgroundQueue(options: {
  batch: { state: string; nextIndex: number; regenerate: boolean };
  scenes: BackgroundScene[];
  // Rendering atomically queues the pending scene and advances its saved cursor together.
  render: (index: number) => Promise<void>;
  saveFrame: (index: number) => Promise<void>;
  finish: (state: "stopped" | "done") => Promise<void>;
}) {
  if (options.scenes.some(s => s.status === "rendering")) return;
  // Cursor and pending scene were persisted atomically; finalize that clip before advancing.
  const prior = options.scenes.find(s => s.index === options.batch.nextIndex - 1);
  if (prior && prior.status !== "done") throw new Error(`Scene ${prior.index + 1} did not finish. Saved jobs are preserved; resume explicitly.`);
  if (prior?.videoUrl && !prior.endFrameUrl) { await options.saveFrame(prior.index); return; }
  if (options.batch.state === "stopping") { await options.finish("stopped"); return; }
  if (options.batch.state !== "running") return;
  const next = nextBatchScene(options.scenes, options.batch);
  if (!next) { await options.finish("done"); return; }
  const previous = options.scenes.find(s => s.index === next.index - 1);
  if (next.referenceMode !== "custom" && previous?.videoUrl && !previous.endFrameUrl) { await options.saveFrame(previous.index); return; }
  await options.render(next.index);
}