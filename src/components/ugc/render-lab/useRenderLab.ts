import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { functionError } from "../studio-utils";
import type { RenderOp } from "../../../../supabase/functions/_shared/render-lab-rules";

export interface LabAccess { allowed: boolean; configured?: boolean; setup?: "missing" | "mismatch" | null; storageHost?: string; storageHostMatches?: boolean }
export interface LabJob {
  id: string; operation: RenderOp; prompt: string; aspect: string; seconds: number; seed: number; audioStart: number; videoStart: number;
  inputs: { name: string; source: string }[]; status: "submitting" | "queued" | "running" | "unknown" | "completed" | "failed"; error: string | null;
  format: "png" | "mp4" | null; bytes: number | null; createdAt: string; submittedAt: string | null; completedAt: string | null; resultUrl: string | null;
}
/** One piece of input media: a fresh upload, or something the owner already holds in this app. */
export type LabSource =
  | { kind: "upload"; file: File; preview: string; label: string }
  | { kind: "character"; characterId: string; index: number; preview: string; label: string }
  | { kind: "owned"; bucket: string; path: string; preview: string; label: string }
  | { kind: "render"; jobId: string; preview: string; label: string };
export interface LabHandoff { prompt?: string; aspect?: string; references?: string[]; characterId?: string | null }

export async function labCall<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("render-lab", { body });
  if (error || data?.error) throw new Error(await functionError(error, data));
  return data as T;
}

/** Whether this signed-in account may see the Render Lab. The decision is made on the server; admins only are even asked. */
export function useRenderLabAccess() {
  const { user, isAdmin, loading } = useAuth();
  const query = useQuery({
    queryKey: ["render-lab-access", user?.id],
    enabled: !!user && isAdmin,
    staleTime: 10 * 60 * 1000,
    retry: false,
    queryFn: async (): Promise<LabAccess> => { try { return await labCall<LabAccess>({ action: "access" }); } catch { return { allowed: false }; } },
  });
  const allowed = !!user && isAdmin && query.data?.allowed === true;
  return { allowed, access: allowed ? query.data! : null, loading: loading || (!!user && isAdmin && query.isLoading) };
}

export function useRenderLabHistory(enabled: boolean, userId?: string) {
  return useQuery({
    queryKey: ["render-lab-history", userId],
    enabled: enabled && !!userId,
    staleTime: 0,
    refetchInterval: 8 * 60 * 1000, // result links are short-lived
    queryFn: async () => (await labCall<{ jobs: LabJob[] }>({ action: "history" })).jobs,
  });
}
