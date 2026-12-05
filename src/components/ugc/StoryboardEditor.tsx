import { useEffect, useRef, useState } from "react";
import { Film, ImageIcon, Loader2, RefreshCw, Save, Upload, Link2, Plus, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useSubscription } from "@/hooks/useSubscription";
import { functionError } from "./studio-utils";
import type { FilmSceneStatus, StudioDraft } from "./studio-types";
import { sceneImageDraft } from "./saved-storyboard-rules";
import ImageEnginePicker from "./ImageEnginePicker";
import BrowserFilmAssembler from "./BrowserFilmAssembler";
import { captureLastFrame } from "./storyboard-frame";
import SubscriptionPlansDialog from "@/components/SubscriptionPlansDialog";
import H3SceneSettings from "./H3SceneSettings";
import SceneImageDownload from "./SceneImageDownload";
import { allSceneVideosReady, renderSceneVideoBatch } from "./scene-video-batch";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "@/components/ui/alert-dialog";
import type { H3SceneSettings as SceneSettings } from "../../../supabase/functions/_shared/h3-scene-rules";

export default function StoryboardEditor({ draft, onChange, onRefresh, planning = false }: { draft: StudioDraft; onChange: (patch: Partial<StudioDraft>) => void; onRefresh?: () => Promise<void>; planning?: boolean }) {
  const { user } = useAuth();
  const { hasActiveSubscription } = useSubscription();
  const [scenes, setScenes] = useState<FilmSceneStatus[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [stage, setStage] = useState("");
  const [status, setStatus] = useState("");
  const [creating, setCreating] = useState(false);
  const [showPlans, setShowPlans] = useState(false);
  const [focused, setFocused] = useState(0);
  const [batch, setBatch] = useState(false);
  const [confirmVideos, setConfirmVideos] = useState(false);
  const stopBatch = useRef(false);
  const live = useRef(true);
  const locked = useRef(false);
  const capturing = useRef(new Set<string>());
  const latest = useRef(draft); latest.current = draft;
  const id = draft.storyboardId;
  const currentId = useRef(id); currentId.current = id;
  const selected = draft.filmScenes[focused];
  const saved = scenes.find(s => s.index === focused);
  const previous = scenes.find(s => s.index === focused - 1);
  const auto = focused > 0 && (saved?.referenceMode || selected?.referenceMode) !== "custom";
  const scriptImage = saved?.startImageUrl || selected?.startImageUrl;
  const preview = auto ? previous?.endFrameUrl : scriptImage;
  const rendering = scenes.some(s => s.status === "rendering");
  const disabled = planning || busy !== null || rendering || creating || status === "completed";
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { setFocused(current => Math.max(0, Math.min(current, draft.filmScenes.length - 1))); setScenes([]); setStatus(""); if (id) void load(); }, [id, draft.filmScenes.length]);
  useEffect(() => {
    if (!id || !rendering || batch) return;
    const timer = window.setInterval(() => void load(), 15000);
    return () => window.clearInterval(timer);
  }, [id, rendering, batch]);
  useEffect(() => {
    const scene = scenes.find(s => s.status === "done" && s.videoUrl && !s.endFrameUrl && !capturing.current.has(s.videoUrl));
    if (scene && !batch) void saveLastFrame(scene);
  }, [scenes, batch]);
  useEffect(() => {
    if (!draft.refreshSceneImages || locked.current || creating) return;
    if (!hasActiveSubscription) { onChange({ refreshSceneImages: false }); setShowPlans(true); return; }
    if (draft.imageEngine === "seedream" && !draft.seedreamConsent) {
      setError("Confirm the selected image model before refreshing scene images.");
      return;
    }
    if (!id) { void create(); return; }
    onChange({ refreshSceneImages: false });
    void act(() => allImages(true));
  }, [id, creating, draft.refreshSceneImages, draft.seedreamConsent, hasActiveSubscription]);
  async function invoke(action: string, extra: Record<string, unknown> = {}) {
    const { data, error } = await supabase.functions.invoke("ugc-studio", { body: { action, ...(currentId.current ? { adId: currentId.current } : {}), ...extra } });
    if (error || data?.error) throw new Error(await functionError(error, data));
    return data;
  }
  async function load() {
    if (!currentId.current) return;
    try {
      const data = await invoke("storyboard-status");
      if (!live.current) return;
      setScenes(data.scenes || []); setStatus(data.status); setStage(data.stage || "");
      if (data.error) setError(data.error);
    } catch (e) { if (live.current) setError(e instanceof Error ? e.message : "Could not load the storyboard."); }
  }
  async function readScenes(): Promise<FilmSceneStatus[]> {
    const data = await invoke("storyboard-status");
    if (live.current) { setScenes(data.scenes || []); setStatus(data.status); setStage(data.stage || ""); }
    return data.scenes || [];
  }
  async function uploadFrame(blob: Blob, suffix = "png") {
    if (!user) throw new Error("Sign in to save a scene reference.");
    const path = `${user.id}/storyboard-${crypto.randomUUID()}.${suffix}`;
    const { error } = await supabase.storage.from("product-images").upload(path, blob, { contentType: blob.type, upsert: false });
    if (error) throw new Error("Could not upload the scene reference.");
    return path;
  }
  async function saveLastFrame(scene: FilmSceneStatus, strict = false) {
    if (!scene.videoUrl || !currentId.current) return;
    capturing.current.add(scene.videoUrl);
    try {
      setStage(`Saving scene ${scene.index + 1} continuation frame…`);
      const path = await uploadFrame(await captureLastFrame(scene.videoUrl));
      const data = await invoke("storyboard-frame", { index: scene.index, path, videoUrl: scene.videoUrl });
      if (live.current) { setScenes(current => current.map(s => s.id === scene.id ? { ...s, endFrameUrl: data.endFrameUrl } : s)); setStage("Continuation frame saved"); }
    } catch (e) { capturing.current.delete(scene.videoUrl); if (strict) throw e; if (live.current) setError(e instanceof Error ? e.message : "Could not save the continuation frame."); }
  }
  async function create() {
    if (!hasActiveSubscription) { setShowPlans(true); return; }
    if (currentId.current) return currentId.current;
    if (locked.current) return;
    locked.current = true; setCreating(true); setError("");
    try {
      const data = await invoke("storyboard-create", { draft: { ...draft, activeFilmId: null } });
      currentId.current = data.adId;
      onChange({ storyboardId: data.adId, activeFilmId: null }); setScenes(data.scenes || []); setStatus(data.status);
      await onRefresh?.();
      return data.adId as string;
    } catch (e) { onChange({ refreshSceneImages: false }); setError(e instanceof Error ? e.message : "Could not create the storyboard."); }
    finally { setCreating(false); locked.current = false; }
  }
  async function act(operation: () => Promise<void>) {
    if (locked.current || planning) return;
    if (!currentId.current && !await create()) return;
    locked.current = true; setBusy(focused); setError("");
    try { await operation(); await load(); await onRefresh?.(); }
    catch (e) { setError(e instanceof Error ? e.message : "Scene request failed."); }
    finally { if (live.current) setBusy(null); locked.current = false; }
  }
  async function saveScene(extra: Record<string, unknown> = {}, index = focused) {
    const scene = latest.current.filmScenes[index];
    if (!scene) throw new Error("Choose a scene.");
    const stored = scenes.find(s => s.index === index);
    await invoke("storyboard-save", { index, prompt: scene.prompt, videoMode:scene.videoMode || stored?.videoMode || "first-frame", loras:scene.loras ?? stored?.loras ?? [], ...(scene.referenceVideoPath !== undefined ? {referenceVideoPath:scene.referenceVideoPath}:{}), ...extra });
  }
  async function image(index = focused) {
    const referenceMode = scenes.find(s => s.index === index)?.referenceMode || latest.current.filmScenes[index]?.referenceMode || (index > 0 ? "previous" : "custom");
    await saveScene({}, index);
    const imageDraft = { ...sceneImageDraft(latest.current, index, scenes.find(s => s.index === index - 1)), storyboardId: currentId.current };
    const data = await invoke("reference-image", { draft: imageDraft });
    const items = [...latest.current.filmScenes];
    items[index] = { ...items[index], imageAdId: data.adId };
    onChange({ filmScenes: items });
    if (data.imageJob) {
      await saveScene({ imageAdId: data.adId }, index);
      setStage(`Scene ${index + 1} image is generating…`);
      for (let attempt = 0; attempt < 180; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 10000));
        if (!live.current) return;
        const result = await invoke("image-status", { adId: data.adId });
        if (result.status === "failed") throw new Error(result.error || "Scene image failed.");
        if (result.status === "completed") { await saveScene({ imageAdId: data.adId }, index); await saveScene({ referenceMode }, index); setStage("Scene image ready"); return; }
      }
      throw new Error("The image is still processing. Use Refresh to check the saved job.");
    }
    await saveScene({ imageAdId: data.adId }, index);
    await saveScene({ referenceMode }, index);
  }
  async function allImages(force = false) {
    for (let index = 0; index < latest.current.filmScenes.length; index++) {
      if (!live.current) return;
      const scene = scenes.find(s => s.index === index);
      if (!force && scene?.startImageUrl) continue;
      setFocused(index);
      if (!force && scene?.pendingImageAdId) {
        const result = await invoke("image-status", { adId: scene.pendingImageAdId });
        if (result.status === "failed") throw new Error(result.error || `Scene ${index + 1} image failed.`);
        if (result.status !== "completed") throw new Error(`Scene ${index + 1} image is still processing. Refresh before continuing.`);
        await saveScene({ imageAdId: scene.pendingImageAdId }, index);
      } else await image(index);
      if (index > 0 && scene?.referenceMode !== "custom") await saveScene({ referenceMode: "previous" }, index);
      await load();
    }
    setStage("Scene images ready");
  }
  async function allVideos(regenerate: boolean) {
    stopBatch.current = false; setBatch(true);
    try {
      const complete = await renderSceneVideoBatch({
        count: latest.current.filmScenes.length, regenerate,
        stopped: () => stopBatch.current || !live.current,
        read: readScenes,
        render: async index => {
          setFocused(index); setBusy(index);
          await saveScene({}, index);
          const data = await invoke("storyboard-render", { index });
          setScenes(data.scenes || []); setStatus(data.status); setStage(data.stage || `Rendering scene ${index + 1}`);
        },
        finish: async index => {
          for (let attempt = 0; attempt < 180; attempt++) {
            if (!live.current) return;
            const rows = await readScenes();
            const scene = rows.find(item => item.index === index);
            if (scene?.status === "failed") throw new Error(scene.error || `Scene ${index + 1} failed.`);
            if (scene?.status === "done" && scene.videoUrl) {
              if (!scene.endFrameUrl) await saveLastFrame(scene, true);
              return;
            }
            await new Promise(resolve => setTimeout(resolve, 10000));
          }
          throw new Error(`Scene ${index + 1} is still processing. Its accepted job is preserved; refresh before continuing.`);
        },
      });
      setStage(complete ? "All scene videos ready · Join clips in browser" : "Stopped after the current scene. Saved clips are preserved.");
    } finally { if (live.current) setBatch(false); }
  }
  async function refreshImage() {
    const imageId = saved?.pendingImageAdId || selected?.imageAdId;
    if (!imageId || !saved?.pendingImageAdId && saved?.imageAdId === imageId) { await load(); return; }
    const data = await invoke("image-status", { adId: imageId });
    if (data.status === "completed") await saveScene({ imageAdId: imageId });
    else if (data.status === "failed") throw new Error(data.error || "The image failed.");
    else setStage("Scene image is still processing");
  }
  async function replace(file?: File) {
    if (!file) return;
    if (!/^(image\/png|image\/jpeg|image\/webp)$/.test(file.type) || file.size > 10 * 1024 * 1024) throw new Error("Use PNG, JPG or WEBP up to 10 MB.");
    await saveScene({ path: await uploadFrame(file, file.type === "image/jpeg" ? "jpg" : file.type.split("/")[1]) });
  }
  async function replaceVideo(file: File) {
    if (file.type !== "video/mp4" || file.size > 50 * 1024 * 1024) throw new Error("Use an MP4 reference up to 50 MB, shorter than 15 seconds.");
    const path = await uploadFrame(file, "mp4");
    try { await saveScene({ referenceVideoPath:path, videoMode:"references" }); }
    catch (e) { await supabase.storage.from("product-images").remove([path]); throw e; }
    onChange({filmScenes:latest.current.filmScenes.map((s,index)=>index===focused?{...s,videoMode:"references",referenceVideoPath:path}:s)});
  }
  function settings(patch: SceneSettings) {
    onChange({filmScenes:draft.filmScenes.map((s,index)=>index===focused?{...s,...patch}:s)});
  }
  function edit(value: string) { onChange({ filmScenes: draft.filmScenes.map((s, index) => index === focused ? { ...s, prompt: value } : s) }); }
  if (!draft.filmScenes.length) return null;
  if (draft.activeFilmId && !id) return <div className="border-t border-border pt-5"><Button variant="outline" onClick={() => onChange({ activeFilmId: null, storyboardId: null, filmScenes: draft.filmScenes.map(s => ({ prompt: s.prompt, duration: s.duration })) })}><Plus className="mr-2 h-4 w-4"/>New storyboard from this plan</Button></div>;
  return <div className="space-y-5 border-t border-border pt-5">
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><Film className="h-5 w-5 text-primary"/><h3 className="text-lg">Storyboard</h3><Badge variant="outline">{scenes.filter(s => s.status === "done").length}/{draft.filmScenes.length} clips</Badge></div>{id && <Button variant="ghost" size="icon" title="Refresh storyboard" aria-label="Refresh storyboard" onClick={() => void act(refreshImage)} disabled={disabled}><RefreshCw className="h-4 w-4"/></Button>}</div>
    <>
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled || draft.imageEngine === "seedream" && !draft.seedreamConsent} onClick={() => void act(() => allImages())}><ImageIcon className="mr-2 h-4 w-4"/>Generate missing scene images</Button><Button variant="outline" disabled={disabled || draft.imageEngine === "seedream" && !draft.seedreamConsent} onClick={() => void act(() => allImages(true))}><RefreshCw className="mr-2 h-4 w-4"/>Regenerate all scene images</Button></div>
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled} onClick={() => void act(() => allVideos(false))}><Film className="mr-2 h-4 w-4"/>Render remaining scene videos</Button><Button variant="outline" disabled={disabled} onClick={() => setConfirmVideos(true)}><RefreshCw className="mr-2 h-4 w-4"/>Regenerate all scene videos</Button>{batch && <Button variant="outline" onClick={() => { stopBatch.current = true; setStage("Stopping after the current scene…"); }}><Square className="mr-2 h-4 w-4"/>Stop after current scene</Button>}</div>
      <div className="flex gap-3 overflow-x-auto pb-2" aria-label="Storyboard scenes">{draft.filmScenes.map((scene, index) => { const item = scenes.find(s => s.index === index); const prev = scenes.find(s => s.index === index - 1); const thumbnail = item?.startImageUrl || scene.startImageUrl || (index > 0 ? prev?.endFrameUrl : null); return <Button key={index} variant={focused === index ? "secondary" : "outline"} aria-label={`Select scene ${index + 1}`} aria-pressed={focused === index} disabled={busy !== null || creating || planning} onClick={() => setFocused(index)} className="h-auto w-28 shrink-0 flex-col gap-2 p-2"><span className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-sm bg-muted">{thumbnail ? <img src={thumbnail} alt={`Scene ${index + 1} opening frame`} className="h-full w-full object-cover"/> : <ImageIcon className="h-5 w-5 text-muted-foreground"/>}</span><span className="text-xs">Scene {index + 1} · {scene.duration}s</span><span className="text-xs text-muted-foreground">{item?.status === "done" ? "Rendered" : item?.status === "rendering" ? "Rendering" : "Draft"}</span></Button>; })}</div>
      {scriptImage && auto && <div className="space-y-2"><Label>Scene {focused + 1} · Script image</Label><img src={scriptImage} alt={`Scene ${focused + 1} script image`} className="aspect-video max-h-80 w-full rounded-md bg-secondary object-contain"/></div>}
      <div className="grid gap-5 xl:grid-cols-2"><div className="min-w-0 space-y-3"><div className="flex items-center justify-between"><Label>Scene {focused + 1} · Opening frame</Label>{auto && <Badge variant="outline"><Link2 className="mr-1 h-3 w-3"/>Previous scene</Badge>}</div><div className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-md border border-border bg-secondary">{preview ? <img src={preview} alt={`Scene ${focused + 1} start frame preview`} className="h-full w-full object-contain"/> : <ImageIcon className="h-10 w-10 text-muted-foreground"/>}</div>{focused > 0 && <Select disabled={disabled} value={auto ? "previous" : "custom"} onValueChange={value => void act(() => saveScene({ referenceMode: value }))}><SelectTrigger aria-label="Opening frame source"><SelectValue/></SelectTrigger><SelectContent><SelectItem value="previous">Previous scene’s last frame</SelectItem><SelectItem value="custom">Custom scene image</SelectItem></SelectContent></Select>}
      <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled || draft.imageEngine === "seedream" && !draft.seedreamConsent} onClick={() => void act(() => image())}><ImageIcon className="mr-2 h-4 w-4"/>{saved?.startImageUrl || selected?.startImageUrl ? "Regenerate image" : "Generate scene image"}</Button><Button variant="outline" asChild disabled={disabled}><label className={disabled ? "pointer-events-none" : "cursor-pointer"}><Upload className="mr-2 h-4 w-4"/>Replace image<input aria-label={`Replace scene ${focused + 1} reference`} className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled} onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void act(() => replace(file)); }}/></label></Button></div>
      <SceneImageDownload url={preview || scriptImage} name={`scene-${focused + 1}-opening-frame`}/></div><div className="min-w-0 space-y-3"><Label htmlFor={`storyboard-prompt-${focused}`}>Scene {focused + 1} direction</Label><Textarea id={`storyboard-prompt-${focused}`} value={selected?.prompt || ""} disabled={disabled} maxLength={7000} rows={6} onChange={event => edit(event.target.value)}/><div className="flex flex-wrap gap-2"><Button variant="outline" disabled={disabled} onClick={() => void act(() => saveScene())}><Save className="mr-2 h-4 w-4"/>Save scene</Button><Button disabled={disabled || !preview} onClick={() => void act(async () => { await saveScene(); const data = await invoke("storyboard-render", { index: focused }); setScenes(data.scenes || []); setStatus(data.status); setStage(data.stage || "Scene queued"); })}>{busy === focused ? <Loader2 className="mr-2 h-4 w-4 animate-spin"/> : <Film className="mr-2 h-4 w-4"/>}{saved?.status === "done" ? "Regenerate video" : "Render scene video"} · 1 credit</Button></div>{saved?.videoUrl && <video key={saved.videoUrl} src={saved.videoUrl} controls playsInline className="aspect-video w-full rounded-md border border-border bg-secondary"/>}{saved?.videoUrl && !saved.endFrameUrl && saved.status === "done" && <Button variant="outline" disabled={disabled} onClick={() => void act(() => saveLastFrame(saved))}><Link2 className="mr-2 h-4 w-4"/>Retry continuation frame</Button>}{saved?.sourceVideoUrl && previous?.videoUrl !== saved.sourceVideoUrl && <p className="text-sm text-destructive">Previous scene changed. Regenerate this clip to restore continuity.</p>}{saved?.error && <p role="alert" className="text-sm text-destructive">{saved.error}</p>}</div></div>
      <H3SceneSettings value={{...saved,...selected,referenceVideoUrl:selected?.referenceVideoPath === null ? null : saved?.referenceVideoUrl ?? selected?.referenceVideoUrl}} onChange={settings} onVideo={file => void act(() => replaceVideo(file))} disabled={disabled}/>
      <ImageEnginePicker draft={draft} onChange={onChange} disabled={disabled}/>
      {!disabled && allSceneVideosReady(scenes, draft.filmScenes.length) && id && status !== "completed" && <BrowserFilmAssembler adId={id} onSaved={async () => { await load(); await onRefresh?.(); }}/>} {status === "completed" && <Badge>Saved to Library</Badge>}
    </>
    {stage && <p role="status" className="text-sm text-muted-foreground">{stage}</p>}{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <SubscriptionPlansDialog open={showPlans} onOpenChange={setShowPlans}/>
    <AlertDialog open={confirmVideos} onOpenChange={setConfirmVideos}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Regenerate all scene videos?</AlertDialogTitle><AlertDialogDescription>Regenerate {draft.filmScenes.length} clips from their saved scene references in order, preserving previous clip versions. Plan cost: {draft.filmScenes.length} credits, one per accepted clip; admin bypass applies. Sogni usage is charged separately. Keep this tab open. Required provider reviews remain enforced.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={() => void act(() => allVideos(true))}>Regenerate all videos</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}