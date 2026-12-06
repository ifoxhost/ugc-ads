export type ImageResult = { id: string; status: string; url?: string; error?: string; stage?: string; ratio: string; prompt?: string };
export function imagePending(result: ImageResult) {
  return ["processing", "queued", "pending", "finalizing"].includes(result.status);
}
export function imageStatusUpdate(result: ImageResult, update: { status?: string; generatedImageUrl?: string; error?: string; stage?: string }): ImageResult {
  const status = update.status || result.status;
  return { ...result, status, url: update.generatedImageUrl || result.url,
    error: update.error || undefined,
    stage: update.stage || (status === "completed" ? "Ready" : status === "finalizing" ? "Saving image" : result.stage) };
}