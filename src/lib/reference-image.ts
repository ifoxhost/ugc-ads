// Sogni cannot load very large reference photos (e.g. 50+ megapixel camera shots),
// so references are shrunk to a safe long edge before upload.
export const REFERENCE_MAX_EDGE = 2048;
export function fitWithin(width: number, height: number, max = REFERENCE_MAX_EDGE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}
export async function prepareReferenceImage(file: Blob & { name?: string }): Promise<File> {
  const bitmap = await createImageBitmap(file);
  const size = fitWithin(bitmap.width, bitmap.height);
  if (size.width === bitmap.width && size.height === bitmap.height && file.size <= 4 * 1024 * 1024) { bitmap.close(); return file instanceof File ? file : new File([file], "reference", { type: file.type }); }
  const canvas = document.createElement("canvas");
  canvas.width = size.width; canvas.height = size.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, size.width, size.height);
  bitmap.close();
  const type = file.type === "image/png" ? "image/png" : "image/jpeg";
  const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, type, 0.92));
  if (!blob) throw new Error("Could not prepare the image. Try a different photo.");
  return new File([blob], (file.name || "reference").replace(/\.\w+$/, type === "image/png" ? ".png" : ".jpg"), { type });
}
