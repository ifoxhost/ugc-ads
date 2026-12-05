import { test, expect } from "bun:test";
import { prismWorkflowBody } from "../../../supabase/functions/_shared/sogni-prism";
import { NATURAL_REALISM } from "../../../supabase/functions/_shared/visual-quality";

const base = {
  adId: "ad-1",
  sceneIndex: 0,
  prompt: "Mara walks the last train home",
  duration: 15,
  imageUrls: ["https://example.com/ref-a.png", "https://example.com/ref-b.png"],
  aspectRatio: "9:16",
};

test("Prism scenes start with the Sogni sensitive content filter off", () => {
  const body = prismWorkflowBody(base);
  expect(body.safe_content_filter).toBe(false);
  expect(body.confirm_cost).toBe(true);
  expect(body.app_source).toBe("ugc-ads-studio");
});

test("Prism scenes keep every supplied reference", () => {
  const body = prismWorkflowBody(base);
  const step = body.input.steps[0];
  expect(step.toolName).toBe("generate_video");
  expect(body.media_references).toEqual(base.imageUrls.map(url => ({ kind: "image", url })));
  expect(step.arguments.referenceImageIndices).toEqual([-1, -2]);
  expect(step.arguments.generateAudio).toBe(true);
});

test("Prism prompts keep the shared realism guidance", () => {
  const body = prismWorkflowBody(base);
  expect(body.input.steps[0].arguments.prompt).toContain(NATURAL_REALISM);
});
