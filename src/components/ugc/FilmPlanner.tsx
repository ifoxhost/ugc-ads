import { Clapperboard, Loader2, Sparkles, ImageIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { StudioDraft } from "./studio-types";
import StoryboardEditor from "./StoryboardEditor";

export default function FilmPlanner({ draft, busy, onChange, onPlan }: {
  draft: StudioDraft;
  busy: boolean;
  onChange: (patch: Partial<StudioDraft>) => void;
  onPlan: () => void;
}) {
  const clipCount = draft.filmDuration / 15;
  return <div className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex items-center gap-2"><Clapperboard className="h-4 w-4 text-primary" /><Label>MiniMax H3 Prism long film</Label><Badge variant="outline">Up to 10 minutes</Badge></div>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">Build a continuous film from 15-second reference-guided clips. Each clip includes native audio; the studio assembles them into one MP4.</p>
      </div>
      <Badge variant="secondary">{clipCount} credits total</Badge>
    </div>
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2"><Label>Film length</Label><Select value={String(draft.filmDuration)} onValueChange={value => onChange({ filmDuration: Number(value) as StudioDraft["filmDuration"], filmScenes: [], storyboardId: null, activeFilmId: null })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="60">1 minute · 4 clips</SelectItem><SelectItem value="180">3 minutes · 12 clips</SelectItem><SelectItem value="300">5 minutes · 20 clips</SelectItem><SelectItem value="600">10 minutes · 40 clips</SelectItem></SelectContent></Select></div>
      <div className="flex items-end"><Button type="button" variant="outline" className="w-full" disabled={busy} onClick={onPlan}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}{draft.filmScenes.length ? "Rebuild scene plan" : "Plan film scenes"}</Button></div>
    </div>
    {draft.filmScenes.length > 0 && !draft.storyboardId && <div className="space-y-4 border-t border-border pt-4">
      <div><h3 className="text-sm font-medium">Editable scene directions</h3><p className="mt-1 text-xs text-muted-foreground">Review every scene before generation. Changing the film length clears the old plan so timing cannot drift.</p></div>
      {draft.filmScenes.map((scene, index) => <div key={index} className="space-y-2 rounded-md border border-border bg-background p-3">
        <div className="flex items-center justify-between gap-3"><Label htmlFor={`film-scene-${index}`}>Scene {index + 1}</Label><span className="text-xs text-muted-foreground">{index * 15}s–{(index + 1) * 15}s · 1 credit</span></div>
        <div className="grid gap-3 sm:grid-cols-[160px_minmax(0,1fr)]"><div className="flex aspect-video items-center justify-center overflow-hidden rounded-md bg-secondary">{scene.startImageUrl ? <img src={scene.startImageUrl} alt={`Scene ${index + 1} script image`} className="h-full w-full object-contain"/> : <ImageIcon className="h-6 w-6 text-muted-foreground"/>}</div><Textarea id={`film-scene-${index}`} rows={4} maxLength={7000} value={scene.prompt} onChange={event => onChange({ filmScenes: draft.filmScenes.map((item, itemIndex) => itemIndex === index ? { ...item, prompt: event.target.value } : item) })} /></div>
      </div>)}
    </div>}
    <StoryboardEditor draft={draft} onChange={onChange}/>
  </div>;
}
