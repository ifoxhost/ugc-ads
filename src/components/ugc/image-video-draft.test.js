import { test, expect } from "bun:test";
import { imageVideoDraft } from "./image-video-draft";

const image = { id: "saved-image", status: "completed", url: "https://example.org/saved.png", ratio: "4:5", prompt: "Original still image prompt" };
test("Make Video uses the custom prompt instead of the original image prompt", () => {
  const draft = imageVideoDraft(image, "The camera slowly circles the red mug.");
  expect(draft?.cinema?.synopsis).toBe("The camera slowly circles the red mug.");
  expect(draft?.cinema?.screenplay).toBe("The camera slowly circles the red mug.");
});
test("Make Video carries the exact selected saved image and aspect ratio", () => {
  const draft = imageVideoDraft(image, "Slow camera pan.");
  expect(draft?.productImages).toEqual(["https://example.org/saved.png"]);
  expect(draft?.aspectRatio).toBe("4:5");
});
test("unfinished images and blank prompts cannot begin video planning", () => {
  expect(imageVideoDraft({ ...image, status: "processing" }, "Camera pan")).toBeNull();
  expect(imageVideoDraft(image, "  ")).toBeNull();
});