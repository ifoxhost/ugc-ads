import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export async function withFilmWorkerLease<T>(sb: SupabaseClient, userId: string, adId: string, work: () => Promise<T>): Promise<T> {
  const token = crypto.randomUUID();
  const { data, error } = await sb.rpc("claim_film_worker", { _ad_id: adId, _user_id: userId, _token: token });
  if (error) throw new Error("Could not claim film progress. Your saved jobs are preserved.");
  if (!data) throw Object.assign(new Error("Film progress is being updated. Refresh shortly."), { statusCode: 409 });
  try { return await work(); }
  finally {
    await sb.from("generated_ads").update({ film_worker_token: null, film_worker_until: null }).eq("id", adId).eq("user_id", userId).eq("film_worker_token", token);
  }
}