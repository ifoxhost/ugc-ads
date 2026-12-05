import { useEffect, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { downloadBlob } from "./studio-utils";

export default function SceneImageDownload({ url, name }: { url?: string | null; name: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setFile(null); setError("");
    if (!url) return;
    const controller = new AbortController();
    void fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error("Image download unavailable.");
      const blob = await response.blob();
      if (!blob.size || !blob.type.startsWith("image/")) throw new Error("Image download unavailable.");
      const extension = blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png";
      if (!controller.signal.aborted) setFile(new File([blob], `${name}.${extension}`, { type: blob.type }));
    }).catch(() => { if (!controller.signal.aborted) setError("Could not prepare image download. Refresh to retry."); });
    return () => controller.abort();
  }, [url, name]);
  async function download() {
    if (!file) return;
    if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: file.name }); return; }
      catch (e) { if (e instanceof DOMException && e.name === "AbortError") return; }
    }
    downloadBlob(file, file.name);
  }
  return <div className="space-y-1"><Button variant="outline" disabled={!file} title={!url ? "Generate or replace the scene image first" : undefined} onClick={() => void download()}>{url && !file && !error ? <Loader2 className="mr-2 h-4 w-4 animate-spin"/> : <Download className="mr-2 h-4 w-4"/>}Download image</Button>{error && <p role="alert" className="text-xs text-destructive">{error}</p>}</div>;
}