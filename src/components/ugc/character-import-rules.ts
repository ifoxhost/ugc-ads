import { MAX_CHARACTER_IMAGES } from "../../../supabase/functions/_shared/ugc-characters";

export function referenceImportError(count: number, mime: string, size: number): string | null {
  if (count >= MAX_CHARACTER_IMAGES) return "Maximum 3 photos per character. Remove a photo before adding another.";
  if (!["image/png", "image/jpeg", "image/webp"].includes(mime) || size <= 0 || size > 10 * 1024 * 1024) return "Use PNG, JPG, or WEBP photos up to 10 MB each.";
  return null;
}