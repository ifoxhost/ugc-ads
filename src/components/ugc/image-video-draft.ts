import { createStudioDraft, type StudioDraft } from "./studio-types";
import type { ImageResult } from "./image-result-rules";

export function imageVideoDraft(image: ImageResult, prompt: string): StudioDraft | null {
  if (image.status !== "completed" || !image.url || !prompt.trim() || prompt.trim().length > 2000) return null;
  return {
    ...createStudioDraft(), creationMode: "film", mediaType: "film", imageEngine: "seedream",
    productImages: [image.url], aspectRatio: image.ratio,
    cinema: { title: "Image to video", synopsis: prompt.trim(), screenplay: prompt.trim(), subject: "Preserve the exact subjects and appearance in the attached image.", genre: "Cinematic", location: "", camera: "", lighting: "" },
  };
}