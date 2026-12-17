import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { StudioDraft } from "./studio-types";
import { useRenderProvider } from "@/hooks/useRenderProvider";
export default function ImageEnginePicker({draft,onChange,disabled=false}:{draft:StudioDraft;onChange:(patch:Partial<StudioDraft>)=>void;disabled?:boolean}) {
  const provider=useRenderProvider();
  const [premium,setPremium]=useState<number|null>(null);
  useEffect(()=>{if(provider.loading||provider.runpod)return;supabase.functions.invoke("ugc-studio",{body:{action:"wan3-access"}}).then(({data})=>{if(typeof data?.premium==="number")setPremium(data.premium);});},[provider.loading,provider.runpod]);
  const noPremium=premium!==null&&premium<=0;
  useEffect(()=>{if(noPremium&&draft.imageEngine==="seedream")onChange({imageEngine:"flux"});},[noPremium,draft.imageEngine]);
  if(provider.loading)return null;
  if(provider.runpod)return <div className="space-y-3"><p className="text-xs text-muted-foreground">Images use up to {provider.maxReferences} reference photos: your saved character first, then your uploaded photos.</p>{(draft.productImages.length>0||!!draft.characterId)&&<div className="flex items-start gap-3"><Checkbox id="likeness-consent" checked={draft.seedreamConsent===true} disabled={disabled} onCheckedChange={value=>onChange({seedreamConsent:value===true})}/><Label htmlFor="likeness-consent" className="text-xs leading-relaxed">I am 18 or older and have permission to use the people shown in these references.</Label></div>}</div>;
  return <div className="space-y-3"><Label>Image model</Label><div className="flex flex-wrap gap-2">{([["gemini","Gemini"],["flux","FLUX · fal.ai"],["seedream","Seedream 5.5 Uncensored · Sogni"]] as const).map(([value,label])=><Button key={value} disabled={disabled||(value==="seedream"&&noPremium)} title={value==="seedream"&&noPremium?"Needs Premium Spark — your Sogni account has none":undefined} variant={(draft.imageEngine||"gemini")===value?"secondary":"outline"} onClick={()=>onChange({imageEngine:value})}>{label}</Button>)}</div>{noPremium&&<p className="text-xs text-muted-foreground">Seedream is unavailable until Premium Spark is added to the Sogni account.</p>}{draft.imageEngine==="seedream"&&<div className="space-y-3 border-l-2 border-primary pl-4"><p className="text-xs text-muted-foreground">Premium Spark required on Sogni, including Unlimited plans. Provider terms and likeness consent still apply.</p><div className="flex items-start gap-3"><Checkbox id="seedream-consent" checked={draft.seedreamConsent===true} disabled={disabled} onCheckedChange={value=>onChange({seedreamConsent:value===true})}/><Label htmlFor="seedream-consent" className="text-xs leading-relaxed">I am 18 or older, have permission to use these likenesses, and will follow Sogni’s terms.</Label></div></div>}</div>;
}