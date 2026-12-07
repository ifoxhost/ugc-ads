import { enforceVisualQuality } from "./visual-quality.ts";
import { sogniWorkflowError, sogniPauseCode } from "./sogni-workflow-error.ts";
import { PRISM_MODEL_ID, prismDimensions } from "./long-film.ts";
import { sogniResultCoordinates, sogniResultWithheld, SOGNI_OUTPUT_WITHHELD, withheldMessage } from "./sogni-result-rules.ts";
import { STORYBOARD_SELECTOR } from "./storyboard-rules.ts";
import { compatibleH3Loras, h3SceneModel, validateH3Loras, type H3SceneSettings } from "./h3-scene-rules.ts";
import { wan3PremiumSparkMessage, wan3SceneWorkflowBody } from "./wan3-scene-rules.ts";

const SOGNI_GATEWAY = "https://connector-gateway.lovable.dev/udc_sogni_ai";

export function sogniConfigured(): boolean {
  return Boolean(Deno.env.get("LOVABLE_API_KEY")?.trim() && Deno.env.get("UDC_SOGNI_AI_API_KEY")?.trim());
}

function safeProviderText(input: string): string {
  let text = input;
  for (const name of ["LOVABLE_API_KEY", "UDC_SOGNI_AI_API_KEY"]) {
    const value = Deno.env.get(name);
    if (value) text = text.split(value).join("[REDACTED]");
  }
  return text.replace(/(Bearer|Key)\s+[A-Za-z0-9_\-:.]+/gi, "$1 [REDACTED]").slice(0, 800);
}

export async function sogniSparkBalances(): Promise<{ premium: number; spark: number }> {
  const balance = await sogniRequest("/v4/account/balance", {}, "Sogni account");
  return {
    premium: Number(balance?.data?.spark?.premiumCredit ?? 0),
    spark: Number(balance?.data?.spark?.net ?? 0),
  };
}

async function sognoAccountHint(): Promise<string> {
  try {
    const [me, sparkBalances] = await Promise.all([
      sogniRequest("/v2/account/me", {}, "Sogni account").catch(() => null),
      sogniSparkBalances().catch(() => null),
    ]);
    const email = String(me?.data?.currentEmail || "").trim();
    const username = String(me?.data?.username || "").trim();
    const premium = sparkBalances?.premium ?? 0;
    const spark = sparkBalances?.spark ?? 0;
    if (!email && !username) return "";
    const who = [email, username && `username "${username}"`].filter(Boolean).join(", ");
    const balances = `holds ${premium} Premium Spark and ${spark} regular Spark`;
    const advice = premium > 0
      ? `${balances}, so this refusal is not about a missing Premium Spark balance`
      : `${balances}. Buy Premium Spark on that account, or reconnect the studio to the Sogni account that holds it`;
    return ` The connected Sogni account${who ? ` (${who})` : ""} ${advice}.`;
  } catch {
    return "";
  }
}

export async function sogniRequest(path: string, init: RequestInit = {}, model = "Prism") {
  if (!sogniConfigured()) throw new Error(`${model} is not connected. Connect Sogni and try again; no plan credit was charged.`);
  const response = await fetch(`${SOGNI_GATEWAY}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${Deno.env.get("LOVABLE_API_KEY")}`,
      "X-Connection-Api-Key": Deno.env.get("UDC_SOGNI_AI_API_KEY") || "",
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  if (!response.ok) {
    const safe = safeProviderText(text);
    console.error("Sogni Prism request failed", { status: response.status, body: safe });
    let providerMessage = "";
    try { providerMessage = JSON.parse(text)?.message || ""; } catch { /* response was not JSON */ }
    if (response.status === 402 || response.status === 403) {
      const base = safeProviderText(providerMessage) || `Sogni could not start ${model}. Check the Sogni plan, Premium Spark balance or required consent; no new plan credit was charged.`;
      const hint = /premium spark|vendor model/i.test(base) ? await sognoAccountHint() : "";
      const error = new Error(`${base}${hint} No plan credit was charged.`);
      Object.assign(error,{statusCode:response.status}); throw error;
    }
    if (response.status === 429) throw new Error("Sogni is rate-limiting new clips. Wait a moment, then resume the film; completed clips are preserved.");
    throw new Error(safeProviderText(providerMessage) || `Sogni Prism request failed (${response.status}).`);
  }
  return text ? JSON.parse(text) : {};
}

export function prismIdempotencyKey(adId: string, sceneIndex: number, attempt = 0): string {
  return `ugc-film-${adId}-scene-${sceneIndex}-attempt-${Math.max(0, Math.floor(Number(attempt || 0)))}`;
}

export function prismWorkflowBody(options: {
  adId: string;
  sceneIndex: number;
  prompt: string;
  duration: number;
  imageUrls: string[];
  aspectRatio: string;
}): Record<string, unknown> {
  const references = options.imageUrls.slice(0, 9);
  const dimensions = prismDimensions(options.aspectRatio);
  return {
    input: {
      title: `UGC long film ${options.adId} · scene ${options.sceneIndex + 1}`,
      steps: [{
        id: "clip",
        toolName: "generate_video",
        arguments: {
          prompt: enforceVisualQuality(options.prompt.slice(0, 5600), true),
          modelId: PRISM_MODEL_ID,
          duration: options.duration,
          referenceImageIndices: references.map((_, index) => -(index + 1)),
          ...dimensions,
          generateAudio: true,
        },
      }],
    },
    media_references: references.map(url => ({ kind: "image", url })),
    billing_mode: "tokens",
    token_type: "spark",
    app_source: "ugc-ads-studio",
    confirm_cost: true,
    safe_content_filter: false,
  };
}

export async function submitPrismClip(options: {
  adId: string;
  sceneIndex: number;
  prompt: string;
  duration: number;
  imageUrls: string[];
  aspectRatio: string;
  attempt?: number;
}): Promise<{ workflowId: string }> {
  const references = options.imageUrls.slice(0, 9);
  if (!references.length) throw new Error("Prism needs at least one product or character reference image.");
  const attempt = Math.max(0, Math.floor(Number(options.attempt || 0)));
  const payload = await sogniRequest("/v1/creative-agent/workflows", {
    method: "POST",
    headers: { "Idempotency-Key": prismIdempotencyKey(options.adId, options.sceneIndex, attempt) },
    body: JSON.stringify(prismWorkflowBody(options)),
  });
  const workflowId = payload?.data?.workflow?.workflowId;
  if (typeof workflowId !== "string" || !workflowId) throw new Error("Sogni did not return a Prism job. No plan credit was charged.");
  return { workflowId };
}

export async function inspectSogniArtifact(artifact: unknown, model: string): Promise<string | null> {
  const target = sogniResultCoordinates(artifact);
  if (!target) return null;
  const payload = await sogniRequest(`/v2/projects/${encodeURIComponent(target.projectId)}`, {}, model);
  return sogniResultWithheld(payload?.data?.project, target.resultId) ? withheldMessage(model) : null;
}

export async function loadH3Loras(mode: "first-frame" | "references") {
  const model = h3SceneModel(mode);
  return compatibleH3Loras(await sogniRequest(`/v1/loras/comfy?modelId=${encodeURIComponent(model)}`, {}, "H3 fine-tunes"), model);
}

export function storyboardWorkflowBody(options: H3SceneSettings & { prompt: string; startImageUrl: string; aspectRatio: string; duration: number; imageUrls?: string[] }) {
  const referenceMode = options.videoMode === "references";
  const images = [...new Set([options.startImageUrl, ...(referenceMode ? options.imageUrls || [] : [])])].slice(0, 9);
  const loras = options.loras || [];
  const triggers = [loras.some(l => l.id === "h3-realism-people" && l.strength !== 0) ? "r34l1sm" : "", loras.some(l => l.id === "h3-vh5tape-vhs" && l.strength !== 0) ? "vh5tape" : ""].filter(Boolean).join(", ");
  const prompt = referenceMode ? `Use <Picture 1> as the opening composition reference. Preserve each supplied character's identity, wardrobe, lighting and environment; change only what the scene direction requires. ${options.referenceVideoUrl ? "Use <Video 1> as a loose character and motion reference, not a replacement scene." : ""} Scene direction: ${options.prompt}` : `Use the supplied image as the exact opening frame. Continue its character identity, wardrobe, pose, lighting and environment; change only what the scene direction requires. Scene direction: ${options.prompt}`;
  return {
    input: { title: "Storyboard scene", steps: [{ id: "clip", toolName: referenceMode ? "generate_video" : "animate_photo", arguments: {
      videoModel: referenceMode ? "minimax-h3-r2v" : STORYBOARD_SELECTOR,
      ...(referenceMode ? { referenceImageIndices: images.map((_, i) => -(i + 1)), ...(options.referenceVideoUrl ? { referenceVideoIndices: [-1] } : {}) } : { sourceImageIndex: -1 }), duration: options.duration,
      ...(loras.length ? { loras: loras.map(l => l.id), loraStrengths: loras.map(l => l.strength) } : {}),
      prompt: `${triggers ? `${triggers}, ` : ""}${referenceMode ? "" : "How the reference pictures align with the target video — Picture 1 aligns with the 0.00-second mark of the target video.\n\n"}integrated_multimodal_description: [Shot 1] ${enforceVisualQuality(prompt, true)}\noverall_soundscape: Natural scene sound and any dialogue explicitly requested in the scene direction.\nnon_diegetic_music: None.`,
      ...prismDimensions(options.aspectRatio), generateAudio: true,
    } }] },
    media_references: [...images.map(url => ({ kind: "image", url })), ...(referenceMode && options.referenceVideoUrl ? [{ kind: "video", url: options.referenceVideoUrl }] : [])],
    billing_mode: "tokens", token_type: "spark", confirm_cost: true, app_source: "ugc-ads-studio",
    safe_content_filter: false,
  };
}

export async function submitStoryboardClip(options: H3SceneSettings & { adId: string; sceneIndex: number; attempt: number; prompt: string; startImageUrl: string; aspectRatio: string; duration: number; imageUrls?: string[] }) {
  const wan3 = options.videoEngine === "wan3";
  if (wan3) {
    if (options.loras?.length) throw new Error("Community fine-tunes apply to MiniMax H3 scenes only. Remove them before rendering with WAN 3 Uncensored.");
    const { premium } = await sogniSparkBalances();
    if (premium <= 0) throw new Error(wan3PremiumSparkMessage(premium));
  } else if (options.loras?.length) {
    validateH3Loras(options.loras, await loadH3Loras(options.videoMode || "first-frame"));
  }
  const body = wan3 ? wan3SceneWorkflowBody(options) : storyboardWorkflowBody(options);
  const payload = await sogniRequest("/v1/creative-agent/workflows", { method: "POST", headers: { "Idempotency-Key": prismIdempotencyKey(options.adId, options.sceneIndex, options.attempt) }, body: JSON.stringify(body) });
  const workflowId = payload?.data?.workflow?.workflowId;
  if (typeof workflowId !== "string" || !workflowId) throw new Error("Sogni did not return a scene job. No plan credit was charged.");
  return { workflowId };
}

export async function renewSogniResultUrl(url: string): Promise<string> {
  const target = sogniResultCoordinates({ url });
  if (!target) return url;
  const params = new URLSearchParams({ jobId: target.projectId, type: "complete" });
  params.set(target.kind === "image" ? "imageId" : "id", target.resultId);
  const endpoint = target.kind === "image" ? "image" : "media";
  const payload = await sogniRequest(`/v1/${endpoint}/downloadUrl?${params}`, {}, "result download");
  const renewed = payload?.data?.downloadUrl;
  if (typeof renewed !== "string" || !renewed.startsWith("https://")) throw new Error("Sogni did not return a renewed download address.");
  return renewed;
}

export async function checkPrismClip(workflowId: string): Promise<
  { state: "running"; status: string } | { state: "done"; videoUrl: string } | { state: "failed"; error: string; code?: string; paused?: boolean }
> {
  const payload = await sogniRequest(`/v1/creative-agent/workflows/${encodeURIComponent(workflowId)}`);
  const workflow = payload?.data?.workflow || payload?.workflow;
  const status = String(workflow?.status || "queued").toLowerCase();
  if (["completed", "partial_failure"].includes(status)) {
    const steps = Array.isArray(workflow?.steps) ? workflow.steps : [];
    const stepArtifacts = steps.flatMap((step: { artifacts?: unknown[] }) => Array.isArray(step?.artifacts) ? step.artifacts : []);
    const artifacts = [...stepArtifacts, ...(Array.isArray(workflow?.artifacts) ? workflow.artifacts : [])];
    const artifact = artifacts.find((item: { url?: unknown; type?: string; kind?: string }) => typeof item?.url === "string" && (!item.type && !item.kind || /video|mp4/i.test(`${item.type || ""} ${item.kind || ""}`)) || typeof item?.url === "string" && /\.mp4(?:\?|$)/i.test(item.url));
    const url = artifact?.url;
    if (typeof url === "string" && url) {
      const withheld = await inspectSogniArtifact(artifact, "Prism scene");
      if (withheld) return { state: "failed", error: withheld, code: SOGNI_OUTPUT_WITHHELD };
      return { state: "done", videoUrl: url };
    }
    if (status === "partial_failure") return { state: "failed", error: "Prism finished without a usable scene video. Resume to retry this scene." };
  }
  if (status === "completed") return { state: "failed", error: "Prism completed without a video file. Resume to retry this scene." };
  if (["failed", "cancelled", "canceled", "partial_failure"].includes(status)) {
    const waiting = workflow?.waitingReason ? ` (${workflow.waitingReason})` : "";
    return { state: "failed", error: safeProviderText(sogniWorkflowError(workflow) || `Prism could not finish this scene${waiting}. Resume to retry; other completed scenes are preserved.`) };
  }
  if (status === "waiting_for_user") return { state: "failed", paused: true, code: sogniPauseCode(workflow?.waitingReason), error: safeProviderText(sogniWorkflowError(workflow) || `Sogni paused this scene (${workflow?.waitingReason || "action required"}). Complete the required action in Sogni, then resume the existing scene.`) };
  return { state: "running", status };
}

/** Explicit owner Resume only; never approves safety, likeness or cost reviews. */
export async function resumePrismCapacityPause(workflowId: string): Promise<void> {
  await sogniRequest(`/v1/creative-agent/workflows/${encodeURIComponent(workflowId)}/resume`, { method: "POST", body: JSON.stringify({ app_source: "ugc-ads-studio", token_type: "spark", billing_mode: "tokens" }) });
}

export async function cancelPrismClip(workflowId: string): Promise<void> {
  try {
    await sogniRequest(`/v1/creative-agent/workflows/${encodeURIComponent(workflowId)}/cancel`, { method: "POST", body: "{}" });
  } catch (error) {
    console.error("Could not cancel an uncharged Prism job", error instanceof Error ? error.message : "unknown");
  }
}
