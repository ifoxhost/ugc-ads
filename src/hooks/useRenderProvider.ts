import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

export interface RenderProvider { runpod: boolean; ready: boolean; maxReferences: number; partSeconds: number; joining: boolean; loading: boolean }
/** Which renderer new images and videos use. The server decides; the screens only hide controls that no longer apply. */
export function useRenderProvider(): RenderProvider {
  const { user } = useAuth();
  const { data, isLoading } = useQuery({
    queryKey: ["render-provider", user?.id],
    enabled: !!user,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke("ugc-studio", { body: { action: "provider-info" } });
      if (error || !data?.provider) throw new Error("Could not read the render settings.");
      return data as { provider: string; ready: boolean; maxReferences?: number; partSeconds?: number; joining?: boolean };
    },
  });
  const runpod = data?.provider === "runpod";
  return { runpod, ready: runpod ? data?.ready === true : true, maxReferences: data?.maxReferences || 3, partSeconds: data?.partSeconds || 5, joining: data?.joining !== false, loading: isLoading };
}
/** Likeness permission is asked for Seedream today, and for any render from people's photos on the new renderer. */
export function consentMissing(runpod: boolean, draft: { imageEngine?: string; seedreamConsent?: boolean; productImages: string[]; characterId?: string | null }) {
  return (runpod ? draft.productImages.length > 0 || !!draft.characterId : draft.imageEngine === "seedream") && draft.seedreamConsent !== true;
}
