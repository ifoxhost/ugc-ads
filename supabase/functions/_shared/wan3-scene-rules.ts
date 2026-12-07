// WAN 3 Uncensored (Sogni selector wan3.0-spicy-video) scene-video rules.
// It is a pay-as-you-go vendor model: every render draws on Premium Spark and
// frame anchors and loose references are mutually exclusive, so the two scene
// modes build separate workflow bodies.
import { enforceVisualQuality } from "./visual-quality.ts";

export const WAN3_SCENE_MODEL = "wan3.0-spicy-video";
export const WAN3_RATIOS = ["adaptive", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
export const WAN3_RESOLUTIONS = [480, 720, 1080] as const;
export type Wan3Resolution = (typeof WAN3_RESOLUTIONS)[number];
export const WAN3_REFERENCE_LIMITS = Object.freeze({ images: 10, videos: 5 });
export const WAN3_SPARK_PER_SECOND: Record<Wan3Resolution, number> = { 480: 16, 720: 32, 1080: 64 };

export function wan3DurationValid(seconds: number): boolean {
  return Number.isInteger(seconds) && seconds >= 2 && seconds <= 30;
}

export function wan3Ratio(aspectRatio: string): string {
  return (WAN3_RATIOS as readonly string[]).includes(aspectRatio) ? aspectRatio : "adaptive";
}

export function wan3Resolution(value: unknown): Wan3Resolution {
  const numeric = Number(value);
  return (WAN3_RESOLUTIONS as readonly number[]).includes(numeric) ? (numeric as Wan3Resolution) : 720;
}

/** Reference-video seconds are billed on top of the clip's own seconds. */
export function wan3SparkCost(resolution: Wan3Resolution, seconds: number, referenceSeconds = 0): number {
  return WAN3_SPARK_PER_SECOND[wan3Resolution(resolution)] * (seconds + Math.max(0, referenceSeconds));
}

export function wan3PremiumSparkMessage(premium: number): string {
  return `WAN 3 Uncensored bills Premium Spark only, and the connected Sogni account holds ${premium} Premium Spark. Buy Premium Spark in Sogni, then render this scene; no plan credit was charged.`;
}

export function wan3ScenePrompt(options: { prompt: string; referenceMode: boolean; referenceVideo: boolean }): string {
  if (!options.referenceMode) {
    return `Use the supplied image as the exact opening frame. Continue its character identity, wardrobe, pose, lighting and environment; change only what the scene direction requires. Scene direction: ${options.prompt}`;
  }
  return `Preserve Image 1 as the opening composition and each supplied character's identity, wardrobe, lighting and environment; change only what the scene direction requires. ${options.referenceVideo ? "Copy the motion from Video 1 without re-narrating its choreography." : ""} Scene direction: ${options.prompt}`;
}

export interface Wan3SceneBodyOptions {
  prompt: string;
  startImageUrl: string;
  aspectRatio: string;
  duration: number;
  imageUrls?: string[];
  referenceVideoUrl?: string | null;
  videoMode?: "first-frame" | "references";
  resolution?: unknown;
}

export function wan3SceneWorkflowBody(options: Wan3SceneBodyOptions): Record<string, unknown> {
  const duration = Math.floor(Number(options.duration));
  if (!wan3DurationValid(duration)) throw new Error("WAN 3 Uncensored clips must be a whole number of seconds between 2 and 30.");
  const referenceMode = options.videoMode === "references";
  const resolution = wan3Resolution(options.resolution);
  const ratio = wan3Ratio(options.aspectRatio);
  const hasVideo = referenceMode && Boolean(options.referenceVideoUrl);
  const prompt = enforceVisualQuality(
    wan3ScenePrompt({ prompt: options.prompt, referenceMode, referenceVideo: hasVideo }),
    true,
  );
  const args: Record<string, unknown> = {
    prompt,
    videoModel: WAN3_SCENE_MODEL,
    duration,
    ratio,
    targetResolution: resolution,
    generateAudio: true,
    expandPrompt: false,
  };
  const references: { kind: string; url: string }[] = [];
  if (referenceMode) {
    const images = [...new Set([options.startImageUrl, ...(options.imageUrls || [])])].slice(0, WAN3_REFERENCE_LIMITS.images);
    args.referenceImageIndices = images.map((_, index) => -(index + 1));
    if (hasVideo) args.referenceVideoIndices = [-1];
    references.push(...images.map(url => ({ kind: "image", url })));
    if (hasVideo) references.push({ kind: "video", url: String(options.referenceVideoUrl) });
  } else {
    // Frame anchors exclude loose references, so only the opening frame is sent.
    args.sourceImageIndex = -1;
    args.frameRole = "start";
    references.push({ kind: "image", url: options.startImageUrl });
  }
  return {
    input: { title: "Storyboard scene", steps: [{ id: "clip", toolName: referenceMode ? "generate_video" : "animate_photo", arguments: args }] },
    media_references: references,
    billing_mode: "tokens",
    token_type: "spark",
    confirm_cost: true,
    app_source: "ugc-ads-studio",
    safe_content_filter: false,
  };
}
