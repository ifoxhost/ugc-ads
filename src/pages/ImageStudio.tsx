import { useEffect, useState } from "react";
import { prepareReferenceImage } from "@/lib/reference-image";
import { Copy, Download, ImageIcon, Loader2, RefreshCw, Upload, Video, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { downloadAsset, functionError } from "@/components/ugc/studio-utils";
import { useImageStudioResults } from "@/hooks/useImageStudioResults";
import { imagePending, type ImageResult } from "@/components/ugc/image-result-rules";
import ImageVideoDialog from "@/components/ugc/ImageVideoDialog";
import { useRenderProvider } from "@/hooks/useRenderProvider";

const RATIOS = ["1:1", "4:5", "9:16", "16:9"] as const;
const STYLES = [["cinematic", "Cinematic realism"], ["lifestyle", "Lifestyle"], ["studio", "Studio"], ["editorial", "Editorial"]] as const;
const QUALITIES = [["full", "Full (scene default)"], ["draft", "Draft (half size)"]] as const;
const MODELS = [["flux-3-klein", "FLUX 3 Klein", "Regular Spark · up to 6 references"], ["krea-identity-edit", "Krea Identity Edit", "Regular Spark · keeps exact likeness · up to 2 references"], ["qwen-image-edit", "Qwen Image Edit", "Regular Spark · keeps faces while editing · up to 3 references"], ["seedream", "Seedream 5.5 Uncensored", "Premium Spark only"]] as const;
const DEFAULTS = { style: "cinematic", quality: "full", ratio: "9:16" } as const;

export default function ImageStudio() {
  const { user } = useAuth();
  const provider = useRenderProvider();
  const runpod = provider.runpod;
  const maxRefs = runpod ? provider.maxReferences : 6;
  const [refs, setRefs] = useState<string[]>([]);
  const [prompt, setPrompt] = useState("");
  const [count, setCount] = useState(4);
  const [ratio, setRatio] = useState<(typeof RATIOS)[number]>(DEFAULTS.ratio);
  const [style, setStyle] = useState<string>(DEFAULTS.style);
  const [quality, setQuality] = useState<string>(DEFAULTS.quality);
  const [model, setModel] = useState<string>("flux-3-klein");
  const [spark, setSpark] = useState<{ premium: number; spark: number } | null>(null);
  useEffect(() => { if (provider.loading || runpod) return; supabase.functions.invoke("ugc-studio", { body: { action: "wan3-access" } }).then(({ data }) => { if (typeof data?.premium === "number") setSpark({ premium: data.premium, spark: data.spark }); }); }, [provider.loading, runpod]);
  const noPremium = !runpod && spark !== null && spark.premium <= 0;
  useEffect(() => { if (runpod && ratio === "4:5") setRatio(DEFAULTS.ratio); }, [runpod, ratio]);
  useEffect(() => { if (noPremium && model === "seedream") setModel("flux-3-klein"); }, [noPremium, model]);
  const tooManyRefs = runpod ? refs.length > maxRefs : ((model === "krea-identity-edit" && refs.length > 2) || (model === "qwen-image-edit" && refs.length > 3));
  const [consent, setConsent] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const { results, loading, error: resultsError, refresh } = useImageStudioResults(user?.id);
  const [brokenImages, setBrokenImages] = useState<Set<string>>(new Set());
  const [videoImage, setVideoImage] = useState<ImageResult | null>(null);

  async function copyPrompt(value: string) {
    try { await navigator.clipboard.writeText(value); toast.success("Prompt copied"); }
    catch { toast.error("Could not copy the prompt. Select the text to copy it."); }
  }
  function reusePrompt(value: string) {
    setPrompt(value);
    document.getElementById("ref-prompt")?.focus();
  }

  async function upload(files: FileList | null) {
    if (!files || !user) return;
    setUploading(true);
    try {
      const added: string[] = [];
      for (const original of Array.from(files).slice(0, Math.max(0, maxRefs - refs.length))) {
        const file = await prepareReferenceImage(original);
        if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) throw new Error("Use PNG, JPG or WEBP images up to 10 MB.");
        const path = `${user.id}/${crypto.randomUUID()}.${file.type.split("/")[1]}`;
        const { error } = await supabase.storage.from("product-images").upload(path, file);
        if (error) throw error;
        added.push(supabase.storage.from("product-images").getPublicUrl(path).data.publicUrl);
      }
      setRefs(r => [...r, ...added]);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Upload failed"); } finally { setUploading(false); }
  }

  async function generate() {
    setBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke("ugc-studio", { body: { action: "ref-image", prompt, references: refs, count, aspectRatio: ratio, style, quality, model, consent } });
      if (error || data?.error) { if (!data?.adIds?.length) throw new Error(await functionError(error, data)); toast.error(data.error); }
      const ids: string[] = data.adIds || [];
      refresh();
      if (ids.length) toast.info(`${ids.length} image${ids.length > 1 ? "s" : ""} generating`);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Could not start"); } finally { setBusy(false); }
  }

  return <div className="mx-auto max-w-6xl px-4 py-8 sm:px-8">
    <p className="mb-2 text-xs font-semibold text-primary">REFERENCE TO IMAGE</p>
    <h1 className="mb-8 text-3xl">Image studio</h1>
    <div className="grid gap-8 lg:grid-cols-[380px_1fr]">
      <section className="space-y-6">
        <div className="space-y-3">
          <Label>Reference images</Label>
          <div className="grid grid-cols-3 gap-3">
            {refs.map((url, i) => <div key={url} className="relative aspect-square overflow-hidden rounded-lg border border-border">
              <img src={url} alt={`Reference ${i + 1}`} className="h-full w-full object-cover" />
              <Button aria-label={`Remove reference ${i + 1}`} variant="secondary" size="icon" className="absolute right-1 top-1 h-7 w-7" onClick={() => setRefs(r => r.filter((_, n) => n !== i))}><X className="h-3 w-3" /></Button>
            </div>)}
            {refs.length < maxRefs && <label className="relative flex aspect-square cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-border bg-secondary/20">
              <Upload className="mb-2 h-5 w-5 text-primary" /><span className="text-xs">{uploading ? "Uploading…" : "Add images"}</span>
              <input aria-label="Upload reference images" type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={uploading} className="absolute inset-0 cursor-pointer opacity-0" onChange={e => { void upload(e.target.files); e.target.value = ""; }} />
            </label>}
          </div>
          <p className="text-xs text-muted-foreground">Up to {maxRefs} images · PNG, JPG, WEBP · 10 MB each</p>{runpod && refs.length > maxRefs && <p role="alert" className="text-xs text-destructive">Images now use up to {maxRefs} references. Remove {refs.length - maxRefs} to continue.</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="ref-prompt">Prompt</Label>
          <Textarea id="ref-prompt" rows={5} maxLength={4000} placeholder="Describe the new image: pose, setting, lighting, framing…" value={prompt} onChange={e => setPrompt(e.target.value)} />
        </div>
        <div className="space-y-2">
          <Label>Number of results</Label>
          <div className="flex gap-2">{[1, 2, 3, 4].map(n => <Button key={n} type="button" variant={count === n ? "default" : "outline"} aria-pressed={count === n} onClick={() => setCount(n)} className="w-12">{n}</Button>)}</div>
        </div>
        <fieldset className="space-y-4 rounded-lg border border-border p-4" aria-label="Image settings">
          <div className="flex items-center justify-between"><legend className="text-sm font-semibold">Settings</legend>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setStyle(DEFAULTS.style); setQuality(DEFAULTS.quality); setRatio(DEFAULTS.ratio); }}>Reset to scene defaults</Button></div>
          {!runpod && <div className="space-y-2"><Label>Image model</Label>
            <div className="flex flex-wrap gap-2">{MODELS.map(([v, l]) => <Button key={v} type="button" size="sm" variant={model === v ? "default" : "outline"} aria-pressed={model === v} disabled={v === "seedream" && noPremium} title={v === "seedream" && noPremium ? "Needs Premium Spark — your Sogni account has none" : undefined} onClick={() => setModel(v)}>{l}</Button>)}</div>
            <p className="text-xs text-muted-foreground">{MODELS.find(m => m[0] === model)?.[2]}</p>
            {spark && <p className={`text-xs ${spark.spark < 20 ? "text-destructive" : "text-muted-foreground"}`}>Sogni balance: {Math.floor(spark.spark).toLocaleString()} Spark · {Math.floor(spark.premium).toLocaleString()} Premium Spark{noPremium ? " — Seedream is unavailable until Premium Spark is added." : ""}{spark.spark < 20 ? " Spark is running low, so images may fail." : ""}</p>}
            {tooManyRefs && <p className="text-xs text-destructive">{model === "qwen-image-edit" ? "Qwen Image Edit uses at most 3" : "Krea Identity Edit uses at most 2"} references — remove some or pick another model.</p>}</div>}
          <div className="space-y-2"><Label>Style</Label>
            <div className="flex flex-wrap gap-2">{STYLES.map(([v, l]) => <Button key={v} type="button" size="sm" variant={style === v ? "default" : "outline"} aria-pressed={style === v} onClick={() => setStyle(v)}>{l}</Button>)}</div></div>
          {!runpod && <div className="space-y-2"><Label>Quality</Label>
            <div className="flex flex-wrap gap-2">{QUALITIES.map(([v, l]) => <Button key={v} type="button" size="sm" variant={quality === v ? "default" : "outline"} aria-pressed={quality === v} onClick={() => setQuality(v)}>{l}</Button>)}</div></div>}
          <div className="space-y-2"><Label>Aspect ratio</Label>
            <div className="flex flex-wrap gap-2">{RATIOS.filter(r => !runpod || r !== "4:5").map(r => <Button key={r} type="button" size="sm" variant={ratio === r ? "default" : "outline"} aria-pressed={ratio === r} onClick={() => setRatio(r)}>{r}</Button>)}</div></div>
        </fieldset>
        <label className="flex items-start gap-3 text-sm"><Checkbox checked={consent} onCheckedChange={v => setConsent(v === true)} aria-label="Likeness permission" className="mt-0.5" /><span>I am 18 or older and have permission to use the people shown in these references.</span></label>
        <Button className="w-full" disabled={busy || uploading || provider.loading || tooManyRefs || !refs.length || !prompt.trim() || !consent} onClick={() => void generate()}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ImageIcon className="mr-2 h-4 w-4" />}Generate {count} image{count > 1 ? "s" : ""}
        </Button>
        <p className="text-xs text-muted-foreground">1 credit per finished image.{runpod ? " The render worker can take a few minutes to start when it has been idle." : ""}</p>
      </section>
      <section aria-label="Results">
        <div className="mb-4 flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">Results</h2><Button variant="outline" size="sm" onClick={() => { setBrokenImages(new Set()); refresh(); }}><RefreshCw className="mr-2 h-4 w-4" />Refresh status</Button></div>
        {resultsError && <p role="alert" className="mb-4 text-sm text-destructive">{resultsError}</p>}
        {results.length === 0 ? <div className="flex min-h-64 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">{loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading images…</> : "Your results appear here"}</div> :
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">{results.map((r, i) => <figure key={r.id} className="min-w-0 overflow-hidden rounded-lg border border-border bg-card">
            <div className="flex items-center justify-center bg-secondary/30" style={{ aspectRatio: r.ratio.replace(":", "/") }}>
              {imagePending(r) ? <div role="status" className="flex min-w-0 flex-col items-center gap-3 p-3 text-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /><p className="text-xs text-muted-foreground">{r.stage || "Queued"}</p>{r.error && <p className="break-words text-xs text-destructive">{r.error}</p>}</div> : r.status === "failed" ? <p role="alert" className="break-words p-4 text-center text-xs text-destructive">{r.error || "Failed"}</p> : r.url && !brokenImages.has(r.id) ? <img src={r.url} alt={`Result ${i + 1}`} className="h-full w-full object-contain" onError={() => setBrokenImages(current => new Set(current).add(r.id))} /> : <p className="p-4 text-center text-xs text-destructive">Image preview unavailable. Refresh to fetch it again.</p>}
            </div>
            <figcaption className="space-y-3 p-3">
              {r.prompt && <div className="space-y-2"><p className="text-xs font-semibold text-muted-foreground">Prompt</p><p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-sm">{r.prompt}</p>
                <div className="flex flex-wrap gap-2"><Button variant="ghost" size="sm" onClick={() => { if (r.prompt) void copyPrompt(r.prompt); }}><Copy className="mr-2 h-4 w-4" />Copy prompt</Button><Button variant="ghost" size="sm" onClick={() => { if (r.prompt) reusePrompt(r.prompt); }}><RefreshCw className="mr-2 h-4 w-4" />Reuse prompt</Button></div>
              </div>}
              {r.status === "completed" && r.url && <><p className="text-xs text-muted-foreground">Ready</p><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" className="flex-1" onClick={() => { if (r.url) void downloadAsset(r.url, `image-${r.id}.${r.url.split(".").pop()?.split("?")[0] || "png"}`); }}><Download className="mr-2 h-4 w-4" />Download</Button><Button size="sm" className="flex-1" onClick={() => setVideoImage(r)}><Video className="mr-2 h-4 w-4" />Make Video</Button></div></>}
            </figcaption>
          </figure>)}</div>}
      </section>
    </div>
    {videoImage && <ImageVideoDialog key={videoImage.id} image={videoImage} onClose={() => setVideoImage(null)} />}
  </div>;
}
