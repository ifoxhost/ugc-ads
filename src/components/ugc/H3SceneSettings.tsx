import { useEffect, useState } from "react";
import { Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import H3LoraPanel from "./H3LoraPanel";
import { supabase } from "@/integrations/supabase/client";
import { functionError } from "./studio-utils";
import { WAN3_RESOLUTIONS, WAN3_SPARK_PER_SECOND, wan3SparkCost } from "../../../supabase/functions/_shared/wan3-scene-rules";
import { useRenderProvider } from "@/hooks/useRenderProvider";
import type { H3Lora, H3SceneSettings as Settings } from "../../../supabase/functions/_shared/h3-scene-rules";

type Balances = { premium: number; spark: number };

export default function H3SceneSettings({ value, onChange, onVideo, disabled, duration = 15 }: { value: Settings; onChange: (patch: Settings) => void; onVideo: (file: File) => void; disabled: boolean; duration?: number }) {
  const provider = useRenderProvider();
  const [catalog, setCatalog] = useState<H3Lora[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [balances, setBalances] = useState<Balances | null>(null);
  const engine = value.videoEngine || "h3";
  const mode = value.videoMode || "first-frame";
  const selected = value.loras || [];
  const resolution = WAN3_RESOLUTIONS.includes(Number(value.wan3Resolution) as (typeof WAN3_RESOLUTIONS)[number]) ? Number(value.wan3Resolution) as (typeof WAN3_RESOLUTIONS)[number] : 720;
  // Community fine-tunes are an H3-only control, so the catalog is fetched for that engine alone.
  useEffect(() => {
    if (provider.loading || provider.runpod || engine !== "h3") { setCatalog([]); setLoading(false); setError(""); return; }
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
  }, [mode, refresh, engine, provider.loading, provider.runpod]);
  useEffect(() => {
    if (provider.loading || provider.runpod || engine !== "wan3") return;
    let active = true;
    void (async () => {
      try {
        const { data, error } = await supabase.functions.invoke("ugc-studio", { body: { action: "wan3-access" } });
        if (error || data?.error) throw new Error(await functionError(error, data));
        if (active) setBalances({ premium: Number(data.premium) || 0, spark: Number(data.spark) || 0 });
      } catch { if (active) setBalances(null); }
    })();
    return () => { active = false; };
  }, [engine, provider.loading, provider.runpod]);
  const clipSeconds = Math.max(2, Math.min(30, Math.floor(Number(duration) || 15)));
  const referenceSeconds = mode === "references" && value.referenceVideoDuration ? Number(value.referenceVideoDuration) : 0;
  const clipSpark = wan3SparkCost(resolution, clipSeconds);
  const referenceSpark = referenceSeconds ? wan3SparkCost(resolution, 0, referenceSeconds) : 0;
  if (provider.loading) return null;
  if (provider.runpod) {
    const parts = Math.ceil(clipSeconds / provider.partSeconds);
    return <div className="space-y-4 border-t border-border pt-4">
      <Label>Scene start</Label>
      <div role="group" aria-label="Scene start" className="grid gap-2 sm:grid-cols-2">
        <Button className="h-auto min-h-10 whitespace-normal" variant={mode === "first-frame" ? "secondary" : "outline"} aria-pressed={mode === "first-frame"} disabled={disabled} onClick={() => onChange({ videoMode: "first-frame" })}>Exact opening frame</Button>
        <Button className="h-auto min-h-10 whitespace-normal" variant={mode === "references" ? "secondary" : "outline"} aria-pressed={mode === "references"} disabled={disabled} onClick={() => onChange({ videoMode: "references" })}>Opening frame + reference photos</Button>
      </div>
      <p className="text-xs text-muted-foreground">{parts > 1 ? `This ${clipSeconds}-second scene renders as ${parts} parts of up to ${provider.partSeconds} seconds. Each part continues from the last frame of the one before, then they are joined into one clip. The scene still uses 1 credit.` : "This scene renders as one shot."}{mode === "references" ? ` Up to ${provider.maxReferences} photos are used: the opening frame first, then your character and uploaded photos.` : ""}</p>
      {value.referenceVideoUrl && <div className="space-y-2"><p className="text-xs text-destructive">Reference videos are not supported by the current renderer. Remove it before rendering this scene.</p><Button variant="outline" size="sm" disabled={disabled} onClick={() => onChange({ referenceVideoPath: null, referenceVideoUrl: null, referenceVideoDuration: null })}><X className="mr-2 h-4 w-4"/>Remove reference video</Button></div>}
      {!provider.joining && parts > 1 && <p role="alert" className="text-xs text-destructive">Joining parts needs the connected Cloudinary account, so scenes longer than {provider.partSeconds} seconds cannot render yet.</p>}
    </div>;
  }
  return <div className="space-y-4 border-t border-border pt-4">
    <Label>Scene video model</Label>
    <div role="group" aria-label="Scene video model" className="grid gap-2 sm:grid-cols-2">
      <Button className="h-auto min-h-10 whitespace-normal" variant={engine === "h3" ? "secondary" : "outline"} aria-pressed={engine === "h3"} disabled={disabled} onClick={() => onChange({ videoEngine: "h3", loras: [] })}>MiniMax H3 · subscription Spark</Button>
      <Button className="h-auto min-h-10 whitespace-normal" variant={engine === "wan3" ? "secondary" : "outline"} aria-pressed={engine === "wan3"} disabled={disabled} onClick={() => onChange({ videoEngine: "wan3", loras: [] })}>WAN 3 Uncensored · Premium Spark</Button>
    </div>
    <Label>H3 scene mode</Label>
    <div role="group" aria-label="H3 scene mode" className="grid gap-2 sm:grid-cols-2">
      <Button className="h-auto min-h-10 whitespace-normal" variant={mode === "first-frame" ? "secondary" : "outline"} aria-pressed={mode === "first-frame"} disabled={disabled} onClick={() => onChange({videoMode:"first-frame",loras:[]})}>Image to Video · Exact opening frame</Button>
      <Button className="h-auto min-h-10 whitespace-normal" variant={mode === "references" ? "secondary" : "outline"} aria-pressed={mode === "references"} disabled={disabled} onClick={() => onChange({videoMode:"references",loras:[]})}>Reference to Video · Images / short video</Button>
    </div>
    {mode === "references" && <div className="space-y-2">
      <div className="flex flex-wrap gap-2"><Button variant="outline" asChild disabled={disabled}><label className={disabled ? "pointer-events-none" : "cursor-pointer"}><Upload className="mr-2 h-4 w-4"/>Reference video · &lt;15s<input type="file" className="sr-only" aria-label="Upload H3 reference video" accept="video/mp4" disabled={disabled} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; if (file) onVideo(file); }}/></label></Button>{value.referenceVideoUrl && <Button variant="ghost" size="icon" disabled={disabled} aria-label="Remove reference video" title="Remove reference video" onClick={() => onChange({ referenceVideoPath: null, referenceVideoUrl: null, referenceVideoDuration: null })}><X className="h-4 w-4"/></Button>}</div>
      {value.referenceVideoUrl && <video src={value.referenceVideoUrl} controls playsInline preload="metadata" className="aspect-video w-full rounded-md bg-secondary"/>}
    </div>}
    {engine === "wan3" && <div className="space-y-2">
      <Label>WAN 3 output size</Label>
      <Select value={String(resolution)} onValueChange={next => onChange({ wan3Resolution: Number(next) })} disabled={disabled}>
        <SelectTrigger aria-label="WAN 3 output size"><SelectValue /></SelectTrigger>
        <SelectContent>{WAN3_RESOLUTIONS.map(size => <SelectItem key={size} value={String(size)}>{size}p · {WAN3_SPARK_PER_SECOND[size]} Spark per second</SelectItem>)}</SelectContent>
      </Select>
      <p className="text-xs text-muted-foreground">
        {balances ? `The connected Sogni account holds ${balances.premium} Premium Spark. ` : ""}WAN 3 Uncensored bills Premium Spark only, so an Unlimited plan does not cover it. This scene's {clipSeconds}-second clip is about {clipSpark} Spark{referenceSpark ? `, plus ${referenceSpark} Spark for its video reference` : ""}.
      </p>
    </div>}
    {engine === "h3" && <H3LoraPanel catalog={catalog} selected={selected} disabled={disabled} loading={loading} error={error} onChange={loras => onChange({ loras })} onRefresh={() => setRefresh(n => n + 1)}/>}
  </div>;
}
