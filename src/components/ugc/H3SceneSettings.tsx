import { useEffect, useState } from "react";
import { RefreshCw, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Slider } from "@/components/ui/slider";
import { supabase } from "@/integrations/supabase/client";
import { functionError } from "./studio-utils";
import type { H3Lora, H3SceneSettings as Settings } from "../../../supabase/functions/_shared/h3-scene-rules";

export default function H3SceneSettings({ value, onChange, onVideo, disabled }: { value: Settings; onChange: (patch: Settings) => void; onVideo: (file: File) => void; disabled: boolean }) {
  const [catalog, setCatalog] = useState<H3Lora[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const mode = value.videoMode || "first-frame";
  const selected = value.loras || [];
  useEffect(() => {
    let active = true; setLoading(true); setError(""); setCatalog([]);
    void (async () => {
      try {
        const { data, error } = await supabase.functions.invoke("ugc-studio", { body: { action: "h3-loras", mode } });
        if (error || data?.error) throw new Error(await functionError(error, data));
        if (active) setCatalog(data.loras || []);
      } catch (e) { if (active) setError(e instanceof Error ? e.message : "Could not load fine-tunes."); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [mode, refresh]);
  return <div className="space-y-4 border-t border-border pt-4">
    <Label>H3 scene mode</Label>
    <div role="group" aria-label="H3 scene mode" className="grid gap-2 sm:grid-cols-2">
      <Button className="h-auto min-h-10 whitespace-normal" variant={mode === "first-frame" ? "secondary" : "outline"} aria-pressed={mode === "first-frame"} disabled={disabled} onClick={() => onChange({videoMode:"first-frame",loras:[]})}>Image to Video · Exact opening frame</Button>
      <Button className="h-auto min-h-10 whitespace-normal" variant={mode === "references" ? "secondary" : "outline"} aria-pressed={mode === "references"} disabled={disabled} onClick={() => onChange({videoMode:"references",loras:[]})}>Reference to Video · Images / short video</Button>
    </div>
    {mode === "references" && <div className="space-y-2">
      <div className="flex flex-wrap gap-2"><Button variant="outline" asChild disabled={disabled}><label className={disabled ? "pointer-events-none" : "cursor-pointer"}><Upload className="mr-2 h-4 w-4"/>Reference video · &lt;15s<input type="file" className="sr-only" aria-label="Upload H3 reference video" accept="video/mp4" disabled={disabled} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) onVideo(file); }}/></label></Button>{value.referenceVideoUrl && <Button variant="ghost" size="icon" disabled={disabled} aria-label="Remove reference video" title="Remove reference video" onClick={() => onChange({ referenceVideoPath: null, referenceVideoUrl: null, referenceVideoDuration: null })}><X className="h-4 w-4"/></Button>}</div>
      {value.referenceVideoUrl && <video src={value.referenceVideoUrl} controls playsInline preload="metadata" className="aspect-video w-full rounded-md bg-secondary"/>}
    </div>}
    <div className="flex items-center justify-between gap-2"><Label>Popular Community Fine-Tunes · LoRA</Label><Button variant="ghost" size="icon" aria-label="Refresh H3 fine-tunes" title="Refresh H3 fine-tunes" disabled={loading} onClick={() => setRefresh(n => n + 1)}><RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}/></Button></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {loading && <p role="status" className="text-sm text-muted-foreground">Loading fine-tunes…</p>}
    {!loading && !error && !catalog.length && <p className="text-sm text-muted-foreground">No compatible fine-tunes available.</p>}
    {catalog.map(lora => { const chosen = selected.find(l => l.id === lora.id); return <div key={lora.id} className="space-y-3 border-b border-border pb-3">
      <div className="flex items-center gap-2"><Checkbox id={`lora-${lora.id}`} checked={Boolean(chosen)} disabled={disabled || !chosen && selected.length >= 8} onCheckedChange={checked => onChange({ loras: checked ? [...selected, { id: lora.id, strength: lora.default }] : selected.filter(l => l.id !== lora.id) })}/><Label htmlFor={`lora-${lora.id}`} className="min-w-0 break-words">{lora.name}</Label>{chosen && <span className="ml-auto text-sm tabular-nums text-muted-foreground">{chosen.strength.toFixed(1)}</span>}</div>
      {chosen && <Slider aria-label={`${lora.name} strength`} min={lora.min} max={lora.max} step={lora.step} value={[chosen.strength]} disabled={disabled} onValueChange={([strength]) => onChange({ loras: selected.map(l => l.id === lora.id ? { ...l, strength } : l) })}/>}
    </div>; })}
    {selected.filter(l => !catalog.some(c => c.id === l.id)).map(l => <div key={l.id} className="flex items-center justify-between gap-2 text-sm text-destructive"><span>Unavailable fine-tune</span><Button variant="ghost" size="icon" aria-label="Remove unavailable fine-tune" disabled={disabled} onClick={() => onChange({ loras: selected.filter(item => item.id !== l.id) })}><X className="h-4 w-4"/></Button></div>)}
  </div>;
}