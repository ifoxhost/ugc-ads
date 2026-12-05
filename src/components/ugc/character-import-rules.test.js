import { test, expect } from "bun:test";
import { referenceImportError } from "./character-import-rules";
test("generated photos can join an existing character within the three-photo limit", () => {
  expect(referenceImportError(2, "image/png", 1024)).toBeNull();
  expect(referenceImportError(3, "image/png", 1024)).toBe("Maximum 3 photos per character. Remove a photo before adding another.");
});
test("imported references follow existing photo size and type limits", () => {
  expect(referenceImportError(0, "image/webp", 10 * 1024 * 1024)).toBeNull();
  expect(referenceImportError(0, "image/png", 10 * 1024 * 1024 + 1)).not.toBeNull();
  expect(referenceImportError(0, "text/html", 1024)).not.toBeNull();
  expect(referenceImportError(0, "image/png", 0)).not.toBeNull();
});