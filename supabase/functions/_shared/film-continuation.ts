import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { createHash } from "node:crypto";
import { lastFrameOffset } from "./background-film-rules.ts";

function signature(params: Record<string, string>, secret: string) {
  return createHash("sha1").update(Object.keys(params).sort().map(k => `${k}=${params[k]}`).join("&") + secret).digest("hex");
}
// Only canonical, already inspected owner clips enter this helper; never fetch arbitrary client URLs.
export async function saveFilmContinuation(sb: SupabaseClient, userId: string, adId: string, scene: { id: string; index: number; prompt: Record<string, any> }) {
  const state = scene.prompt;
  const root = sb.storage.from("ugc-generated").getPublicUrl(`${userId}/`).data.publicUrl;
  if (state.status !== "done" || !state.videoUrl?.startsWith(root) || state.failureCode === "SOGNI_OUTPUT_WITHHELD") throw new Error("Use a completed, saved scene for its continuation frame.");
  const cloud = Deno.env.get("CLOUDINARY_CLOUD_NAME"), key = Deno.env.get("CLOUDINARY_API_KEY"), secret = Deno.env.get("CLOUDINARY_API_SECRET");
  if (!cloud || !key || !secret) throw new Error("Cloudinary is not connected for background continuation frames. Saved clips remain available.");
  const publicId = `ugc-continuation/${userId}/${adId}-${scene.index}-${Number(state.attempt || 0)}`;
  const params = { timestamp: String(Math.floor(Date.now() / 1000)), public_id: publicId, overwrite: "true" };
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append("file", state.videoUrl); form.append("api_key", key); form.append("signature", signature(params, secret));
  const uploaded = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/video/upload`, { method: "POST", body: form, signal: AbortSignal.timeout(60000) });
  if (!uploaded.ok) throw new Error(`Cloudinary continuation upload failed (HTTP ${uploaded.status}). Saved clips are preserved.`);
  const meta = await uploaded.json();
  try {
    const offset = lastFrameOffset(Number(meta.duration), Number(meta.frame_rate) || 24);
    const url = `https://res.cloudinary.com/${cloud}/video/upload/so_${offset}/${publicId}.png`;
    const frame = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!frame.ok || !frame.headers.get("content-type")?.startsWith("image/")) throw new Error(`Cloudinary continuation frame failed (HTTP ${frame.status}). Saved clips are preserved.`);
    const bytes = new Uint8Array(await frame.arrayBuffer());
    if (bytes.length < 100 || bytes.length > 10 * 1024 * 1024) throw new Error("The continuation frame was empty or too large.");
    const path = `${userId}/film-${adId}-scene-${scene.index + 1}-attempt-${Number(state.attempt || 0)}-end.png`;
    const { error } = await sb.storage.from("ugc-generated").upload(path, bytes, { contentType: "image/png", upsert: true });
    if (error) throw new Error("Could not save the background continuation frame.");
    const endFrameUrl = sb.storage.from("ugc-generated").getPublicUrl(path).data.publicUrl;
    const { error: saved } = await sb.from("video_scenes").update({ prompt: { ...state, endFrameUrl }, error_message: null }).eq("id", scene.id).eq("user_id", userId);
    if (saved) throw new Error("Could not record the background continuation frame.");
    return endFrameUrl;
  } finally {
    const cleanup = { timestamp: String(Math.floor(Date.now() / 1000)), public_id: publicId };
    const form = new FormData();
    for (const [k, v] of Object.entries(cleanup)) form.append(k, v);
    form.append("api_key", key); form.append("signature", signature(cleanup, secret));
    await fetch(`https://api.cloudinary.com/v1_1/${cloud}/video/destroy`, { method: "POST", body: form, signal: AbortSignal.timeout(10000) }).catch(() => undefined);
  }
}