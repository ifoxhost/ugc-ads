import { Copy, Download, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { downloadAsset } from "../studio-utils";
import { RENDER_OPS, isInFlight, nextStepsFor, type RenderOp } from "../../../../supabase/functions/_shared/render-lab-rules";
import type { LabJob } from "./useRenderLab";

export const STATUS_LABEL: Record<LabJob["status"], string> = { submitting: "Sending", queued: "Waiting for worker", running: "Rendering", unknown: "Unconfirmed", completed: "Ready", failed: "Failed" };

export function JobMedia({ job, className = "" }: { job: LabJob; className?: string }) {
  const ratio = job.aspect.replace(":", "/");
  return <div className={`flex items-center justify-center overflow-hidden rounded-lg border border-border bg-secondary/30 ${className}`} style={{ aspectRatio: ratio }}>
    {job.status === "completed" && job.resultUrl ? job.format === "mp4" ? <video key={job.resultUrl} src={job.resultUrl} controls playsInline aria-label={`${RENDER_OPS[job.operation].label} result`} className="h-full w-full object-contain" /> : <img src={job.resultUrl} alt={`${RENDER_OPS[job.operation].label} result`} className="h-full w-full object-contain" />
      : job.status === "failed" ? <p role="alert" className="break-words p-4 text-center text-xs text-destructive">{job.error || "This render failed."}</p>
      : <div role="status" className="flex flex-col items-center gap-2 p-4 text-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /><p className="text-sm">{STATUS_LABEL[job.status]}</p>{job.error && <p className="break-words text-xs text-muted-foreground">{job.error}</p>}</div>}
  </div>;
}

interface Props { jobs: LabJob[]; selectedId?: string; onSelect: (job: LabJob) => void; onReuseSettings: (job: LabJob) => void; onUseAsSource: (job: LabJob, op: RenderOp) => void; onDelete: (job: LabJob) => void; busy: boolean }
export default function RenderLabHistory({ jobs, selectedId, onSelect, onReuseSettings, onUseAsSource, onDelete, busy }: Props) {
  if (!jobs.length) return <div className="flex min-h-32 items-center justify-center rounded-lg border border-dashed border-border text-sm text-muted-foreground">Your private renders will be saved here.</div>;
  return <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">{jobs.map(job => <li key={job.id} className={`min-w-0 space-y-3 rounded-lg border bg-card p-3 ${selectedId === job.id ? "border-primary" : "border-border"}`}>
    <button type="button" className="block w-full rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Preview ${RENDER_OPS[job.operation].label} from ${new Date(job.createdAt).toLocaleString()}`} onClick={() => onSelect(job)}>
      {job.status === "completed" && job.resultUrl && job.format === "png" ? <img src={job.resultUrl} alt="" className="max-h-44 w-full rounded-lg border border-border bg-secondary/30 object-contain" /> : job.status === "completed" && job.resultUrl ? <video src={job.resultUrl} muted playsInline preload="metadata" className="max-h-44 w-full rounded-lg border border-border bg-secondary/30 object-contain" /> : null}
    </button>
    <div className="flex flex-wrap items-center gap-2"><Badge variant={job.status === "failed" ? "destructive" : job.status === "completed" ? "secondary" : "outline"}>{STATUS_LABEL[job.status]}</Badge><span className="text-sm font-medium">{RENDER_OPS[job.operation].label}</span></div>
    <p className="line-clamp-3 break-words text-sm text-muted-foreground">{job.prompt}</p>
    <p className="text-xs text-muted-foreground">{job.aspect}{job.format !== "png" && RENDER_OPS[job.operation].format === "mp4" ? ` · ${job.seconds}s` : ""} · seed {job.seed} · {new Date(job.createdAt).toLocaleString()}</p>
    {job.status === "failed" && job.error && <p role="alert" className="break-words text-xs text-destructive">{job.error}</p>}
    <div className="flex flex-wrap gap-2">
      {job.status === "completed" && job.resultUrl && <Button variant="outline" size="sm" onClick={() => void downloadAsset(job.resultUrl!, `render-${job.id}.${job.format}`)}><Download className="mr-2 h-4 w-4" />Download</Button>}
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => onReuseSettings(job)}><Copy className="mr-2 h-4 w-4" />Reuse settings</Button>
      {!isInFlight(job.status) && <Button variant="ghost" size="sm" disabled={busy} aria-label={`Delete render from ${new Date(job.createdAt).toLocaleString()}`} onClick={() => onDelete(job)}><Trash2 className="h-4 w-4" /></Button>}
    </div>
    {job.status === "completed" && job.resultUrl && <div className="space-y-1 border-t border-border pt-2"><p className="text-xs text-muted-foreground">Use this result as the source for</p><div className="flex flex-wrap gap-2">{nextStepsFor(job.format).map(op => <Button key={op} variant="outline" size="sm" disabled={busy} onClick={() => onUseAsSource(job, op)}><RotateCcw className="mr-2 h-3 w-3" />{RENDER_OPS[op].label}</Button>)}</div></div>}
  </li>)}</ul>;
}
