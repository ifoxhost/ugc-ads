import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clapperboard, Loader2, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { savedStoryboard } from "./saved-storyboard-rules";
import SceneImagePreview from "./SceneImagePreview";
import type { FilmSceneStatus, StudioAd, StudioDraft } from "./studio-types";

export default function SavedStoryboardDialog({ adId, onClose }: { adId: string | null; onClose: () => void }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [draft, setDraft] = useState<StudioDraft | null>(null);
  const [scenes, setScenes] = useState<FilmSceneStatus[]>([]);
  const [ad, setAd] = useState<StudioAd | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true; setDraft(null); setScenes([]); setAd(null); setError("");
    if (!adId || !user) return;
    void (async () => {
      const [record, rows] = await Promise.all([
        supabase.from("generated_ads").select("*").eq("id", adId).eq("user_id", user.id).is("deleted_at", null).single(),
        supabase.from("video_scenes").select("id,index,prompt,image_url").eq("ad_id", adId).eq("user_id", user.id).order("index"),
      ]);
      if (!live) return;
      if (record.error || rows.error) { setError("Could not open this storyboard. Please try again."); return; }
      const asset = record.data as unknown as StudioAd;
      const result = savedStoryboard(asset, rows.data || []);
      setAd(asset); setDraft(result.draft); setScenes(result.scenes);
    })();
    return () => { live = false; };
  }, [adId, user?.id]);
  function edit() {
    if (!draft || !ad) return;
    const storyboard = ad.ad_copy?.film as { storyboard?: boolean } | undefined;
    const continuing = storyboard?.storyboard && ad.status !== "completed";
    const next = { ...draft, ...(continuing ? { storyboardId: ad.id } : {}) };
    onClose();
    navigate(draft.creationMode === "film" ? "/create?wizard=film" : draft.creationMode === "video" ? "/create?wizard=video" : "/create", { state: { draft: next, editStoryboard: true } });
  }
  return <Dialog open={Boolean(adId)} onOpenChange={open => { if (!open) onClose(); }}><DialogContent className="max-h-[90vh] max-w-6xl overflow-y-auto">
    <DialogTitle className="flex items-center gap-2"><Clapperboard className="h-5 w-5"/>{draft?.productName || "Storyboard"}</DialogTitle>
    <DialogDescription>{scenes.length ? `${scenes.length} scenes · Original footage preserved` : "Saved storyboard"}</DialogDescription>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : !draft ? <Loader2 aria-label="Loading storyboard" className="mx-auto h-6 w-6 animate-spin"/> : <>
      <div className="grid gap-5 sm:grid-cols-2">{scenes.map((scene, index) => <section key={scene.id} className="min-w-0 space-y-3 border-b border-border pb-5">
        <Label htmlFor={`saved-scene-${index}`}>Scene {index + 1} · {scene.duration}s</Label>
        <SceneImagePreview imageUrl={scene.startImageUrl} videoUrl={scene.videoUrl} label={`Scene ${index + 1} reference`}/>
        <Textarea id={`saved-scene-${index}`} rows={4} maxLength={7000} value={draft.filmScenes[index]?.prompt || ""} onChange={event => setDraft(current => current ? { ...current, filmScenes: current.filmScenes.map((item, i) => i === index ? { ...item, prompt: event.target.value } : item) } : current)}/>
        {scene.videoUrl && <video src={scene.videoUrl} controls playsInline preload="metadata" aria-label={`Scene ${index + 1} saved video`} className="aspect-video w-full rounded-md bg-secondary object-contain"/>}
      </section>)}</div>
      <div className="flex justify-end border-t border-border pt-4"><Button onClick={edit}><Pencil className="mr-2 h-4 w-4"/>{ad?.status === "completed" ? "Edit as new version" : "Continue editing"}</Button></div>
    </>}
  </DialogContent></Dialog>;
}