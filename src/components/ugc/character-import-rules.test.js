import { test, expect } from "bun:test";
import { characterNamingError, referenceImportError } from "./character-import-rules";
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
test("uploaded characters require the user's chosen name before saving", () => {
  expect(characterNamingError("   ", 1)).toBe("Name this character before saving.");
  expect(characterNamingError("Marcus", 1)).toBeNull();
});
test("a named character groups one to three photos, never all six uploaded references", () => {
  expect(characterNamingError("Elena", 3)).toBeNull();
  expect(characterNamingError("Elena", 6)).toBe("Choose 1–3 photos of the same character.");
  expect(characterNamingError("Elena", 0)).toBe("Choose 1–3 photos of the same character.");
});