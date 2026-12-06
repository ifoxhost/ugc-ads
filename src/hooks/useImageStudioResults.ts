import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { functionError } from "@/components/ugc/studio-utils";
import { imagePending, imageStatusUpdate, type ImageResult } from "@/components/ugc/image-result-rules";

export function useImageStudioResults(userId?: string) {
  const [results, setResults] = useState<ImageResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const wake = useRef<() => void>(() => {});
  const refresh = useCallback(() => wake.current(), []);
  useEffect(() => {
    setResults([]);
    if (!userId) { setLoading(false); return; }
    let disposed = false;
    let inFlight = false;
    let rerun = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoading(true);
    async function cycle() {
      if (disposed) return;
      if (inFlight) { rerun = true; return; }
      inFlight = true;
      try {
        const { data, error: fetchError } = await supabase.from("generated_ads")
          .select("id,status,generated_image_url,ad_copy,aspect_ratio,prompt_used")
          .eq("user_id", userId).is("deleted_at", null)
          .contains("ad_copy", { referenceImageStudio: true })
          .order("created_at", { ascending: false }).limit(100);
        if (disposed) return;
        if (fetchError) throw fetchError;
        const jobs: ImageResult[] = (data || []).map(row => {
          const copy = row.ad_copy as Record<string, unknown> | null;
          return { id: row.id, status: row.status || "processing", url: row.generated_image_url || undefined,
            ratio: row.aspect_ratio || "9:16", error: typeof copy?.error === "string" ? copy.error : undefined,
            stage: typeof copy?.pipelineStage === "string" ? copy.pipelineStage : undefined,
            prompt: typeof copy?.prompt === "string" ? copy.prompt : row.prompt_used || undefined };
        });
        setResults(jobs);
        setError(null);
        setLoading(false);
        const pending = jobs.filter(imagePending);
        for (let offset = 0; offset < pending.length && !disposed; offset += 4) {
          await Promise.all(pending.slice(offset, offset + 4).map(async job => {
            try {
              const { data: update, error: statusError } = await supabase.functions.invoke("ugc-studio", { body: { action: "image-status", adId: job.id } });
              if (disposed) return;
              if (statusError || (update?.error && !update?.status)) throw new Error(await functionError(statusError, update));
              if (!update?.status) throw new Error("No image status returned. Checking again shortly.");
              setResults(current => current.map(item => item.id === job.id ? imageStatusUpdate(item, update) : item));
            } catch (failure) {
              if (!disposed) setResults(current => current.map(item => item.id === job.id ? { ...item, error: failure instanceof Error ? failure.message : "Could not check image status", stage: "Status check interrupted · retrying" } : item));
            }
          }));
        }
      } catch (failure) {
        if (!disposed) setError(failure instanceof Error ? failure.message : "Could not fetch your images. Checking again shortly.");
      } finally {
        inFlight = false;
        if (!disposed) {
          setLoading(false);
          timer = setTimeout(() => void cycle(), rerun ? 0 : 8000);
          rerun = false;
        }
      }
    }
    const resume = () => { if (timer) clearTimeout(timer); void cycle(); };
    const visible = () => { if (document.visibilityState === "visible") resume(); };
    wake.current = resume;
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", visible);
    void cycle();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      wake.current = () => {};
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [userId]);
  return { results, loading, error, refresh };
}