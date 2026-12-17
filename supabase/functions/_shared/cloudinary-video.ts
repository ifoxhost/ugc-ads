// Non-generative finishing for multi-part shots: last-frame capture for continuity and joining parts in order.
import { createHash } from "node:crypto";
import { lastFrameOffset } from "./background-film-rules.ts";
import { spliceTransformation } from "./render-rules.ts";

export interface CloudEnv { cloud: string; key: string; secret: string }
export function cloudEnv(): CloudEnv | null {
  const cloud = Deno.env.get("CLOUDINARY_CLOUD_NAME"), key = Deno.env.get("CLOUDINARY_API_KEY"), secret = Deno.env.get("CLOUDINARY_API_SECRET");
  return cloud && key && secret ? { cloud, key, secret } : null;
}
export const CLOUD_MISSING = "Shots longer than 5 seconds are rendered in parts and joined, which needs the connected Cloudinary account. Connect it, or keep the shot to 5 seconds. Nothing was started or charged.";
function signature(params: Record<string, string>, secret: string) {
  return createHash("sha1").update(Object.keys(params).sort().map(k => `${k}=${params[k]}`).join("&") + secret).digest("hex");
}
export function signedDeliveryUrl(env: CloudEnv, transformation: string, publicId: string, ext: string): string {
  const toSign = `${transformation}/${publicId}.${ext}`;
  const sig = createHash("sha1").update(toSign + env.secret).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").slice(0, 8);
  return `https://res.cloudinary.com/${env.cloud}/video/upload/s--${sig}--/${toSign}`;
}
export async function cloudUploadVideo(env: CloudEnv, fileUrl: string, publicId: string): Promise<{ duration: number; frameRate: number }> {
  const params = { timestamp: String(Math.floor(Date.now() / 1000)), public_id: publicId, overwrite: "true" };
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append("file", fileUrl); form.append("api_key", env.key); form.append("signature", signature(params, env.secret));
  const uploaded = await fetch(`https://api.cloudinary.com/v1_1/${env.cloud}/video/upload`, { method: "POST", body: form, signal: AbortSignal.timeout(90000) });
  if (!uploaded.ok) throw new Error(`Cloudinary could not read a saved part (HTTP ${uploaded.status}). Saved parts are kept; it will be tried again.`);
  const meta = await uploaded.json();
  return { duration: Number(meta.duration), frameRate: Number(meta.frame_rate) || 24 };
}
export async function cloudLastFrame(env: CloudEnv, publicId: string, meta: { duration: number; frameRate: number }): Promise<Uint8Array> {
  const frame = await fetch(`https://res.cloudinary.com/${env.cloud}/video/upload/so_${lastFrameOffset(meta.duration, meta.frameRate)}/${publicId}.png`, { signal: AbortSignal.timeout(60000) });
  if (!frame.ok || !frame.headers.get("content-type")?.startsWith("image/")) throw new Error(`Cloudinary could not capture the continuation frame (HTTP ${frame.status}). Saved parts are kept; it will be tried again.`);
  const bytes = new Uint8Array(await frame.arrayBuffer());
  if (bytes.length < 100 || bytes.length > 10 * 1024 * 1024) throw new Error("The continuation frame was empty or too large.");
  return bytes;
}
export async function cloudJoin(env: CloudEnv, publicIds: string[]): Promise<Uint8Array> {
  const url = signedDeliveryUrl(env, spliceTransformation(publicIds), publicIds[0], "mp4");
  let last = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(90000) }).catch(() => null);
    last = res?.status || 0;
    if (res?.ok && res.headers.get("content-type")?.startsWith("video/")) {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length >= 1024) return bytes;
    } else await res?.body?.cancel();
    if (last && last !== 423 && last !== 420 && last < 500) break;
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error(`The rendered parts could not be joined yet (Cloudinary HTTP ${last || "unreachable"}). Every part is saved; joining will be tried again.`);
}
export async function cloudDestroy(env: CloudEnv, publicIds: string[]) {
  for (const publicId of publicIds) {
    const params = { timestamp: String(Math.floor(Date.now() / 1000)), public_id: publicId };
    const form = new FormData();
    for (const [k, v] of Object.entries(params)) form.append(k, v);
    form.append("api_key", env.key); form.append("signature", signature(params, env.secret));
    await fetch(`https://api.cloudinary.com/v1_1/${env.cloud}/video/destroy`, { method: "POST", body: form, signal: AbortSignal.timeout(10000) }).catch(() => undefined);
  }
}
