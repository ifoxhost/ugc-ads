// Image Studio settings; defaults mirror storyboard scene images (cinematic realism, full Seedream size, 9:16 draft ratio).
export const IMAGE_STYLES = {
  cinematic: "Natural detailed cinematic reference photograph, realistic lighting and anatomy.",
  lifestyle: "Authentic candid lifestyle photograph, natural daylight, true-to-life color.",
  studio: "Clean studio photograph, controlled soft lighting, crisp detail, neutral backdrop.",
  editorial: "High-end editorial magazine photograph, deliberate composition, refined color grade.",
} as const;
export type ImageStyle = keyof typeof IMAGE_STYLES;
export type ImageQuality = "full" | "draft";
export const IMAGE_STUDIO_DEFAULTS = { style: "cinematic" as ImageStyle, quality: "full" as ImageQuality, aspectRatio: "9:16" };
export const qualityScale = (q: ImageQuality) => (q === "draft" ? 0.5 : 1);
export const styledPrompt = (prompt: string, style: ImageStyle) => `${IMAGE_STYLES[style]}\n${prompt}`;
