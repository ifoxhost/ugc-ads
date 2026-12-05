import { test, expect } from "bun:test";
import { storyboardStartFrame, storyboardFramePath } from "../../../supabase/functions/_shared/storyboard-rules.ts";
import { storyboardWorkflowBody, checkPrismClip } from "../../../supabase/functions/_shared/sogni-prism.ts";
import { orderedAssemblyClips } from "../../../supabase/functions/_shared/browser-film-rules.ts";

test("scene two starts from scene one's final frame rather than the original character image", () => {
  expect(storyboardStartFrame({ index: 1, status: "pending", startImageUrl: "original" }, { index: 0, status: "done", videoUrl: "clip-1", endFrameUrl: "last-frame-1" })).toBe("last-frame-1");
});
test("scene three cannot render before scene two and its last frame are ready", () => {
  expect(() => storyboardStartFrame({ index: 2, status: "pending" }, { index: 1, status: "rendering", videoUrl: "old", endFrameUrl: "old-frame" })).toThrow("Finish the previous scene");
});
test("replacing a scene reference explicitly overrides automatic continuity", () => {
  expect(storyboardStartFrame({ index: 2, status: "pending", referenceMode: "custom", startImageUrl: "replacement" })).toBe("replacement");
});
test("first scene requires an approved opening image", () => {
  expect(() => storyboardStartFrame({ index: 0, status: "pending" })).toThrow("opening image");
});
test("uploaded continuation frames belong to the signed-in owner", () => {
  expect(storyboardFramePath("owner", "other/frame.png")).toBe(false);
  expect(storyboardFramePath("owner", "owner/../frame.png")).toBe(false);
  expect(storyboardFramePath("owner", "owner/frame.png")).toBe(true);
});
test("storyboard videos bind their preview image as the exact start frame in H3 image-to-video", () => {
  const body = storyboardWorkflowBody({ prompt: "Traveler waits", startImageUrl: "https://example.com/start.png", aspectRatio: "16:9", duration: 15 });
  expect(body.input.steps[0].toolName).toBe("animate_photo");
  expect(body.input.steps[0].arguments.videoModel).toBe("minimax-h3-i2v");
  expect(body.input.steps[0].arguments.sourceImageIndex).toBe(-1);
  expect(body.media_references).toEqual([{ kind: "image", url: "https://example.com/start.png" }]);
  expect(body.input.steps[0].arguments.duration).toBe(15);
  expect(body.safe_content_filter).toBe(false);
});
test("required provider safety review is surfaced without automatic approval", async () => {
  const previousFetch = globalThis.fetch;
  const previousDeno = globalThis.Deno;
  const requests = [];
  globalThis.Deno = { env: { get: () => "test-only-key" } };
  globalThis.fetch = async (url, options) => {
    requests.push({ url, method: options?.method || "GET" });
    return new Response(JSON.stringify({ data: { workflow: { status: "waiting_for_user", waitingReason: "safety_review_required" } } }), { status: 200 });
  };
  try {
    const result = await checkPrismClip("review-test");
    expect(result.state).toBe("failed");
    expect(result.error).toContain("safety_review_required");
    expect(requests).toEqual([{ url: "https://connector-gateway.lovable.dev/udc_sogni_ai/v1/creative-agent/workflows/review-test", method: "GET" }]);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousDeno === undefined) delete globalThis.Deno;
    else globalThis.Deno = previousDeno;
  }
});
test("joining rejects clips whose previous-scene reference is stale after regeneration", () => {
  expect(() => orderedAssemblyClips([
    { index: 0, prompt: { status: "done", videoUrl: "https://example.com/new.mp4" } },
    { index: 1, prompt: { status: "done", videoUrl: "https://example.com/second.mp4", referenceMode: "previous", sourceVideoUrl: "https://example.com/old.mp4" } },
  ], 2)).toThrow("regeneration");
});