import { test, expect } from "bun:test";
import { savedStoryboard, sceneImageReferences, sceneImageDraft, rebuiltScenePlan } from "./saved-storyboard-rules.ts";
import { createStudioDraft } from "./studio-types.ts";

const ad = { id: "film", status: "completed", ad_copy: { productName: "Travel film", draft: { ...createStudioDraft(), filmScenes: [{ prompt: "Old direction", duration: 15 }], storyboardId: "film", activeFilmId: "film" } }, aspect_ratio: "16:9", generated_video_url: "saved-film", generated_image_url: "saved-image" };
test("rebuilding requests fresh images for every new scene without reusing old images or clips", () => {
  const original = { ...createStudioDraft(), storyboardId: "old-storyboard", activeFilmId: "old-film", productImages: ["cast-photo"], characterId: "cast", filmScenes: [{ prompt: "Old scene", duration: 15, startImageUrl: "old-image" }] };
  const result = rebuiltScenePlan(original, [{ prompt: "New scene", duration: 15, startImageUrl: "stale-image", imageAdId: "stale-job" }, { prompt: "Second new scene", duration: 15 }]);
  expect(result.refreshSceneImages).toBe(true);
  expect(result.filmScenes).toEqual([{ prompt: "New scene", duration: 15 }, { prompt: "Second new scene", duration: 15 }]);
  expect(result.storyboardId).toBeNull();
  expect(result.activeFilmId).toBeNull();
  expect(result.productImages).toEqual(["cast-photo"]);
  expect(result.characterId).toBe("cast");
  expect(original.filmScenes[0].startImageUrl).toBe("old-image");
});
test("initial planning remains reviewable without automatically spending on scene images", () => {
  expect(rebuiltScenePlan(createStudioDraft(), [{ prompt: "First scene", duration: 15 }]).refreshSceneImages).toBe(false);
});
test("opening a completed film restores all scenes in order with their saved references and clips", () => {
  const result = savedStoryboard(ad, [{ id: "second", index: 1, prompt: { text: "Scene two", duration: 15, status: "done", startImageUrl: "image-two", videoUrl: "clip-two" } }, { id: "first", index: 0, prompt: { text: "Scene one", duration: 15, status: "done", startImageUrl: "image-one", videoUrl: "clip-one" } }]);
  expect(result.scenes.map(s => s.prompt)).toEqual(["Scene one", "Scene two"]);
  expect(result.scenes.map(s => s.startImageUrl)).toEqual(["image-one", "image-two"]);
  expect(result.scenes.map(s => s.videoUrl)).toEqual(["clip-one", "clip-two"]);
});
test("editing completed footage starts a separate version without changing the saved project", () => {
  const result = savedStoryboard(ad, []);
  expect(result.draft.storyboardId).toBeNull();
  expect(result.draft.activeFilmId).toBeNull();
  result.draft.filmScenes[0].prompt = "New direction";
  expect(ad.ad_copy.draft.filmScenes[0].prompt).toBe("Old direction");
});
test("a saved standalone video opens its complete single-scene storyboard", () => {
  const result = savedStoryboard({ ...ad, ad_copy: { draft: { ...createStudioDraft(), cinema: { screenplay: "A traveler boards a train" } } } }, []);
  expect(result.scenes).toHaveLength(1);
  expect(result.scenes[0].prompt).toBe("A traveler boards a train");
  expect(result.scenes[0].videoUrl).toBe("saved-film");
  expect(result.scenes[0].startImageUrl).toBe("saved-image");
});
test("each scene image uses original references and the previous continuation frame", () => {
  expect(sceneImageReferences({ ...createStudioDraft(), productImages: ["cast-reference", "product-reference"] }, { endFrameUrl: "previous-frame" })).toEqual(["previous-frame", "cast-reference", "product-reference"]);
});
test("batch image requests bind to each scene's own script instead of the focused scene", () => {
  const draft = { ...createStudioDraft(), filmScenes: [{ prompt: "Traveler arrives", duration: 15 }, { prompt: "Traveler boards the train", duration: 15 }] };
  const request = sceneImageDraft(draft, 1);
  expect(request.storyboardScene).toBe(1);
  expect(request.filmScenes[request.storyboardScene].prompt).toBe("Traveler boards the train");
  expect(() => sceneImageDraft(draft, 2)).toThrow("scene's direction");
});