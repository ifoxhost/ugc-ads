import { useState } from "react";
import { Download, Eye, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import SavedStoryboardDialog from "./SavedStoryboardDialog";
import type { FilmClip } from "./film-clips";
import { downloadAsset } from "./studio-utils";

export default function FilmClipGallery({ clips }: { clips: FilmClip[] }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState<FilmClip | null>(null);
  const download = (clip: FilmClip) => void downloadAsset(clip.videoUrl, `film-${clip.adId}-scene-${clip.index + 1}.mp4`);
  return <>
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
      {clips.map(clip => <Card key={clip.id} className="overflow-hidden rounded-lg">
        <CardContent className="p-0">
          <div className="relative aspect-video bg-secondary">
            <video src={clip.videoUrl} muted loop playsInline preload="metadata" aria-label={clip.title} className="h-full w-full object-contain" onMouseEnter={event => void event.currentTarget.play().catch(() => {})} onMouseLeave={event => { event.currentTarget.pause(); event.currentTarget.currentTime = 0; }} />
            <div className="absolute left-3 top-3 flex flex-wrap gap-1"><Badge variant="secondary">Prism clip</Badge><Badge variant="secondary">Ready</Badge></div>
            <Badge variant="secondary" className="absolute bottom-3 left-3">{clip.duration}s · Native audio</Badge>
          </div>
          <div className="space-y-3 p-4">
            <h3 className="break-words font-semibold">{clip.title}</h3>
            <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
              <span className="text-xs text-muted-foreground">{clip.aspectRatio}</span>
              <div className="flex gap-2"><Button variant="outline" size="icon" title="Edit full storyboard" aria-label={`Edit ${clip.title} storyboard`} onClick={() => setEditing(clip.adId)}><Pencil className="h-4 w-4"/></Button><Button variant="outline" size="icon" title="Preview clip" aria-label={`Preview ${clip.title}`} onClick={() => setOpen(clip)}><Eye className="h-4 w-4" /></Button><Button variant="outline" size="icon" title="Download clip" aria-label={`Download ${clip.title}`} onClick={() => download(clip)}><Download className="h-4 w-4" /></Button></div>
            </div>
          </div>
        </CardContent>
      </Card>)}
    </div>
    <Dialog open={Boolean(open)} onOpenChange={value => { if (!value) setOpen(null); }}><DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto"><DialogTitle>{open?.title}</DialogTitle><DialogDescription>{open?.duration} seconds · MiniMax H3 Prism · Native audio</DialogDescription>{open && <><video src={open.videoUrl} controls playsInline preload="metadata" className="max-h-[480px] w-full object-contain" /><p className="text-sm text-muted-foreground">{open.prompt}</p><Button variant="outline" onClick={() => download(open)}><Download className="mr-2 h-4 w-4" />Download clip</Button></>}</DialogContent></Dialog>
    <SavedStoryboardDialog adId={editing} onClose={() => setEditing(null)}/>
  </>;
}