import { useEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import SceneImageDownload from "./SceneImageDownload";

export default function SceneImagePreview({ imageUrl, videoUrl, label }: { imageUrl?: string | null; videoUrl?: string | null; label: string }) {
  const [frame, setFrame] = useState<string | null>(null);
  useEffect(() => {
    setFrame(null);
    if (imageUrl || !videoUrl) return;
    let live = true;
    const video = document.createElement("video");
    video.crossOrigin = "anonymous"; video.muted = true; video.preload = "auto";
    video.onloadeddata = () => {
      if (!live || !video.videoWidth) return;
      const canvas = document.createElement("canvas");
      canvas.width = Math.min(video.videoWidth, 640);
      canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
      const context = canvas.getContext("2d");
      if (!context) return;
      try { context.drawImage(video, 0, 0, canvas.width, canvas.height); setFrame(canvas.toDataURL("image/jpeg", 0.85)); } catch { /* The playable clip remains available if frame capture is unavailable. */ }
    };
    video.src = videoUrl;
    return () => { live = false; video.removeAttribute("src"); video.load(); };
  }, [imageUrl, videoUrl]);
  const source = imageUrl || frame;
  return <div className="space-y-2"><div className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-md bg-secondary">{source ? <img src={source} alt={label} className="h-full w-full object-contain"/> : <ImageIcon aria-label={label} className="h-8 w-8 text-muted-foreground"/>}</div><SceneImageDownload url={source} name={label.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}/></div>;
}