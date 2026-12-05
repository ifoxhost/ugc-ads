import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Info, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Slider } from "@/components/ui/slider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { H3Lora, H3SceneSettings } from "../../../supabase/functions/_shared/h3-scene-rules";
import { loraRecommendations, loraStrength, moveLora } from "./lora-panel-rules";
type Selection = NonNullable<H3SceneSettings["loras"]>;

function StrengthInput({ entry, value, disabled, onChange }: { entry: H3Lora; value: number; disabled: boolean; onChange: (strength: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <div className="flex h-[42px] w-[70px] shrink-0 overflow-hidden rounded-[6px] border border-input">
    <Input type="number" aria-label={`${entry.name} strength value`} min={entry.min} max={entry.max} step={entry.step} value={text} disabled={disabled} className="h-full min-w-0 rounded-none border-0 px-2 py-0 text-center text-sm font-semibold shadow-none focus-visible:ring-inset" onChange={event => {
      setText(event.target.value);
      if (event.target.value !== "" && Number.isFinite(Number(event.target.value))) onChange(loraStrength(Number(event.target.value), entry));
    }} onBlur={() => { const next = text.trim() ? loraStrength(Number(text), entry) : value; setText(String(next)); onChange(next); }}/>
    <div className="grid w-6 shrink-0 grid-rows-2 border-l border-input">
      <Button type="button" variant="ghost" size="icon" title={`Increase ${entry.name} strength`} aria-label={`Increase ${entry.name} strength`} disabled={disabled || value >= entry.max} className="h-full w-full rounded-none border-b border-input p-0 text-muted-foreground" onClick={() => onChange(loraStrength(value + entry.step, entry))}><ChevronUp className="h-3 w-3"/></Button>
      <Button type="button" variant="ghost" size="icon" title={`Decrease ${entry.name} strength`} aria-label={`Decrease ${entry.name} strength`} disabled={disabled || value <= entry.min} className="h-full w-full rounded-none p-0 text-muted-foreground" onClick={() => onChange(loraStrength(value - entry.step, entry))}><ChevronDown className="h-3 w-3"/></Button>
    </div>
  </div>;
}

export default function H3LoraPanel({ catalog, selected, disabled, loading, error, onChange, onRefresh }: { catalog: H3Lora[]; selected: Selection; disabled: boolean; loading: boolean; error: string; onChange: (loras: Selection) => void; onRefresh: () => void }) {
  const available = catalog.filter(entry => !selected.some(item => item.id === entry.id));
  function strength(id: string, value: number) { onChange(selected.map(item => item.id === id ? { ...item, strength: value } : item)); }
  return <TooltipProvider><section aria-label="LoRAs" className="h3-lora-panel w-full max-w-[355px] border-t border-border bg-background text-foreground">
    <header className="flex h-9 items-center gap-2 px-[18px] text-sm text-muted-foreground"><SlidersHorizontal className="h-4 w-4"/><h3 className="text-sm font-semibold">LoRAs</h3><Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label="LoRA information" className="h-6 w-6 rounded-[3px] p-0"><Info className="h-4 w-4"/></Button></TooltipTrigger><TooltipContent>Popular Community Fine-Tunes</TooltipContent></Tooltip><Button type="button" variant="ghost" size="icon" title="Refresh H3 fine-tunes" aria-label="Refresh H3 fine-tunes" disabled={loading || disabled} onClick={onRefresh} className="ml-auto h-6 w-6 rounded-[3px] p-0"><RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`}/></Button></header>
    <div className="h3-lora-list max-h-[65vh] overflow-y-auto px-[18px]">
      {selected.map((item, index) => {
        const entry = catalog.find(lora => lora.id === item.id);
        const recommendation = entry ? loraRecommendations[entry.name] : undefined;
        return <div key={item.id} className="space-y-2 pb-4 pt-1">
          <div className="flex min-h-5 items-start gap-2 text-sm"><span className="mt-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-[3px] bg-secondary text-xs font-semibold text-muted-foreground">{index + 1}</span><h4 className="min-w-0 flex-1 break-words font-semibold text-muted-foreground">{entry?.name || "Unavailable fine-tune"}</h4><div className="flex shrink-0 gap-0.5">
            <Button type="button" variant="ghost" size="icon" title="Move up" aria-label={`Move ${entry?.name || item.id} up`} disabled={disabled || index === 0} onClick={() => onChange(moveLora(selected, index, -1))} className="h-5 w-5 rounded-[3px] p-0 text-muted-foreground"><ChevronUp className="h-3 w-3"/></Button>
            <Button type="button" variant="ghost" size="icon" title="Move down" aria-label={`Move ${entry?.name || item.id} down`} disabled={disabled || index === selected.length - 1} onClick={() => onChange(moveLora(selected, index, 1))} className="h-5 w-5 rounded-[3px] p-0 text-muted-foreground"><ChevronDown className="h-3 w-3"/></Button>
            <Button type="button" variant="ghost" size="icon" title="Remove fine-tune" aria-label={`Remove ${entry?.name || item.id}`} disabled={disabled} onClick={() => onChange(selected.filter(lora => lora.id !== item.id))} className="h-5 w-5 rounded-[3px] p-0 text-muted-foreground"><X className="h-3.5 w-3.5"/></Button>
          </div></div>
          {entry && <><div className="flex h-[42px] items-center gap-3"><StrengthInput entry={entry} value={item.strength} disabled={disabled} onChange={value => strength(item.id, value)}/><Slider className="h3-lora-slider" aria-label={`${entry.name} strength`} min={entry.min} max={entry.max} step={entry.step} value={[item.strength]} disabled={disabled} onValueChange={([value]) => { if (value !== undefined) strength(item.id, value); }}/></div><p className="pb-0.5 pt-2 text-xs text-muted-foreground">{recommendation ? `Recommended ${recommendation[0]} to ${recommendation[1]}` : `Range ${entry.min} to ${entry.max}`}</p></>}
        </div>;
      })}
      {loading && <p role="status" className="py-3 text-xs text-muted-foreground">Loading fine-tunes…</p>}
      {error && <p role="alert" className="py-3 text-xs text-destructive">{error}</p>}
      {!loading && !error && !catalog.length && <p className="py-3 text-xs text-muted-foreground">No compatible fine-tunes available.</p>}
    </div>
    {available.length > 0 && <div className="px-[18px] pb-4 pt-1"><Select value="" disabled={disabled || loading || selected.length >= 8} onValueChange={id => { const entry = available.find(item => item.id === id); if (entry) onChange([...selected, { id, strength: entry.default }]); }}><SelectTrigger aria-label="Add community fine-tune" className="h-8 rounded-[6px] text-xs"><SelectValue placeholder="Add community fine-tune"/></SelectTrigger><SelectContent>{available.map(entry => <SelectItem key={entry.id} value={entry.id}>{entry.name}</SelectItem>)}</SelectContent></Select></div>}
  </section></TooltipProvider>;
}
