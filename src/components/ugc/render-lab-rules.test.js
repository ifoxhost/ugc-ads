import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import * as R from "../../../supabase/functions/_shared/render-lab-rules";
import * as P from "../../../supabase/functions/_shared/render-lab-runpod";

const UID = "11111111-2222-4333-8444-555555555555";
const REQ = "0b9d2f6e-3c1a-4e7b-9a55-1f2e3d4c5b6a";
const base = { requestId: REQ, operation: "image", prompt: " A serum bottle on marble ", aspect: "16:9", seconds: 1, seed: 45, audioStart: 0, videoStart: 0, images: [], video: null, audio: null, upload: "https://x/up" };

describe("worker payload", () => {
  test("matches the exact contract with no extra keys", () => {
    const p = R.buildWorkerPayload(base);
    expect(p).toEqual({ input: { version: 1, action: "render", request_id: REQ, operation: "image", prompt: "A serum bottle on marble", aspect: "16:9", seconds: 1, seed: 45, audio_start: 0, video_start: 0, images: [], video: null, audio: null, upload: "https://x/up" }, policy: { executionTimeout: 900000, ttl: 1800000 } });
    expect(Object.keys(p)).toEqual(["input", "policy"]);
    expect(Object.keys(p.input)).toEqual(["version", "action", "request_id", "operation", "prompt", "aspect", "seconds", "seed", "audio_start", "video_start", "images", "video", "audio", "upload"]);
  });
  test("supports exactly the eight worker operations", () => {
    expect(R.RENDER_OP_IDS).toEqual(["image", "reference_image", "text_video", "image_video", "reference_video", "video_video", "talk", "lip_sync"]);
  });
  test("unused offsets are 0 and unused media stays null or empty", () => {
    const talk = R.buildWorkerPayload({ ...base, operation: "talk", seconds: 5, audioStart: 12, videoStart: 99, images: ["i"], audio: "a" }).input;
    expect([talk.audio_start, talk.video_start, talk.video, talk.audio]).toEqual([12, 0, null, "a"]);
    const restyle = R.buildWorkerPayload({ ...base, operation: "video_video", audioStart: 7, videoStart: 1800, video: "v" }).input;
    expect([restyle.audio_start, restyle.video_start, restyle.images, restyle.audio]).toEqual([0, 1800, [], null]);
    const sync = R.buildWorkerPayload({ ...base, operation: "lip_sync", audioStart: 3, videoStart: 4, video: "v", audio: "a" }).input;
    expect([sync.audio_start, sync.video_start]).toEqual([3, 4]);
  });
  test("rejects bad ids, seeds, prompts, lengths, offsets and input counts", () => {
    const bad = patch => () => R.buildWorkerPayload({ ...base, ...patch });
    expect(bad({ requestId: REQ.toUpperCase() })).toThrow();
    expect(bad({ requestId: "0b9d2f6e-3c1a-1e7b-9a55-1f2e3d4c5b6a" })).toThrow();
    expect(bad({ seed: 2147483648 })).toThrow();
    expect(bad({ seed: -1 })).toThrow();
    expect(bad({ seed: 1.5 })).toThrow();
    expect(bad({ prompt: "   " })).toThrow();
    expect(bad({ prompt: "x".repeat(1601) })).toThrow();
    expect(bad({ seconds: 6 })).toThrow();
    expect(bad({ seconds: 0 })).toThrow();
    expect(bad({ aspect: "4:5" })).toThrow();
    expect(bad({ operation: "talk", images: ["i"], audio: "a", audioStart: 1801 })).toThrow();
    expect(bad({ operation: "reference_image", images: [] })).toThrow();
    expect(bad({ operation: "reference_video", images: ["a", "b", "c", "d"] })).toThrow();
    expect(bad({ operation: "image_video", images: ["a", "b"] })).toThrow();
    expect(bad({ operation: "image", images: ["a"] })).toThrow();
    expect(bad({ operation: "lip_sync", video: "v" })).toThrow();
    expect(bad({ operation: "music" })).toThrow();
    expect(R.buildWorkerPayload({ ...base, seed: 2147483647, prompt: "x".repeat(1600) }).input.seed).toBe(2147483647);
  });
  test("media needs explicit rights confirmation", () => {
    const spec = { operation: "image_video", prompt: "p", aspect: "9:16", seconds: 3, seed: 1, audioStart: 0, videoStart: 0, imageCount: 1, hasVideo: false, hasAudio: false, consent: false };
    expect(R.renderSpecError(spec)).toMatch(/rights/);
    expect(R.renderSpecError({ ...spec, consent: true })).toBeNull();
  });
});

describe("signed paths", () => {
  test("only known file names inside the owner's request folder", () => {
    expect(R.renderPath(UID, REQ, "image0.png")).toBe(`${UID}/${REQ}/image0.png`);
    for (const ok of ["image2.webp", "image1.jpeg", "image1.jpg", "source.mp4", "source.mp3", "source.wav", "result.png", "result.mp4"]) expect(R.renderPath(UID, REQ, ok)).toContain(ok);
    for (const bad of ["image3.png", "image0.gif", "../x.png", "result.mov", "source.mov", "a/image0.png", "image0.PNG"]) expect(() => R.renderPath(UID, REQ, bad)).toThrow();
    expect(() => R.renderPath(UID, "not-a-uuid", "image0.png")).toThrow();
    expect(() => R.renderPath("../other", REQ, "image0.png")).toThrow();
  });
  test("users are never offered a result path as an input", () => {
    expect(R.isInputName("result.png")).toBe(false);
    expect(R.isInputName("result.mp4")).toBe(false);
    expect(() => R.inputName("image", 0, "gif")).toThrow();
    expect(() => R.inputName("audio", 0, "mp4")).toThrow();
    expect(R.inputName("audio", 0, "WAV")).toBe("source.wav");
  });
  test("signed links must be this project's storage, bucket and exact path", () => {
    const origin = "https://eqiwbtxomiskpekgrsph.supabase.co", path = `${UID}/${REQ}/image0.png`;
    expect(R.signedUrlMatches(`${origin}/storage/v1/object/sign/ugc-renders/${path}?token=t`, origin, "read", path)).toBe(true);
    expect(R.signedUrlMatches(`${origin}/storage/v1/object/upload/sign/ugc-renders/${UID}/${REQ}/result.mp4?token=t`, origin, "upload", `${UID}/${REQ}/result.mp4`)).toBe(true);
    expect(R.signedUrlMatches(`https://evil.example/storage/v1/object/sign/ugc-renders/${path}?token=t`, origin, "read", path)).toBe(false);
    expect(R.signedUrlMatches(`${origin}/storage/v1/object/sign/product-images/${path}?token=t`, origin, "read", path)).toBe(false);
    expect(R.signedUrlMatches(`${origin}/storage/v1/object/sign/ugc-renders/${path}`, origin, "read", path)).toBe(false);
    expect(R.signedUrlMatches(`${origin}/storage/v1/object/sign/ugc-renders/${path}?token=t`, origin, "upload", path)).toBe(false);
  });
  test("reused images must be the caller's own, from this app's storage", () => {
    const origin = "https://eqiwbtxomiskpekgrsph.supabase.co";
    expect(R.ownedPublicObject(`${origin}/storage/v1/object/public/product-images/${UID}/a.png`, UID, origin)).toEqual({ bucket: "product-images", path: `${UID}/a.png` });
    expect(R.ownedPublicObject(`${origin}/storage/v1/object/public/product-images/other/a.png`, UID, origin)).toBeNull();
    expect(R.ownedPublicObject(`https://cdn.example.com/a.png`, UID, origin)).toBeNull();
    expect(R.ownedPublicObject(`${origin}/storage/v1/object/public/character-references/${UID}/a.png`, UID, origin)).toBeNull();
    expect(R.ownedObjectError("product-images", `${UID}/../x/a.png`, UID)).toBeTruthy();
    expect(R.ownedObjectError("product-images", `${UID}/a.mp4`, UID)).toBeTruthy();
  });
  test("files are identified by content, not name", () => {
    const bytes = (...a) => new Uint8Array(a);
    const text = s => [...s].map(c => c.charCodeAt(0));
    expect(R.sniffMedia(bytes(0x89, ...text("PNG"), 0x0d, 0x0a))).toBe("png");
    expect(R.sniffMedia(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe("jpeg");
    expect(R.sniffMedia(bytes(...text("RIFF"), 0, 0, 0, 0, ...text("WEBP")))).toBe("webp");
    expect(R.sniffMedia(bytes(...text("RIFF"), 0, 0, 0, 0, ...text("WAVE")))).toBe("wav");
    expect(R.sniffMedia(bytes(0, 0, 0, 0x20, ...text("ftypisom")))).toBe("mp4");
    expect(R.sniffMedia(bytes(...text("ID3"), 4))).toBe("mp3");
    expect(R.sniffMedia(bytes(...text("<html>")))).toBeNull();
    expect(R.nameMatchesContent("image0.jpg", "jpeg")).toBe(true);
    expect(R.nameMatchesContent("image0.png", "jpeg")).toBe(false);
    expect(R.nameMatchesContent("source.mp4", null)).toBe(false);
  });
});

describe("job transitions", () => {
  test("a request is sent at most once and finished jobs never restart", () => {
    expect(R.canTransition("staging", "submitting")).toBe(true);
    for (const from of R.JOB_STATUSES) { expect(R.canTransition(from, "staging")).toBe(false); if (from !== "staging") expect(R.canTransition(from, "submitting")).toBe(false); }
    for (const to of R.JOB_STATUSES) { expect(R.canTransition("completed", to)).toBe(false); expect(R.canTransition("failed", to)).toBe(false); }
    expect(R.canTransition("unknown", "queued")).toBe(false);
    expect(R.canTransition("unknown", "failed")).toBe(true);
    expect(R.IN_FLIGHT).toEqual(["submitting", "queued", "running", "unknown"]);
  });
  test("accepted, rejected, rate-limited and ambiguous submissions", () => {
    expect(P.classifyRun({ status: 200, body: { id: "abc-123", status: "IN_QUEUE" } })).toEqual({ kind: "accepted", jobId: "abc-123" });
    expect(P.classifyRun({ status: 429, body: {} }).kind).toBe("rate_limited");
    for (const s of [400, 401, 403, 404, 422]) expect(P.classifyRun({ status: s, body: {} }).kind).toBe("rejected");
    for (const o of [{ networkError: true }, { status: 500 }, { status: 502 }, { status: 504 }, { status: 408 }, { status: 200, body: null }, { status: 200, body: { id: "" } }]) expect(P.classifyRun(o).kind).toBe("ambiguous");
  });
  test("status checks: pending and unreachable never fail or resend a job", () => {
    const exp = { requestId: REQ, format: "mp4" };
    expect(P.classifyStatus({ status: 200, body: { status: "IN_QUEUE" } }, exp).kind).toBe("queued");
    expect(P.classifyStatus({ status: 200, body: { status: "IN_PROGRESS" } }, exp).kind).toBe("running");
    for (const o of [{ networkError: true }, { status: 429 }, { status: 503 }, { status: 200, body: { status: "WEIRD" } }]) expect(P.classifyStatus(o, exp).kind).toBe("transient");
    expect(P.classifyStatus({ status: 404 }, exp).kind).toBe("missing");
    for (const s of ["FAILED", "CANCELLED", "TIMED_OUT"]) expect(P.classifyStatus({ status: 200, body: { status: s, error: "secret worker trace" } }, exp)).toEqual(expect.objectContaining({ kind: "failed" }));
    expect(JSON.stringify(P.classifyStatus({ status: 200, body: { status: "FAILED", error: "secret worker trace" } }, exp))).not.toContain("secret");
  });
  test("a completed job is accepted only with a matching, well-formed result", () => {
    const exp = { requestId: REQ, format: "mp4" }, sha = "a".repeat(64);
    const done = output => P.classifyStatus({ status: 200, body: { status: "COMPLETED", output } }, exp);
    expect(done({ version: 1, ok: true, request_id: REQ, format: "mp4", bytes: 10, sha256: sha })).toEqual({ kind: "verify", bytes: 10, sha256: sha, format: "mp4" });
    expect(done({ version: 1, ok: false, request_id: REQ, error: "boom" }).kind).toBe("failed");
    expect(done({ version: 2, ok: true, request_id: REQ, format: "mp4", bytes: 10, sha256: sha }).kind).toBe("failed");
    expect(done({ version: 1, ok: true, request_id: "other", format: "mp4", bytes: 10, sha256: sha }).kind).toBe("failed");
    expect(done({ version: 1, ok: true, request_id: REQ, format: "png", bytes: 10, sha256: sha }).kind).toBe("failed");
    expect(done({ version: 1, ok: true, request_id: REQ, format: "mp4", bytes: 0, sha256: sha }).kind).toBe("failed");
    expect(done({ version: 1, ok: true, request_id: REQ, format: "mp4", bytes: 10, sha256: "nope" }).kind).toBe("failed");
    expect(done(null).kind).toBe("failed");
    expect(P.resultVerified({ bytes: 10, sha256: sha }, { bytes: 10, sha256: sha })).toBe(true);
    expect(P.resultVerified({ bytes: 10, sha256: sha }, { bytes: 11, sha256: sha })).toBe(false);
    expect(P.resultVerified({ bytes: 10, sha256: sha }, { bytes: 10, sha256: "b".repeat(64) })).toBe(false);
  });
});

describe("setup and access", () => {
  test("missing or unexpected worker settings keep the lab off; no other provider is used", () => {
    expect(P.runpodConfig(undefined, undefined)).toEqual({ ok: false, reason: "missing" });
    expect(P.runpodConfig("key", "")).toEqual({ ok: false, reason: "missing" });
    expect(P.runpodConfig("key", "someotherendpoint")).toEqual({ ok: false, reason: "mismatch" });
    expect(P.runpodConfig("key", "npyysrpaenyf11")).toEqual({ ok: true, base: "https://api.runpod.ai/v2/npyysrpaenyf11", apiKey: "key" });
  });
  test("health is reduced to warm, cold or unavailable", () => {
    expect(P.healthSummary({ status: 200, body: { workers: { idle: 1 }, jobs: { inQueue: 2 } } })).toEqual({ state: "warm", waiting: 2 });
    expect(P.healthSummary({ status: 200, body: { workers: { idle: 0, ready: 0 }, jobs: {} } }).state).toBe("cold");
    expect(P.healthSummary({ networkError: true }).state).toBe("unavailable");
  });
  test("the owner id and worker settings never reach browser code", () => {
    const read = p => readFileSync(new URL(p, import.meta.url), "utf8");
    const browser = ["../../../supabase/functions/_shared/render-lab-rules.ts", "./render-lab/useRenderLab.ts", "./render-lab/RenderLabLink.tsx", "./render-lab/RenderLabInputs.tsx", "./render-lab/RenderLabHistory.tsx", "../../pages/RenderLab.tsx", "../Sidebar.tsx"].map(read).join("\n");
    expect(browser).not.toContain("7500fd3f");
    expect(browser).not.toContain("npyysrpaenyf11");
    expect(browser).not.toContain("render-lab-runpod");
    expect(browser).not.toMatch(/api\.runpod\.ai|SERVICE_ROLE/);
  });
  test("the server gates every action on the database owner check and never trusts a client id", () => {
    const fn = readFileSync(new URL("../../../supabase/functions/render-lab/index.ts", import.meta.url), "utf8");
    expect(fn.indexOf('rpc("is_render_lab_owner")')).toBeGreaterThan(-1);
    expect(fn.indexOf('rpc("is_render_lab_owner")')).toBeLessThan(fn.indexOf('action === "history"'));
    expect(fn).not.toMatch(/body\??\.user_?[iI]d/);
    expect(fn).not.toContain("7500fd3f");
    const sql = readFileSync(new URL("../../../drizzle/migrations/0005_render_lab.sql", import.meta.url), "utf8");
    expect(sql).toContain("7500fd3f-ba45-49ea-872e-98886092de8a");
    expect(sql).toMatch(/has_role\(\(SELECT auth\.uid\(\)\), 'admin'/);
  });
});
