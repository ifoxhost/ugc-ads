import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Activity, AlertTriangle, FlaskConical, Loader2, Lock, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import NotFound from "./NotFound";
import RenderLabInputs from "@/components/ugc/render-lab/RenderLabInputs";
import RenderLabHistory, { JobMedia, STATUS_LABEL } from "@/components/ugc/render-lab/RenderLabHistory";
import { labCall, useRenderLabAccess, useRenderLabHistory, type LabHandoff, type LabJob, type LabSource } from "@/components/ugc/render-lab/useRenderLab";
import { OFFSET_MAX, PROMPT_MAX, RENDER_ASPECTS, RENDER_BUCKET, RENDER_OPS, RENDER_OP_IDS, SEED_MAX, isInFlight, labAspect, opSpec, ownedPublicObject, renderSpecError, type RenderOp } from "../../supabase/functions/_shared/render-lab-rules";

const whole = (value: string, max: number) => Math.min(max, Math.max(0, Math.floor(Number(value) || 0)));
const wire = (s: LabSource) => s.kind === "upload" ? null : s.kind === "character" ? { source: "character", characterId: s.characterId, index: s.index } : s.kind === "owned" ? { source: "owned", bucket: s.bucket, path: s.path } : { source: "render", jobId: s.jobId };
const extOf = (file: File) => file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : file.type === "image/jpeg" ? "jpg" : (file.name.split(".").pop() || "").toLowerCase();

export default function RenderLab() {
  const { allowed, access, loading } = useRenderLabAccess();
  if (loading) return <div className="flex min-h-[60vh] items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;
  if (!allowed || !access) return <NotFound />;
  return <Lab configured={access.configured === true} setup={access.setup || null} storageHost={access.storageHost || ""} hostMatches={access.storageHostMatches !== false} />;
}

function Lab({ configured, setup, storageHost, hostMatches }: { configured: boolean; setup: string | null; storageHost: string; hostMatches: boolean }) {
  const { user } = useAuth();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [operation, setOperation] = useState<RenderOp>("text_video");
  const [prompt, setPrompt] = useState("");
  const [aspect, setAspect] = useState<(typeof RENDER_ASPECTS)[number]>("9:16");
  const [seconds, setSeconds] = useState(3);
  const [useSeed, setUseSeed] = useState(false);
  const [seed, setSeed] = useState(45);
  const [audioStart, setAudioStart] = useState(0);
  const [videoStart, setVideoStart] = useState(0);
  const [images, setImages] = useState<LabSource[]>([]);
  const [video, setVideo] = useState<LabSource | null>(null);
  const [audio, setAudio] = useState<LabSource | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [health, setHealth] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const [skipped, setSkipped] = useState(0);
  const history = useRenderLabHistory(true, user?.id);
  const jobs = useMemo(() => history.data || [], [history.data]);
  const active = jobs.find(j => isInFlight(j.status));
  const selected = jobs.find(j => j.id === selectedId) || active || jobs[0];
  const op = opSpec(operation);
  const refreshHistory = () => queryClient.invalidateQueries({ queryKey: ["render-lab-history", user?.id] });

  // Take over the direction, aspect and references handed in from Create or the scene editor. Nothing is sent.
  const handedOff = useRef(false);
  useEffect(() => {
    const incoming = (location.state as { renderLab?: LabHandoff } | null)?.renderLab;
    if (!incoming || !user || handedOff.current) return;
    handedOff.current = true;
    if (incoming.prompt) setPrompt(incoming.prompt.trim().slice(0, PROMPT_MAX));
    setAspect(labAspect(incoming.aspect));
    const origin = import.meta.env.VITE_SUPABASE_URL as string;
    const refs: LabSource[] = [];
    for (const url of incoming.references || []) { const owned = ownedPublicObject(url, user.id, origin); if (owned && refs.length < 3) refs.push({ kind: "owned", ...owned, preview: url, label: "From your project" }); }
    setSkipped((incoming.references || []).length - refs.length);
    (async () => {
      if (incoming.characterId && refs.length < 3) {
        const { data: character } = await supabase.from("ugc_characters").select("id,name,image_paths").eq("id", incoming.characterId).eq("user_id", user.id).maybeSingle();
        const { data: signed } = character ? await supabase.storage.from("character-references").createSignedUrls(character.image_paths, 3600) : { data: null };
        (signed || []).forEach((s, index) => { if (s.signedUrl && refs.length < 3) refs.push({ kind: "character", characterId: character!.id, index, preview: s.signedUrl, label: `${character!.name} · photo ${index + 1}` }); });
      }
      if (refs.length) { setOperation("reference_video"); setImages(refs); }
    })().catch(() => undefined);
  }, [location.state, user]);

  // Follow an in-flight render, including after a reload. Status checks never send or resend a job.
  useEffect(() => {
    if (!active) { setNote(""); return; }
    let live = true;
    const check = async () => {
      try {
        const { job, note: n } = await labCall<{ job: LabJob; note: string | null }>({ action: "status", requestId: active.id });
        if (!live) return;
        setNote(n || "");
        if (job.status !== active.status) { if (job.status === "completed") toast.success("Render ready"); else if (job.status === "failed") toast.error(job.error || "Render failed"); void refreshHistory(); }
      } catch { if (live) setNote("Could not check the render just now. Trying again shortly."); }
    };
    const first = setTimeout(check, 1500), timer = setInterval(check, 10000);
    return () => { live = false; clearTimeout(first); clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, active?.status]);

  function chooseOperation(next: RenderOp) {
    const spec = opSpec(next);
    setOperation(next); setImages(i => i.slice(0, spec.maxImages));
    if (!spec.video) setVideo(null);
    if (!spec.audio) setAudio(null);
  }
  const hasMedia = images.length > 0 || !!video || !!audio;
  const specError = renderSpecError({ operation, prompt, aspect, seconds: op.format === "png" ? 1 : seconds, seed: useSeed ? seed : 0, audioStart, videoStart, imageCount: images.length, hasVideo: !!video, hasAudio: !!audio, consent: hasMedia ? consent : true });
  const blocked = !configured ? "The render worker is not connected yet." : active ? "A render is already in progress." : specError;

  async function render() {
    if (blocked || busy) return;
    const requestId = crypto.randomUUID();
    setBusy("Staging inputs…");
    let staged = false;
    try {
      const upload = (s: LabSource, extra: Record<string, unknown> = {}) => s.kind === "upload" ? { source: "upload", size: s.file.size, ...extra } : wire(s);
      const prep = await labCall<{ uploads: { name: string; path: string; token: string }[] }>({
        action: "prepare", requestId, operation, prompt: prompt.trim(), aspect, seconds: op.format === "png" ? 1 : seconds, seed: useSeed ? seed : null, audioStart: op.audio ? audioStart : 0, videoStart: op.video ? videoStart : 0, consent: hasMedia ? consent : false,
        images: images.map(s => upload(s, s.kind === "upload" ? { ext: extOf(s.file) } : {})), video: video ? upload(video) : null, audio: audio && audio.kind === "upload" ? upload(audio, { ext: extOf(audio.file) }) : null,
      });
      staged = true;
      for (const target of prep.uploads) {
        const source = target.name.startsWith("image") ? images[Number(target.name[5])] : target.name === "source.mp4" ? video : audio;
        if (!source || source.kind !== "upload") throw new Error("An input went missing. Add it again.");
        setBusy(`Uploading ${target.name.startsWith("image") ? "image" : target.name === "source.mp4" ? "clip" : "voiceover"}…`);
        const { error } = await supabase.storage.from(RENDER_BUCKET).uploadToSignedUrl(target.path, target.token, source.file, { contentType: source.file.type || undefined });
        if (error) throw new Error("An input could not be uploaded. Nothing was sent to the worker.");
      }
      setBusy("Sending to the worker…");
      const { job } = await labCall<{ job: LabJob }>({ action: "submit", requestId });
      setSelectedId(job.id);
      if (job.status === "failed") toast.error(job.error || "The render was not started."); else toast.info(job.status === "unknown" ? "Runpod did not confirm the render. It will be re-checked, not resent." : "Render sent. A cold worker can take several minutes to start.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The render could not be started.");
      if (staged) void labCall({ action: "delete", requestId }).catch(() => undefined);
    } finally { setBusy(""); void refreshHistory(); }
  }
  async function checkWorker() {
    setHealth("Checking…");
    try { const h = await labCall<{ state: string; waiting: number }>({ action: "health" }); setHealth(h.state === "warm" ? `Worker is warm${h.waiting ? ` · ${h.waiting} job${h.waiting > 1 ? "s" : ""} ahead` : ""}` : h.state === "cold" ? "Worker is asleep — expect a long cold start" : "Worker status unavailable"); }
    catch (e) { setHealth(e instanceof Error ? e.message : "Worker status unavailable"); }
  }
  function reuseSettings(job: LabJob) {
    chooseOperation(job.operation); setPrompt(job.prompt); setAspect(labAspect(job.aspect)); setSeconds(job.seconds); setUseSeed(true); setSeed(job.seed); setAudioStart(job.audioStart); setVideoStart(job.videoStart);
    document.getElementById("lab-direction")?.focus(); toast.success("Settings loaded. Add the inputs again before rendering.");
  }
  function useAsSource(job: LabJob, next: RenderOp) {
    if (!job.resultUrl) return;
    const source: LabSource = { kind: "render", jobId: job.id, preview: job.resultUrl, label: `Earlier ${RENDER_OPS[job.operation].label.toLowerCase()}` };
    setOperation(next); setAspect(labAspect(job.aspect)); setConsent(false);
    if (job.format === "png") { setImages([source]); setVideo(null); } else { setVideo(source); setImages([]); }
    if (!opSpec(next).audio) setAudio(null);
    document.getElementById("lab-direction")?.focus();
  }
  async function remove(job: LabJob) {
    if (!window.confirm("Delete this render and its files? This cannot be undone.")) return;
    try { await labCall({ action: "delete", requestId: job.id }); toast.success("Render deleted"); } catch (e) { toast.error(e instanceof Error ? e.message : "Could not delete"); }
    void refreshHistory();
  }

  return <div className="mx-auto max-w-6xl px-4 py-8 sm:px-8">
    <div className="mb-8 flex flex-wrap items-end justify-between gap-3"><div><p className="mb-2 flex items-center gap-2 text-xs font-semibold text-primary"><Lock className="h-3 w-3" />PRIVATE PILOT · OWNER ONLY</p><h1 className="text-3xl">Render lab</h1><p className="mt-2 max-w-xl text-sm text-muted-foreground">Make ad stills and short shots on your private render worker. Results stay private to you and do not use plan credits.</p></div>
      <div className="flex flex-wrap items-center gap-2">{health && <span role="status" className="text-xs text-muted-foreground">{health}</span>}<Button variant="outline" size="sm" disabled={!configured} onClick={() => void checkWorker()}><Activity className="mr-2 h-4 w-4" />Check worker</Button></div></div>
    {!configured && <div role="alert" className="mb-6 flex gap-3 rounded-lg border border-border bg-secondary/30 p-4 text-sm"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><div><p className="font-medium">{setup === "mismatch" ? "The saved render endpoint is not the expected private one." : "The render worker is not connected yet."}</p><p className="text-muted-foreground">{setup === "mismatch" ? "Update the UGC_RUNPOD_ENDPOINT_ID secret to the private endpoint. The lab stays off until then and never uses another provider." : "Add the UGC_RUNPOD_API_KEY and UGC_RUNPOD_ENDPOINT_ID secrets in Project Settings → Secrets. You can set up a render below, but nothing can be sent until then."}</p></div></div>}
    {!hostMatches && <div role="alert" className="mb-6 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">This project's storage host is {storageHost}, not the one the worker expects. Tell the worker about this host before rendering.</div>}
    <div className="grid gap-8 lg:grid-cols-[380px_1fr]">
      <section className="space-y-5" aria-label="Render settings">
        <div className="space-y-2"><Label>What to make</Label>
          <div className="grid grid-cols-2 gap-2">{RENDER_OP_IDS.map(id => <Button key={id} type="button" size="sm" variant={operation === id ? "default" : "outline"} aria-pressed={operation === id} disabled={!!busy} className="h-auto whitespace-normal py-2 text-left" onClick={() => chooseOperation(id)}>{RENDER_OPS[id].label}</Button>)}</div>
          <p className="text-xs text-muted-foreground">{op.hint} Makes {op.format === "png" ? "a PNG still" : "an MP4"}.</p></div>
        <div className="space-y-2"><div className="flex items-center justify-between"><Label htmlFor="lab-direction">Direction</Label><span className={`text-xs ${prompt.trim().length > PROMPT_MAX ? "text-destructive" : "text-muted-foreground"}`}>{prompt.trim().length}/{PROMPT_MAX}</span></div>
          <Textarea id="lab-direction" rows={5} disabled={!!busy} placeholder="Describe the shot: product, action, setting, lighting, camera…" value={prompt} onChange={e => setPrompt(e.target.value)} /></div>
        <RenderLabInputs operation={operation} disabled={!!busy} images={images} onImages={setImages} video={video} onVideo={setVideo} audio={audio} onAudio={setAudio} />
        {skipped > 0 && <p className="text-xs text-muted-foreground">{skipped} reference{skipped > 1 ? "s were" : " was"} not carried over because only up to three photos stored in your own studio folder can be reused. Upload them here instead.</p>}
        <fieldset className="space-y-4 rounded-lg border border-border p-4" aria-label="Shot settings">
          <legend className="sr-only">Shot settings</legend>
          <div className="space-y-2"><Label>Aspect</Label><div className="flex flex-wrap gap-2">{RENDER_ASPECTS.map(r => <Button key={r} type="button" size="sm" variant={aspect === r ? "default" : "outline"} aria-pressed={aspect === r} disabled={!!busy} onClick={() => setAspect(r)}>{r}</Button>)}</div></div>
          {op.format === "mp4" && <div className="space-y-2"><Label>Shot length</Label><div className="flex flex-wrap gap-2">{[1, 2, 3, 4, 5].map(n => <Button key={n} type="button" size="sm" className="w-11" variant={seconds === n ? "default" : "outline"} aria-pressed={seconds === n} aria-label={`${n} second${n > 1 ? "s" : ""}`} disabled={!!busy} onClick={() => setSeconds(n)}>{n}s</Button>)}</div></div>}
          {(op.audio || op.video) && <div className="grid grid-cols-2 gap-3">
            {op.video && <div className="space-y-1"><Label htmlFor="lab-video-start">Clip starts at (s)</Label><Input id="lab-video-start" type="number" inputMode="numeric" min={0} max={OFFSET_MAX} step={1} disabled={!!busy} value={videoStart} onChange={e => setVideoStart(whole(e.target.value, OFFSET_MAX))} /></div>}
            {op.audio && <div className="space-y-1"><Label htmlFor="lab-audio-start">Voiceover starts at (s)</Label><Input id="lab-audio-start" type="number" inputMode="numeric" min={0} max={OFFSET_MAX} step={1} disabled={!!busy} value={audioStart} onChange={e => setAudioStart(whole(e.target.value, OFFSET_MAX))} /></div>}
          </div>}
          <div className="space-y-2"><label className="flex items-center gap-3 text-sm"><Checkbox checked={useSeed} disabled={!!busy} onCheckedChange={v => setUseSeed(v === true)} aria-label="Use a fixed seed" /><span>Fixed seed for repeatable results</span></label>
            {useSeed ? <Input aria-label="Seed" type="number" inputMode="numeric" min={0} max={SEED_MAX} step={1} disabled={!!busy} value={seed} onChange={e => setSeed(whole(e.target.value, SEED_MAX))} /> : <p className="text-xs text-muted-foreground">A random seed is picked and saved with the render so you can repeat it.</p>}</div>
        </fieldset>
        <div className="space-y-2 rounded-lg border border-border bg-secondary/20 p-4 text-xs text-muted-foreground"><p className="text-sm font-medium text-foreground">Before you render</p>
          <p>The private worker sleeps when idle. A cold start can take several minutes before rendering even begins, and a render may run for up to 15 minutes.</p>
          <p>Runpod bills your account for worker time, including cold starts and failed renders. Plan credits are not used.</p>
          <p>Nothing is sent until you press Render, one render runs at a time, and a render is never sent twice.</p></div>
        {hasMedia && <label className="flex items-start gap-3 text-sm"><Checkbox checked={consent} disabled={!!busy} onCheckedChange={v => setConsent(v === true)} aria-label="Media rights" className="mt-0.5" /><span>I own this media or have permission to use it, including consent from any person shown or heard.</span></label>}
        <Button className="w-full" size="lg" disabled={!!blocked || !!busy} onClick={() => void render()}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FlaskConical className="mr-2 h-4 w-4" />}{busy || `Render ${op.label.toLowerCase()}`}</Button>
        {blocked && !busy && <p className="text-xs text-muted-foreground">{blocked}</p>}
      </section>
      <section className="min-w-0 space-y-8">
        <div aria-label="Output preview" role="region" className="space-y-3">
          <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">Output preview</h2><Button variant="outline" size="sm" onClick={() => void refreshHistory()}><RefreshCw className={`mr-2 h-4 w-4 ${history.isFetching ? "animate-spin" : ""}`} />Refresh</Button></div>
          {selected ? <div className="space-y-2"><JobMedia job={selected} className="mx-auto max-h-[70vh] w-full max-w-xl" /><div className="flex flex-wrap items-center gap-2"><Badge variant="outline">{STATUS_LABEL[selected.status]}</Badge><span className="text-sm">{RENDER_OPS[selected.operation].label}</span><span className="text-xs text-muted-foreground">{selected.aspect} · seed {selected.seed}</span></div>{note && active?.id === selected.id && <p role="status" className="text-xs text-muted-foreground">{note}</p>}</div>
            : <div className="mx-auto flex w-full max-w-xl items-center justify-center rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground" style={{ aspectRatio: aspect.replace(":", "/"), maxHeight: "60vh" }}>{history.isLoading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Loading…</> : `Your ${aspect} ${op.format === "png" ? "still" : "shot"} appears here after you press Render.`}</div>}
        </div>
        <div aria-label="Private render history" role="region" className="space-y-3"><h2 className="text-lg font-semibold">Private render history</h2>
          {history.error ? <p role="alert" className="text-sm text-destructive">{history.error instanceof Error ? history.error.message : "Could not load render history."}</p> : <RenderLabHistory jobs={jobs} selectedId={selected?.id} onSelect={j => setSelectedId(j.id)} onReuseSettings={reuseSettings} onUseAsSource={useAsSource} onDelete={j => void remove(j)} busy={!!busy} />}</div>
      </section>
    </div>
  </div>;
}
