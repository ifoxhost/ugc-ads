import { Clapperboard, Loader2, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { StudioDraft } from "./studio-types";
import StoryboardEditor from "./StoryboardEditor";
import { useRenderProvider } from "@/hooks/useRenderProvider";

export default function FilmPlanner({ draft, busy, onChange, onPlan }: {
  draft: StudioDraft;
  busy: boolean;
  onChange: (patch: Partial<StudioDraft>) => void;
  onPlan: () => void;
}) {
  const clipCount = draft.filmDuration / 15;
  const provider = useRenderProvider();
  return <div className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex items-center gap-2"><Clapperboard className="h-4 w-4 text-primary" /><Label>{provider.runpod ? "Long film" : "MiniMax H3 Prism long film"}</Label><Badge variant="outline">Up to 10 minutes</Badge></div>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{provider.runpod ? `Build a continuous film from 15-second scenes. Each scene renders in ${provider.partSeconds}-second parts that continue from one another and are joined automatically; you then join the scenes into one MP4.` : "Build a continuous film from 15-second reference-guided clips. Each clip includes native audio; the studio assembles them into one MP4."}</p>
      </div>
      <Badge variant="secondary">{clipCount} credits total</Badge>
    </div>
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2"><Label>Film length</Label><Select value={String(draft.filmDuration)} onValueChange={value => onChange({ filmDuration: Number(value) as StudioDraft["filmDuration"], filmScenes: [], storyboardId: null, activeFilmId: null })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="60">1 minute · 4 clips</SelectItem><SelectItem value="180">3 minutes · 12 clips</SelectItem><SelectItem value="300">5 minutes · 20 clips</SelectItem><SelectItem value="600">10 minutes · 40 clips</SelectItem></SelectContent></Select></div>
      <div className="flex items-end"><Button type="button" variant="outline" className="w-full" disabled={busy} onClick={onPlan}>{busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}{draft.filmScenes.length ? "Rebuild scene plan" : "Plan film scenes"}</Button></div>
    </div>
    <StoryboardEditor draft={draft} onChange={onChange} planning={busy}/>
  </div>;
}
