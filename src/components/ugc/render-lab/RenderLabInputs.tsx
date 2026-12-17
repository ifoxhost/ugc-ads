import { useEffect, useState } from "react";
import { FolderOpen, Loader2, Music, Upload, Video, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { prepareReferenceImage } from "@/lib/reference-image";
import { IMAGE_MAX_BYTES, MEDIA_MAX_BYTES, opSpec, type RenderOp } from "../../../../supabase/functions/_shared/render-lab-rules";
import type { LabSource } from "./useRenderLab";

interface Props {
  operation: RenderOp; disabled: boolean;
  images: LabSource[]; onImages: (next: LabSource[]) => void;
  video: LabSource | null; onVideo: (next: LabSource | null) => void;
  audio: LabSource | null; onAudio: (next: LabSource | null) => void;
}

export async function imageUpload(original: File): Promise<LabSource> {
  const file = await prepareReferenceImage(original);
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > IMAGE_MAX_BYTES) throw new Error("Use PNG, JPG or WEBP images up to 10 MB.");
  return { kind: "upload", file, preview: URL.createObjectURL(file), label: original.name };
}

function Library({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (s: LabSource) => void }) {
  const { user } = useAuth();
  const [items, setItems] = useState<LabSource[] | null>(null);
  useEffect(() => {
    if (!open || !user) return;
    let live = true;
    (async () => {
      const found: LabSource[] = [];
      const { data: characters } = await supabase.from("ugc_characters").select("id,name,image_paths").eq("user_id", user.id).order("created_at", { ascending: false }).limit(30);
      for (const c of characters || []) {
        const { data: signed } = await supabase.storage.from("character-references").createSignedUrls(c.image_paths, 3600);
        (signed || []).forEach((s, index) => { if (s.signedUrl) found.push({ kind: "character", characterId: c.id, index, preview: s.signedUrl, label: `${c.name} · photo ${index + 1}` }); });
      }
      const { data: products } = await supabase.storage.from("product-images").list(user.id, { limit: 60, sortBy: { column: "created_at", order: "desc" } });
      for (const f of products || []) {
        if (!/\.(png|jpe?g|webp)$/i.test(f.name)) continue;
        const path = `${user.id}/${f.name}`;
        found.push({ kind: "owned", bucket: "product-images", path, preview: supabase.storage.from("product-images").getPublicUrl(path).data.publicUrl, label: "Product photo" });
      }
      if (live) setItems(found);
    })().catch(() => { if (live) setItems([]); });
    return () => { live = false; };
  }, [open, user]);
  return <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
    <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
      <DialogHeader><DialogTitle>Your saved photos</DialogTitle><DialogDescription>Private character photos and product photos you uploaded to this studio.</DialogDescription></DialogHeader>
      {items === null ? <p className="flex items-center text-sm text-muted-foreground"><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading…</p> : !items.length ? <p className="text-sm text-muted-foreground">No saved character or product photos yet. Upload a file instead.</p> :
        <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">{items.map((item, i) => <button key={i} type="button" className="overflow-hidden rounded-lg border border-border text-left transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { onPick(item); onClose(); }}>
          <img src={item.preview} alt={item.label} className="aspect-square w-full object-cover" /><span className="block truncate px-2 py-1 text-xs text-muted-foreground">{item.label}</span></button>)}</div>}
    </DialogContent>
  </Dialog>;
}

export default function RenderLabInputs({ operation, disabled, images, onImages, video, onVideo, audio, onAudio }: Props) {
  const op = opSpec(operation);
  const [library, setLibrary] = useState(false);
  const [working, setWorking] = useState(false);
  async function addImages(files: FileList | null) {
    if (!files) return;
    setWorking(true);
    try {
      const added: LabSource[] = [];
      for (const file of Array.from(files).slice(0, op.maxImages - images.length)) added.push(await imageUpload(file));
      onImages([...images, ...added]);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not add that image."); } finally { setWorking(false); }
  }
  function addMedia(kind: "video" | "audio", file?: File) {
    if (!file) return;
    const okType = kind === "video" ? file.type === "video/mp4" || /\.mp4$/i.test(file.name) : /\.(mp3|wav)$/i.test(file.name);
    if (!okType || file.size > MEDIA_MAX_BYTES) { toast.error(kind === "video" ? "Use an MP4 up to 45 MB." : "Use an MP3 or WAV up to 45 MB."); return; }
    const source: LabSource = { kind: "upload", file, preview: URL.createObjectURL(file), label: file.name };
    if (kind === "video") onVideo(source); else onAudio(source);
  }
  if (!op.maxImages && !op.video && !op.audio) return null;
  return <div className="space-y-4">
    {op.maxImages > 0 && <div className="space-y-2">
      <div className="flex items-center justify-between gap-2"><Label>{op.imageLabel}</Label><span className="text-xs text-muted-foreground">{images.length}/{op.maxImages}</span></div>
      <div className="grid grid-cols-3 gap-2">
        {images.map((image, i) => <div key={image.preview} className="relative aspect-square overflow-hidden rounded-lg border border-border bg-secondary/20">
          <img src={image.preview} alt={`Input image ${i + 1}: ${image.label}`} className="h-full w-full object-cover" />
          <Button aria-label={`Remove input image ${i + 1}`} variant="secondary" size="icon" className="absolute right-1 top-1 h-7 w-7" disabled={disabled} onClick={() => onImages(images.filter((_, n) => n !== i))}><X className="h-3 w-3" /></Button>
        </div>)}
        {images.length < op.maxImages && <label className="relative flex aspect-square cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-border bg-secondary/20 text-center">
          {working ? <Loader2 className="h-5 w-5 animate-spin text-primary" /> : <Upload className="mb-1 h-5 w-5 text-primary" />}<span className="text-xs">Upload</span>
          <input aria-label="Upload input images" type="file" accept="image/png,image/jpeg,image/webp" multiple={op.maxImages > 1} disabled={disabled || working} className="absolute inset-0 cursor-pointer opacity-0" onChange={e => { void addImages(e.target.files); e.target.value = ""; }} />
        </label>}
      </div>
      <div className="flex flex-wrap items-center gap-2"><Button type="button" variant="outline" size="sm" disabled={disabled || images.length >= op.maxImages} onClick={() => setLibrary(true)}><FolderOpen className="mr-2 h-4 w-4" />Use saved photos</Button><span className="text-xs text-muted-foreground">PNG, JPG, WEBP · 10 MB each</span></div>
    </div>}
    {op.video && <div className="space-y-2"><Label>Source clip (MP4)</Label>
      {video ? <div className="space-y-2"><video src={video.preview} controls playsInline aria-label="Source clip preview" className="max-h-56 w-full rounded-lg border border-border bg-secondary" /><div className="flex items-center justify-between gap-2"><span className="min-w-0 truncate text-xs text-muted-foreground">{video.label}</span><Button variant="ghost" size="sm" disabled={disabled} onClick={() => onVideo(null)}><X className="mr-1 h-3 w-3" />Remove</Button></div></div> :
        <label className="relative flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-secondary/20 p-4 text-sm"><Video className="h-4 w-4 text-primary" />Upload MP4 · up to 45 MB
          <input aria-label="Upload source clip" type="file" accept="video/mp4" disabled={disabled} className="absolute inset-0 cursor-pointer opacity-0" onChange={e => { addMedia("video", e.target.files?.[0]); e.target.value = ""; }} /></label>}
    </div>}
    {op.audio && <div className="space-y-2"><Label>Voiceover (MP3 or WAV)</Label>
      {audio ? <div className="space-y-2"><audio src={audio.preview} controls aria-label="Voiceover preview" className="w-full" /><div className="flex items-center justify-between gap-2"><span className="min-w-0 truncate text-xs text-muted-foreground">{audio.label}</span><Button variant="ghost" size="sm" disabled={disabled} onClick={() => onAudio(null)}><X className="mr-1 h-3 w-3" />Remove</Button></div></div> :
        <label className="relative flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-secondary/20 p-4 text-sm"><Music className="h-4 w-4 text-primary" />Upload voiceover · up to 45 MB
          <input aria-label="Upload voiceover" type="file" accept="audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav" disabled={disabled} className="absolute inset-0 cursor-pointer opacity-0" onChange={e => { addMedia("audio", e.target.files?.[0]); e.target.value = ""; }} /></label>}
    </div>}
    <Library open={library} onClose={() => setLibrary(false)} onPick={source => { if (images.length < op.maxImages) onImages([...images, source]); }} />
  </div>;
}
