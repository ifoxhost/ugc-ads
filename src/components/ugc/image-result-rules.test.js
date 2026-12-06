import { test, expect } from "bun:test";
import { imagePending, imageStatusUpdate } from "./image-result-rules";
const job = { id: "image-1", status: "processing", ratio: "9:16", stage: "Queued" };
test("image status checks continue through processing and saving, but stop on terminal results", () => {
  for (const status of ["processing", "queued", "pending", "finalizing"]) expect(imagePending({ ...job, status })).toBe(true);
  for (const status of ["completed", "failed"]) expect(imagePending({ ...job, status })).toBe(false);
});
test("provider progress and completion replace stale errors and preserve the job's aspect ratio", () => {
  const running = imageStatusUpdate({ ...job, error: "Network unavailable" }, { status: "processing", stage: "Seedream · running" });
  expect(running.stage).toBe("Seedream · running");
  expect(running.error).toBeUndefined();
  const completed = imageStatusUpdate(running, { status: "completed", generatedImageUrl: "https://example.org/result.png" });
  expect(completed.url).toBe("https://example.org/result.png");
  expect(completed.ratio).toBe("9:16");
  expect(imagePending(completed)).toBe(false);
});
test("provider failure is displayed without starting another generation", () => {
  const failed = imageStatusUpdate(job, { status: "failed", error: "Provider permission required" });
  expect(failed.error).toBe("Provider permission required");
  expect(imagePending(failed)).toBe(false);
});