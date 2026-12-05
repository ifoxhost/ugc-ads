export async function captureLastFrame(url: string): Promise<Blob> {
  const response = await fetch(url, { credentials: "omit" });
  if (!response.ok) throw new Error(`Could not load the previous clip (${response.status}).`);
  const local = URL.createObjectURL(await response.blob());
  const video = document.createElement("video");
  video.preload = "auto";
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("Could not read the clip's final frame."));
      video.src = local;
    });
    if (!Number.isFinite(video.duration) || !video.videoWidth) throw new Error("The clip is not ready for frame capture.");
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(new Error("Could not seek to the clip's final frame."));
      video.currentTime = Math.max(0, video.duration - 1 / 24);
    });
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Frame capture is not supported in this browser.");
    context.drawImage(video, 0, 0);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Could not capture the last frame.")), "image/png"));
  } finally {
    video.removeAttribute("src"); video.load(); URL.revokeObjectURL(local);
  }
}