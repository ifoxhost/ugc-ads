import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { imageVideoDraft } from "./image-video-draft";
import type { ImageResult } from "./image-result-rules";

export default function ImageVideoDialog({ image, onClose }: { image: ImageResult; onClose: () => void }) {
  const navigate = useNavigate();
  const [prompt, setPrompt] = useState(image.prompt || "");
  function continueToVideo() {
    const draft = imageVideoDraft(image, prompt);
    if (!draft) return;
    navigate("/create?wizard=film", { state: { draft } });
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader><DialogTitle className="flex items-center gap-2"><Video className="h-5 w-5 text-primary" />Make Video</DialogTitle></DialogHeader>
      <img src={image.url} alt="Video reference" className="h-48 w-full rounded-lg bg-secondary/30 object-contain" />
      <div className="space-y-2"><Label htmlFor="image-video-prompt">Video prompt</Label>
        <Textarea id="image-video-prompt" rows={5} maxLength={2000} value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="Describe movement, action, camera and dialogue…" />
        {prompt.length > 2000 && <p role="alert" className="text-sm text-destructive">Shorten the video prompt to 2,000 characters before continuing.</p>}
      </div>
      <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={!image.url || !prompt.trim() || prompt.length > 2000} onClick={continueToVideo}><Video className="mr-2 h-4 w-4" />Continue to video planner</Button></div>
    </DialogContent>
  </Dialog>;
}