import { useEffect, useRef, useState } from "react";
import { Check, Loader2, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { MAX_CHARACTER_IMAGES } from "../../../supabase/functions/_shared/ugc-characters";
import { characterNamingError } from "./character-import-rules";
import { uploadCharacterReference } from "./character-reference-upload";
import { functionError } from "./studio-utils";
import { toast } from "sonner";

export interface UploadedCharacterPhoto { url: string; file?: File }
export default function NameUploadedCharactersDialog({ photos, onClose, onSaved }: { photos: UploadedCharacterPhoto[]; onClose: () => void; onSaved: (id: string, first: boolean) => void }) {
  const { user } = useAuth();
  const [remaining, setRemaining] = useState<UploadedCharacterPhoto[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const saved = useRef(0);
  useEffect(() => { setRemaining(photos); setSelected(photos[0] ? [photos[0].url] : []); setName(""); setError(""); saved.current = 0; }, [photos]);
  function choose(url: string, checked: boolean) {
    if (checked && selected.length >= MAX_CHARACTER_IMAGES) { setError("Maximum 3 photos per character."); return; }
    setError(""); setSelected(current => checked ? [...current, url] : current.filter(item => item !== url));
  }
  async function save() {
    if (lock.current || !user) return;
    const invalid = characterNamingError(name, selected.length);
    if (invalid) { setError(invalid); return; }
    lock.current = true; setBusy(true); setError("");
    const paths: string[] = [];
    let committed = false;
    try {
      for (const photo of remaining.filter(photo => selected.includes(photo.url))) {
        let blob: Blob;
        if (photo.file) blob = photo.file;
        else {
          const response = await fetch(photo.url, { credentials: "omit" });
          if (!response.ok) throw new Error("Could not load this reference photo. Upload the photo again.");
          blob = await response.blob();
        }
        paths.push((await uploadCharacterReference(blob, user.id)).path);
      }
      const { data, error: saveError } = await supabase.functions.invoke("ugc-studio", { body: { action: "character-save", name: name.trim(), imagePaths: paths } });
      if (saveError || data?.error || !data?.id) throw new Error(await functionError(saveError, data));
      committed = true; onSaved(data.id, saved.current === 0); saved.current += 1;
      toast.success(`${name.trim()} saved to Characters`);
      const next = remaining.filter(photo => !selected.includes(photo.url));
      setRemaining(next); setSelected(next[0] ? [next[0].url] : []); setName("");
      if (!next.length) onClose();
    } catch (e) {
      if (!committed && paths.length) await supabase.storage.from("character-references").remove(paths);
      setError(e instanceof Error ? e.message : "Could not save this character.");
    } finally { setBusy(false); lock.current = false; }
  }
  return <Dialog open={photos.length > 0} onOpenChange={open => { if (!open && !lock.current) onClose(); }}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
    <DialogTitle className="flex items-center gap-2"><UserRound className="h-5 w-5"/>Name your character{remaining.length > 1 ? "s" : ""}</DialogTitle>
    <DialogDescription>1–3 photos of the same person per character · Private to your account</DialogDescription>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="space-y-2"><Label htmlFor="uploaded-character-name">Character name</Label><Input id="uploaded-character-name" autoFocus maxLength={100} value={name} disabled={busy} onChange={event => setName(event.target.value)}/></div>
      <div className="flex items-center justify-between"><Label>Photos for this character</Label><span className="text-xs text-muted-foreground">{selected.length}/3 selected · {remaining.length} remaining</span></div>
      <div className="grid grid-cols-3 gap-3">{remaining.map((photo, index) => <label key={photo.url} className={`relative aspect-[3/4] cursor-pointer overflow-hidden rounded-md border bg-secondary ${selected.includes(photo.url) ? "border-primary" : "border-border"}`}><img src={photo.url} alt={`Uploaded character photo ${index + 1}`} className="h-full w-full object-contain"/><Checkbox aria-label={`Use photo ${index + 1} for this character`} checked={selected.includes(photo.url)} disabled={busy} onCheckedChange={checked => choose(photo.url, checked === true)} className="absolute right-2 top-2 bg-background"/></label>)}</div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Skip remaining</Button><Button type="submit" disabled={busy || !name.trim() || !selected.length}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin"/> : <Check className="mr-2 h-4 w-4"/>}Save character{remaining.length > selected.length ? " & next" : ""}</Button></div>
    </form>
  </DialogContent></Dialog>;
}