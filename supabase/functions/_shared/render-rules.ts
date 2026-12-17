// Pure rules for the private render worker (v1 contract), shared by edge functions and tests.
// Nothing private lives here: keys and the worker endpoint stay in server-only modules.
export const RENDER_BUCKET = "ugc-renders";
export const RENDER_ASPECTS = ["16:9", "9:16", "1:1"] as const;
export const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp"] as const;
export const AUDIO_EXTS = ["mp3", "wav"] as const;
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const MEDIA_MAX_BYTES = 45 * 1024 * 1024;
export const PROMPT_MAX = 1600;
export const SEED_MAX = 2147483647;
export const OFFSET_MAX = 1800;
export const OWNED_IMAGE_BUCKETS = ["product-images", "generated-images", "ugc-generated"] as const;
export const SOURCE_BUCKETS = [...OWNED_IMAGE_BUCKETS, "character-references"] as const;

interface OpSpec { label: string; hint: string; minImages: number; maxImages: number; video: boolean; audio: boolean; format: "png" | "mp4"; imageLabel?: string }
export const RENDER_OPS = {
  image: { label: "Product still", hint: "A still image from your direction alone.", minImages: 0, maxImages: 0, video: false, audio: false, format: "png" },
  reference_image: { label: "Still from references", hint: "A new still that keeps 1–3 product or character photos recognisable.", minImages: 1, maxImages: 3, video: false, audio: false, format: "png", imageLabel: "Product / character photos" },
  text_video: { label: "Ad shot from text", hint: "A short video shot from your direction alone.", minImages: 0, maxImages: 0, video: false, audio: false, format: "mp4" },
  image_video: { label: "Animate a still", hint: "Bring one still image to life as a short shot.", minImages: 1, maxImages: 1, video: false, audio: false, format: "mp4", imageLabel: "Still to animate" },
  reference_video: { label: "Shot from references", hint: "A short shot that keeps 1–3 product or character photos recognisable.", minImages: 1, maxImages: 3, video: false, audio: false, format: "mp4", imageLabel: "Product / character photos" },
  video_video: { label: "Restyle a clip", hint: "Restyle an existing MP4 with a new look.", minImages: 0, maxImages: 0, video: true, audio: false, format: "mp4" },
  talk: { label: "Talking spokesperson", hint: "One portrait speaks your voiceover.", minImages: 1, maxImages: 1, video: false, audio: true, format: "mp4", imageLabel: "Portrait" },
  lip_sync: { label: "Lip-sync a clip", hint: "Match the mouth in an MP4 to your voiceover.", minImages: 0, maxImages: 0, video: true, audio: true, format: "mp4" },
} as const satisfies Record<string, OpSpec>;
export type RenderOp = keyof typeof RENDER_OPS;
export const RENDER_OP_IDS = Object.keys(RENDER_OPS) as RenderOp[];
export const isRenderOp = (value: unknown): value is RenderOp => typeof value === "string" && Object.prototype.hasOwnProperty.call(RENDER_OPS, value);
export const opSpec = (op: RenderOp): OpSpec => RENDER_OPS[op];

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UUID_ANY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Canonical lowercase version-4 UUID only. */
export const isUuidV4 = (value: unknown): value is string => typeof value === "string" && UUID_V4.test(value);

const INPUT_NAME = /^(image[0-2]\.(png|jpg|jpeg|webp)|source\.(mp4|mp3|wav))$/;
const RESULT_NAME = /^result\.(png|mp4)$/;
export const isInputName = (name: string) => INPUT_NAME.test(name);
export const resultName = (op: RenderOp) => `result.${RENDER_OPS[op].format}`;
export function inputName(kind: "image" | "video" | "audio", index: number, ext: string): string {
  const e = ext.toLowerCase();
  const name = kind === "image" ? `image${index}.${e}` : `source.${kind === "video" ? "mp4" : e}`;
  if (!isInputName(name) || (kind === "audio" && !(AUDIO_EXTS as readonly string[]).includes(e)) || (kind === "video" && e !== "mp4")) throw new Error("Unsupported input file.");
  return name;
}
/** The only storage paths ever signed for the worker: {owner}/{request}/{known file name}. */
export function renderPath(userId: string, requestId: string, name: string): string {
  if (!UUID_ANY.test(userId) || !isUuidV4(requestId) || !(isInputName(name) || RESULT_NAME.test(name))) throw new Error("Invalid render path.");
  return `${userId}/${requestId}/${name}`;
}
export const inputKind = (name: string): "image" | "video" | "audio" => name.startsWith("image") ? "image" : name.endsWith(".mp4") ? "video" : "audio";
export const inputMaxBytes = (name: string) => inputKind(name) === "image" ? IMAGE_MAX_BYTES : MEDIA_MAX_BYTES;

export interface RenderSpec { operation: unknown; prompt: unknown; aspect: unknown; seconds: unknown; seed: unknown; audioStart: unknown; videoStart: unknown; imageCount: number; hasVideo: boolean; hasAudio: boolean; consent: boolean }
const wholeIn = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
export function renderSpecError(s: RenderSpec): string | null {
  if (!isRenderOp(s.operation)) return "Choose what to make.";
  const op = RENDER_OPS[s.operation];
  if (typeof s.prompt !== "string" || !s.prompt.trim()) return "Add a direction.";
  if (s.prompt.trim().length > PROMPT_MAX) return `Keep the direction under ${PROMPT_MAX} characters.`;
  if (!(RENDER_ASPECTS as readonly unknown[]).includes(s.aspect)) return "Choose 16:9, 9:16 or 1:1.";
  if (!wholeIn(s.seconds, 1, 5)) return "Shot length is 1 to 5 whole seconds.";
  if (!wholeIn(s.seed, 0, SEED_MAX)) return `Seed must be a whole number from 0 to ${SEED_MAX}.`;
  if (!wholeIn(s.audioStart, 0, OFFSET_MAX) || !wholeIn(s.videoStart, 0, OFFSET_MAX)) return `Offsets are whole seconds from 0 to ${OFFSET_MAX}.`;
  if (s.imageCount < op.minImages || s.imageCount > op.maxImages) return op.maxImages === 0 ? `${op.label} does not take images.` : op.minImages === op.maxImages ? `${op.label} needs exactly ${op.minImages} image.` : `${op.label} needs ${op.minImages} to ${op.maxImages} images.`;
  if (s.hasVideo !== op.video) return op.video ? `${op.label} needs a source MP4.` : `${op.label} does not take a video.`;
  if (s.hasAudio !== op.audio) return op.audio ? `${op.label} needs a voiceover (MP3 or WAV).` : `${op.label} does not take audio.`;
  if ((s.imageCount > 0 || s.hasVideo || s.hasAudio) && s.consent !== true) return "Confirm you have the rights to use this media.";
  return null;
}

export interface WorkerJob { requestId: string; operation: RenderOp; prompt: string; aspect: string; seconds: number; seed: number; audioStart: number; videoStart: number; images: string[]; video: string | null; audio: string | null; upload: string }
/** The exact worker request. Unused offsets are 0, unused media null/[] and no extra keys are ever added. */
export function buildWorkerPayload(j: WorkerJob) {
  const op = RENDER_OPS[j.operation];
  const error = renderSpecError({ operation: j.operation, prompt: j.prompt, aspect: j.aspect, seconds: j.seconds, seed: j.seed, audioStart: j.audioStart, videoStart: j.videoStart, imageCount: j.images.length, hasVideo: !!j.video, hasAudio: !!j.audio, consent: true });
  if (error) throw new Error(error);
  if (!isUuidV4(j.requestId)) throw new Error("Invalid request id.");
  if (!j.upload) throw new Error("Missing result upload.");
  return {
    input: {
      version: 1, action: "render", request_id: j.requestId, operation: j.operation, prompt: j.prompt.trim(), aspect: j.aspect,
      seconds: j.seconds, seed: j.seed, audio_start: op.audio ? j.audioStart : 0, video_start: op.video ? j.videoStart : 0,
      images: [...j.images], video: op.video ? j.video : null, audio: op.audio ? j.audio : null, upload: j.upload,
    },
    policy: { executionTimeout: 900000, ttl: 1800000 },
  };
}

export type Sniffed = "png" | "jpeg" | "webp" | "mp4" | "mp3" | "wav";
/** Identify a file by its leading bytes rather than trusting its name or declared type. */
export function sniffMedia(b: Uint8Array): Sniffed | null {
  const ascii = (from: number, text: string) => b.length >= from + text.length && [...text].every((c, i) => b[from + i] === c.charCodeAt(0));
  if (b.length >= 4 && b[0] === 0x89 && ascii(1, "PNG")) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "webp";
  if (ascii(0, "RIFF") && ascii(8, "WAVE")) return "wav";
  if (ascii(4, "ftyp")) return "mp4";
  if (ascii(0, "ID3") || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return "mp3";
  return null;
}
export function nameMatchesContent(name: string, sniffed: Sniffed | null): boolean {
  const ext = name.split(".").pop() || "";
  return !!sniffed && (ext === sniffed || ((ext === "jpg" || ext === "jpeg") && sniffed === "jpeg"));
}

/** An image in one of the app's own buckets is reusable only from the caller's own folder. */
export function ownedObjectError(bucket: string, path: string, userId: string): string | null {
  if (!(OWNED_IMAGE_BUCKETS as readonly string[]).includes(bucket)) return "That image is not in this app's storage.";
  if (!path.startsWith(`${userId}/`) || path.includes("..") || path.includes("//") || path.length > 400) return "That image does not belong to your account.";
  if (!(IMAGE_EXTS as readonly string[]).includes((path.split(".").pop() || "").toLowerCase())) return "Use a PNG, JPG or WEBP image.";
  return null;
}
/** Turn one of the app's public image links into a bucket + path, or null for anything else (no arbitrary URLs). */
export function ownedPublicObject(url: string, userId: string, storageOrigin: string): { bucket: string; path: string } | null {
  try {
    const u = new URL(url);
    if (u.origin !== new URL(storageOrigin).origin) return null;
    const m = u.pathname.match(/^\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
    if (!m) return null;
    const bucket = m[1], path = decodeURIComponent(m[2]);
    return ownedObjectError(bucket, path, userId) ? null : { bucket, path };
  } catch { return null; }
}

/** Signed links must point at this project's storage, this bucket and exactly the expected path. */
export function signedUrlMatches(url: string, storageOrigin: string, kind: "read" | "upload", path: string): boolean {
  try {
    const u = new URL(url);
    const expected = `/storage/v1/object/${kind === "read" ? "sign" : "upload/sign"}/${RENDER_BUCKET}/${path}`;
    return u.origin === new URL(storageOrigin).origin && decodeURIComponent(u.pathname) === expected && !!u.searchParams.get("token");
  } catch { return false; }
}

export const JOB_STATUSES = ["staging", "submitting", "queued", "running", "unknown", "completed", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const IN_FLIGHT: readonly JobStatus[] = ["submitting", "queued", "running", "unknown"];
export const isInFlight = (s: string) => (IN_FLIGHT as readonly string[]).includes(s);
const NEXT: Record<JobStatus, readonly JobStatus[]> = {
  staging: ["submitting"],
  submitting: ["queued", "failed", "unknown"],
  queued: ["running", "completed", "failed"],
  running: ["queued", "completed", "failed"],
  unknown: ["failed"],
  completed: [],
  failed: [],
};
/** A job is sent to the worker at most once: nothing ever returns to staging or submitting. */
export const canTransition = (from: JobStatus, to: JobStatus) => NEXT[from].includes(to);


/** Worker shots are 1–5 whole seconds; longer shots are rendered as ordered parts and joined. */
export const PART_SECONDS = 5;
export interface RenderPart { index: number; start: number; seconds: number }
export function planParts(totalSeconds: number): RenderPart[] {
  if (!Number.isInteger(totalSeconds) || totalSeconds < 1) throw new Error("A shot needs a whole number of seconds, at least 1.");
  const count = Math.ceil(totalSeconds / PART_SECONDS);
  const parts = Array.from({ length: count }, (_, index) => ({ index, start: index * PART_SECONDS, seconds: Math.min(PART_SECONDS, totalSeconds - index * PART_SECONDS) }));
  if (parts[parts.length - 1].start > OFFSET_MAX) throw new Error(`This is longer than the renderer supports (${Math.floor((OFFSET_MAX + PART_SECONDS) / 60)} minutes). Shorten it before rendering; nothing was started or charged.`);
  return parts;
}
/** The worker takes 1–3 reference images: the first character photo, the first product photo, then the rest alternately. */
export const MAX_REFERENCES = 3;
export function pickReferences<T>(product: T[], character: T[], max = MAX_REFERENCES): { used: T[]; dropped: number } {
  const ordered: T[] = [];
  for (let i = 0; i < Math.max(product.length, character.length); i++) { if (i < character.length) ordered.push(character[i]); if (i < product.length) ordered.push(product[i]); }
  return { used: ordered.slice(0, max), dropped: Math.max(0, ordered.length - max) };
}
// Worker-sized versions of the project's shared quality guidance (the prompt limit is 1,600 characters).
export const REALISM_SHORT = "Photorealistic, natural skin texture and true colours, plausible lighting; consistent face, eyes, teeth and body proportions; five correct fingers per hand; no extra limbs, warped faces or waxy skin.";
export const MOTION_SHORT = "Restrained natural movement, stable anatomy and face across frames, natural blinking and lip motion, smooth camera; no flicker, morphing or jitter.";
export const IDENTITY_SHORT = "Keep every referenced person and product exactly recognisable: same face, hair, skin tone, build, clothing, packaging and colours; change only what the direction asks. One coherent frame, no collage or text.";
export const FRAME_SHORT = "Continue exactly from the supplied opening frame: same identity, wardrobe, lighting and environment.";
/** Guidance is always kept whole; only an over-long direction is shortened, at a sentence end, and reported. */
export function fitPrompt(direction: string, guidance: string[], max = PROMPT_MAX): { prompt: string; trimmed: boolean } {
  const tail = guidance.map(g => g.trim()).filter(Boolean).join(" ");
  const text = direction.replace(/\s+/g, " ").trim();
  if (!text) throw new Error("Add a direction.");
  const budget = max - tail.length - (tail ? 1 : 0);
  if (budget < 200) throw new Error("The render guidance leaves no room for a direction.");
  if (text.length <= budget) return { prompt: tail ? `${text}\n${tail}` : text, trimmed: false };
  const cut = text.slice(0, budget);
  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  const kept = (stop > budget * 0.5 ? cut.slice(0, stop + 1) : cut.slice(0, Math.max(cut.lastIndexOf(" "), budget - 40))).trim();
  return { prompt: tail ? `${kept}\n${tail}` : kept, trimmed: true };
}
export const aspectError = (aspect: string) => (RENDER_ASPECTS as readonly string[]).includes(aspect) ? null : "This renderer supports 16:9, 9:16 and 1:1. Choose one of those; nothing was started or charged.";

/** Voiceover length from the file itself (WAV header, or MP3 frame headers). */
export function audioDuration(b: Uint8Array): number | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o: number) => o + 4 <= b.length ? String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]) : "";
  if (tag(0) === "RIFF" && tag(8) === "WAVE") {
    let byteRate = 0;
    for (let o = 12; o + 8 <= b.length;) {
      const id = tag(o), size = view.getUint32(o + 4, true);
      if (id === "fmt " && o + 20 <= b.length) byteRate = view.getUint32(o + 16, true);
      if (id === "data") { const bytes = Math.min(size, b.length - o - 8) || b.length - o - 8; return byteRate > 0 && bytes > 0 ? bytes / byteRate : null; }
      o += 8 + size + (size % 2);
    }
    return null;
  }
  let o = 0;
  if (tag(0).startsWith("ID3") && b.length > 10) o = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
  for (; o + 4 <= b.length && o < 65536 + 10; o++) {
    if (b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) continue;
    const version = (b[o + 1] >> 3) & 3, layer = (b[o + 1] >> 1) & 3, rateIndex = (b[o + 2] >> 4) & 15, sampleIndex = (b[o + 2] >> 2) & 3;
    if (version === 1 || layer !== 1 || rateIndex === 0 || rateIndex === 15 || sampleIndex === 3) continue;
    const v1 = version === 3;
    const kbps = (v1 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[rateIndex];
    const sampleRate = [44100, 48000, 32000][sampleIndex] / (v1 ? 1 : version === 2 ? 2 : 4);
    const samples = v1 ? 1152 : 576, mono = (b[o + 3] >> 6) === 3;
    const side = o + 4 + (v1 ? (mono ? 17 : 32) : (mono ? 9 : 17));
    if ((tag(side) === "Xing" || tag(side) === "Info") && (view.getUint32(side + 4) & 1) && side + 12 <= b.length) return view.getUint32(side + 8) * samples / sampleRate;
    return (b.length - o) * 8 / (kbps * 1000);
  }
  return null;
}

/** Cloudinary join of ordered parts: the first part is the base, each later part is spliced on in order. */
export function spliceTransformation(publicIds: string[]): string {
  if (publicIds.length < 2 || publicIds.some(id => !/^[A-Za-z0-9/_-]+$/.test(id))) throw new Error("Joining needs at least two saved parts.");
  return publicIds.slice(1).map(id => `l_video:${id.replace(/\//g, ":")},fl_splice/fl_layer_apply`).join("/");
}
