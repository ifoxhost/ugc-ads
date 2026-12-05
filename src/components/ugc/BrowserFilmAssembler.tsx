import { useEffect, useRef, useState } from "react";
import { Clapperboard, Download, Loader2, Save, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { supabase } from "@/integrations/supabase/client";
import { downloadBlob, functionError } from "./studio-utils";
import { toast } from "sonner";

export default function BrowserFilmAssembler({ adId, onSaved }: { adId: string; onSaved: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<Blob | null>(null);
  const [preview, setPreview] = useState("");
  const [saved, setSaved] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const lock = useRef(false);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (!result) { setPreview(""); return; } const url = URL.createObjectURL(result); setPreview(url); return () => URL.revokeObjectURL(url); }, [result]);
  async function invoke(action: string, extra: Record<string, unknown> = {}) {
    const { data, error } = await supabase.functions.invoke("ugc-studio", { body: { action, adId, ...extra } });
    if (error || data?.error) throw new Error(await functionError(error, data));
    return data;
  }
  async function join() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(""); setSaved(false);
    const abort = new AbortController(); controller.current = abort;
    try {
      setStage("Checking saved clips…");
      const data = await invoke("film-assembly-info");
      abort.signal.throwIfAborted();
      const { joinFilmClips } = await import("./browser-film-join");
      setResult(await joinFilmClips(data.clips.map((clip: { videoUrl: string }) => clip.videoUrl), abort.signal, setStage));
      setStage("Joined MP4 ready");
    } catch (e) { setError(abort.signal.aborted ? "Joining cancelled. Your saved clips are unchanged." : e instanceof Error ? e.message : "Your browser could not join this film. Try a desktop browser with more available memory."); setStage(""); }
    finally { setBusy(false); lock.current = false; controller.current = null; }
  }
  async function save() {
    if (!result || lock.current) return;
    lock.current = true; setSaving(true); setError("");
    try {
      const upload = await invoke("film-assembly-upload");
      const { error: uploadError } = await supabase.storage.from("ugc-generated").uploadToSignedUrl(upload.path, upload.token, result, { contentType: "video/mp4" });
      if (uploadError) throw new Error("Could not upload the joined film. You can still download it and retry saving.");
      await invoke("film-assembly-complete", { path: upload.path });
      setSaved(true); toast.success("Joined film saved to Library"); await onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save the film."); }
    finally { setSaving(false); lock.current = false; }
  }
  return <>
    <Button variant="outline" onClick={() => { setOpen(true); setError(""); }}><Clapperboard className="mr-2 h-4 w-4"/>Join clips in browser</Button>
    <Dialog open={open} onOpenChange={value => { if (saving) return; if (!value) controller.current?.abort(); setOpen(value); }}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle>Join saved film clips</DialogTitle><DialogDescription>FFmpeg · Original video & audio · No rendering-service charge</DialogDescription></DialogHeader>
      {preview && <video src={preview} controls playsInline className="max-h-[45vh] w-full bg-secondary"/>}
      {stage && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">{busy && <Loader2 className="h-4 w-4 animate-spin"/>}{stage}</p>}
      <p className="text-xs text-muted-foreground">Keep this tab open while joining. Larger films need more memory; desktop browsers work best. Up to 256 MB of source clips.</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">{!result && !busy && <Button onClick={() => void join()}>Join clips</Button>}{busy && <Button variant="outline" onClick={() => controller.current?.abort()}><X className="mr-2 h-4 w-4"/>Cancel</Button>}{result && <><Button variant="outline" onClick={() => downloadBlob(result, `film-${adId}.mp4`)}><Download className="mr-2 h-4 w-4"/>Download MP4</Button><Button disabled={saving || saved} onClick={() => void save()}>{saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin"/> : <Save className="mr-2 h-4 w-4"/>}{saving ? "Saving…" : saved ? "Saved to Library" : "Save to Library"}</Button></>}</div>
    </DialogContent></Dialog>
  </>;
}