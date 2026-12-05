import { Check, Clapperboard, Loader2, RotateCcw, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { FilmSceneStatus } from "./studio-types";
import BrowserFilmAssembler from "./BrowserFilmAssembler";

export default function FilmProgress({ status, stage, scenes, error, busy, onResume, adId, onSaved }: {
  adId: string;
  onSaved: () => Promise<void>;
  status: string;
  stage?: string;
  scenes: FilmSceneStatus[];
  error?: string;
  busy: boolean;
  onResume: () => void;
}) {
  const done = scenes.filter(scene => scene.status === "done").length;
  const progress = scenes.length ? Math.round(done / scenes.length * 90) : 0;
  return <div className="space-y-4 rounded-lg border border-border bg-secondary/20 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex items-center gap-2"><Clapperboard className="h-4 w-4 text-primary" /><h3 className="text-sm font-medium">MiniMax H3 Prism film</h3></div><Badge variant={status === "failed" ? "destructive" : "secondary"}>{status}</Badge></div>
    <div className="h-2 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-all" style={{ width: `${status === "completed" ? 100 : progress}%` }} /></div>
    <p className="text-sm text-muted-foreground" role="status">{stage || (status === "failed" ? "Film paused; completed scenes are preserved." : "Preparing the film")} {scenes.length > 0 && `· ${done}/${scenes.length} clips saved`}</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {scenes.length > 0 && <div className="grid gap-2 sm:grid-cols-2">{scenes.map(scene => <div key={scene.id} className="flex items-start gap-3 rounded-md border border-border bg-background p-3">
      <span className="mt-0.5 shrink-0">{scene.status === "done" ? <Check className="h-4 w-4 text-primary" /> : scene.status === "failed" ? <X className="h-4 w-4 text-destructive" /> : <Loader2 className={`h-4 w-4 text-muted-foreground ${scene.status === "rendering" ? "animate-spin" : ""}`} />}</span>
      <div className="min-w-0"><p className="text-xs font-medium">Scene {scene.index + 1} · {scene.duration}s</p><p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{scene.prompt}</p>{scene.videoUrl && <a href={scene.videoUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs text-primary hover:underline">Open saved clip</a>}{scene.error && <p className="mt-1 text-xs text-destructive">{scene.error}</p>}</div>
    </div>)}</div>}
    {scenes.length > 0 && done === scenes.length && status !== "completed" ? <BrowserFilmAssembler adId={adId} onSaved={onSaved}/> : status === "failed" && <Button variant="outline" disabled={busy} onClick={onResume}><RotateCcw className="mr-2 h-4 w-4" />{busy ? "Resuming…" : "Retry & resume film"}</Button>}
    {status === "processing" && <p className="text-xs text-muted-foreground">You can leave and return later. Use Retry & resume if the film is paused; completed clips are never regenerated.</p>}
  </div>;
}
