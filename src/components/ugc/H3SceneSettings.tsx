import { useEffect, useState } from "react";
import { Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import H3LoraPanel from "./H3LoraPanel";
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
    <H3LoraPanel catalog={catalog} selected={selected} disabled={disabled} loading={loading} error={error} onChange={loras => onChange({ loras })} onRefresh={() => setRefresh(n => n + 1)}/>
  </div>;
}