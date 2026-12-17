import { test, expect, beforeEach } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import * as R from "../../../supabase/functions/_shared/render-rules.ts";
import * as P from "../../../supabase/functions/_shared/render-runpod.ts";
import { ensureRender, refreshRender, renderGate, RenderError } from "../../../supabase/functions/_shared/runpod-jobs.ts";
import { advanceRunpodAd, driveRunpodScene, processRunpodAds, startRunpodImage, startRunpodMotion, startRunpodTalk, urlSources } from "../../../supabase/functions/_shared/runpod-flows.ts";

// ---------- A mocked worker, storage and database: nothing here reaches a real service ----------
const BASE = "https://proj.example.co", UID = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const env = {};
globalThis.Deno = { env: { get: key => env[key] } };
const png = (n = 2000) => { const b = new Uint8Array(n); b.set([0x89, 0x50, 0x4e, 0x47]); return b; };
const mp4 = (n = 2000) => { const b = new Uint8Array(n); b.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]); return b; };
function wav(seconds) { const rate = 8000, data = Math.round(seconds * rate), b = new Uint8Array(44 + data), v = new DataView(b.buffer); const put = (o, s) => [...s].forEach((c, i) => b[o + i] = c.charCodeAt(0)); put(0, "RIFF"); v.setUint32(4, 36 + data, true); put(8, "WAVE"); put(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); put(36, "data"); v.setUint32(40, data, true); return b; }
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
let world;
function reset() {
  Object.assign(env, { SUPABASE_URL: BASE, UGC_RUNPOD_ENABLED: "true", UGC_RUNPOD_API_KEY: "test-key", UGC_RUNPOD_ENDPOINT_ID: P.EXPECTED_ENDPOINT_ID, CLOUDINARY_CLOUD_NAME: "cloud", CLOUDINARY_API_KEY: "k", CLOUDINARY_API_SECRET: "s", FAL_KEY: "a:b", SHOTSTACK_API_KEY: "shot" });
  world = { files: new Map(), tables: { ugc_render_jobs: [], generated_ads: [], notifications: [] }, runs: [], jobs: new Map(), credits: 0, admin: false, runAnswer: null, voiceSeconds: 7, shotstack: 0, cloudUploads: 0, joins: [] };
}
beforeEach(reset);
const put = (bucket, path, bytes, type = "image/png") => world.files.set(`${bucket}/${path}`, { bytes, type });
const field = (row, key) => key.split(/->>|->/).reduce((v, k) => v == null ? v : v[k], row);
function query(name) {
  const rows = world.tables[name], filters = []; let op = "select", payload = null;
  const run = async () => {
    if (op === "insert") { for (const item of [].concat(payload)) { if (item.id && rows.some(r => r.id === item.id)) return { data: null, error: { code: "23505" } }; rows.push({ status: "staging", ...item }); } return { data: [].concat(payload), error: null }; }
    const hit = rows.filter(r => filters.every(f => f(r)));
    if (op === "update") hit.forEach(r => Object.assign(r, payload));
    if (op === "delete") hit.forEach(r => rows.splice(rows.indexOf(r), 1));
    return { data: hit.map(r => structuredClone(r)), error: null };
  };
  const api = {
    select: () => api, insert: v => { op = "insert"; payload = v; return api; }, update: v => { op = "update"; payload = structuredClone(v); return api; }, delete: () => { op = "delete"; return api; },
    eq: (k, v) => { filters.push(r => field(r, k) === v); return api; }, in: (k, vs) => { filters.push(r => vs.includes(field(r, k))); return api; }, lt: (k, v) => { filters.push(r => field(r, k) != null && field(r, k) < v); return api; }, is: (k, v) => { filters.push(r => (field(r, k) ?? null) === v); return api; },
    order: () => api, limit: () => api, maybeSingle: () => run().then(r => ({ data: r.data?.[0] || null, error: r.error })), single: () => api.maybeSingle(), then: (a, b) => run().then(a, b),
  };
  return api;
}
const sb = {
  from: query,
  rpc: async (fn, args) => {
    if (fn === "has_role") return { data: world.admin, error: null };
    if (fn === "consume_credit") { world.credits += args._amount; return { data: true, error: null }; }
    if (fn === "claim_ugc_render") {
      const jobs = world.tables.ugc_render_jobs;
      if (jobs.filter(j => j.user_id === args._user_id && ["submitting", "queued", "running", "unknown"].includes(j.status)).length >= args._max) return { data: "busy", error: null };
      const job = jobs.find(j => j.id === args._id && j.user_id === args._user_id && j.status === "staging");
      if (!job) return { data: "taken", error: null };
      job.status = "submitting"; job.submitted_at = new Date().toISOString(); return { data: "claimed", error: null };
    }
    throw new Error(`unexpected rpc ${fn}`);
  },
  storage: { from: bucket => ({
    list: async prefix => ({ data: [...world.files.keys()].filter(k => k.startsWith(`${bucket}/${prefix}/`) && !k.slice(bucket.length + prefix.length + 2).includes("/")).map(k => ({ name: k.split("/").pop(), metadata: { size: world.files.get(k).bytes.length, mimetype: world.files.get(k).type } })), error: null }),
    remove: async paths => { paths.forEach(p => world.files.delete(`${bucket}/${p}`)); return { error: null }; },
    upload: async (path, bytes, o = {}) => { put(bucket, path, bytes, o.contentType); return { error: null }; },
    copy: async (from, to, o = {}) => { const f = world.files.get(`${bucket}/${from}`); if (!f) return { error: { message: "missing" } }; world.files.set(`${o.destinationBucket || bucket}/${to}`, f); return { error: null }; },
    download: async path => { const f = world.files.get(`${bucket}/${path}`); return f ? { data: new Blob([f.bytes]), error: null } : { data: null, error: { message: "missing" } }; },
    createSignedUrl: async path => ({ data: { signedUrl: `${BASE}/storage/v1/object/sign/${bucket}/${path}?token=t` } }),
    createSignedUrls: async paths => ({ data: paths.map(path => ({ path, signedUrl: `${BASE}/storage/v1/object/sign/${bucket}/${path}?token=t` })) }),
    createSignedUploadUrl: async path => ({ data: { signedUrl: `${BASE}/storage/v1/object/upload/sign/${bucket}/${path}?token=t`, token: "t" } }),
    getPublicUrl: path => ({ data: { publicUrl: `${BASE}/storage/v1/object/public/${bucket}/${path}` } }),
  }) },
};
const reply = (body, status = 200, type = "application/json") => new Response(typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body), { status, headers: { "content-type": type } });
/** The worker writes its result through the signed upload link it was given, then reports it. */
function finishJob(jobId, { ok = true, corrupt = false } = {}) {
  const input = world.jobs.get(jobId), path = decodeURIComponent(new URL(input.upload).pathname.split("/upload/sign/")[1]);
  const bytes = path.endsWith(".png") ? png() : mp4();
  world.files.set(path, { bytes, type: "x" });
  world.jobs.set(jobId, { ...input, done: { status: "COMPLETED", output: ok ? { version: 1, ok: true, request_id: input.request_id, format: path.endsWith(".png") ? "png" : "mp4", bytes: bytes.length, sha256: corrupt ? "0".repeat(64) : sha(bytes) } : { version: 1, ok: false } } });
}
const finishAll = () => [...world.jobs.entries()].filter(([, j]) => !j.done).forEach(([id]) => finishJob(id));
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.startsWith(`${BASE}/storage/v1/object/sign/`)) { const f = world.files.get(decodeURIComponent(new URL(url).pathname.split("/object/sign/")[1])); return f ? reply(f.bytes, 200, f.type) : reply("no", 404); }
  if (url.endsWith("/run")) {
    expect(url).toBe(`https://api.runpod.ai/v2/${P.EXPECTED_ENDPOINT_ID}/run`); expect(init.headers.Authorization).toBe("Bearer test-key");
    const body = JSON.parse(init.body); world.runs.push(body);
    if (world.runAnswer) return world.runAnswer();
    const id = `job-${world.runs.length}`; world.jobs.set(id, body.input); return reply({ id, status: "IN_QUEUE" });
  }
  if (url.includes("/status/")) { const job = world.jobs.get(url.split("/status/")[1]); return job ? reply(job.done || { status: "IN_PROGRESS" }) : reply({}, 404); }
  if (url.includes("api.cloudinary.com") && url.endsWith("/upload")) { world.cloudUploads++; return reply({ duration: 5, frame_rate: 24 }); }
  if (url.includes("api.cloudinary.com")) return reply({});
  if (url.includes("res.cloudinary.com") && url.endsWith(".png")) return reply(png(), 200, "image/png");
  if (url.includes("res.cloudinary.com") && url.endsWith(".mp4")) { world.joins.push(url); return reply(mp4(5000), 200, "video/mp4"); }
  if (url.startsWith("https://fal.run/")) return reply({ audio: { url: "https://fal.media/voice.wav" } });
  if (url === "https://fal.media/voice.wav") return reply(wav(world.voiceSeconds), 200, "audio/wav");
  if (url.includes("api.shotstack.io")) { world.shotstack++; return reply({ response: { id: "render-1" } }); }
  throw new Error(`unexpected request to ${new URL(url).host}`);
};
const ref = name => { put("product-images", `${UID}/${name}`, png()); return `${BASE}/storage/v1/object/public/product-images/${UID}/${name}`; };
const newAd = (copy = {}) => { const ad = { id: crypto.randomUUID(), user_id: UID, status: "processing", ad_copy: copy, aspect_ratio: "9:16", generated_image_url: null, generated_video_url: null, deleted_at: null }; world.tables.generated_ads.push(ad); return ad; };
const adRow = id => world.tables.generated_ads.find(a => a.id === id);
const request = (extra = {}) => ({ requestId: crypto.randomUUID(), userId: UID, purpose: "image", operation: "reference_image", prompt: "A mug on a desk", aspect: "9:16", seconds: 1, images: [{ kind: "object", bucket: "product-images", path: `${UID}/a.png` }], consent: true, ...extra });

// ---------- The switch ----------
test("the switch is off unless UGC_RUNPOD_ENABLED is exactly true, and once on it never falls back", () => {
  for (const off of [undefined, "", "false", "1", "yes"]) expect(P.providerGate(off, "k", P.EXPECTED_ENDPOINT_ID).provider).toBe("legacy");
  expect(P.providerGate("true", "k", P.EXPECTED_ENDPOINT_ID)).toMatchObject({ provider: "runpod", ready: true });
  expect(P.providerGate("true", "", P.EXPECTED_ENDPOINT_ID)).toEqual({ provider: "runpod", ready: false, reason: "missing" });
  expect(P.providerGate("true", "k", "someone-elses-endpoint")).toEqual({ provider: "runpod", ready: false, reason: "mismatch" });
});
test("with the switch on but no key, nothing is staged or sent", async () => {
  env.UGC_RUNPOD_API_KEY = ""; put("product-images", `${UID}/a.png`, png());
  await expect(ensureRender(sb, renderGate(), request())).rejects.toMatchObject({ code: "RENDER_NOT_READY", statusCode: 503 });
  expect(world.runs.length).toBe(0); expect(world.tables.ugc_render_jobs.length).toBe(0);
});

// ---------- The v1 contract ----------
test("the worker receives exactly the v1 request, with unused media null, unused offsets 0 and no extra keys", async () => {
  put("product-images", `${UID}/a.png`, png());
  const req = request({ seed: 45 });
  const row = await ensureRender(sb, renderGate(), req);
  expect(row.status).toBe("queued"); expect(row.provider_job_id).toBe("job-1"); expect(world.runs.length).toBe(1);
  const { input, policy } = world.runs[0];
  expect(Object.keys(world.runs[0])).toEqual(["input", "policy"]);
  expect(Object.keys(input)).toEqual(["version", "action", "request_id", "operation", "prompt", "aspect", "seconds", "seed", "audio_start", "video_start", "images", "video", "audio", "upload"]);
  expect(input).toMatchObject({ version: 1, action: "render", request_id: req.requestId, operation: "reference_image", aspect: "9:16", seconds: 1, seed: 45, audio_start: 0, video_start: 0, video: null, audio: null });
  expect(policy).toEqual({ executionTimeout: 900000, ttl: 1800000 });
  expect(input.images).toEqual([`${BASE}/storage/v1/object/sign/ugc-renders/${UID}/${req.requestId}/image0.png?token=t`]);
  expect(input.upload).toBe(`${BASE}/storage/v1/object/upload/sign/ugc-renders/${UID}/${req.requestId}/result.png?token=t`);
});
test("a request id is sent at most once, however often it is retried", async () => {
  put("product-images", `${UID}/a.png`, png());
  const req = request();
  await ensureRender(sb, renderGate(), req); await ensureRender(sb, renderGate(), req); await ensureRender(sb, renderGate(), req);
  expect(world.runs.length).toBe(1);
});
test("an unconfirmed send is kept as unknown and never sent again", async () => {
  put("product-images", `${UID}/a.png`, png()); world.runAnswer = () => reply("bad gateway", 502, "text/plain");
  const req = request();
  expect((await ensureRender(sb, renderGate(), req)).status).toBe("unknown");
  world.runAnswer = null;
  expect((await ensureRender(sb, renderGate(), req)).status).toBe("unknown");
  expect(world.runs.length).toBe(1);
});
test("a rate limit is a clean refusal: nothing started", async () => {
  put("product-images", `${UID}/a.png`, png()); world.runAnswer = () => reply({}, 429);
  const row = await ensureRender(sb, renderGate(), request());
  expect(row.status).toBe("failed"); expect(row.error_message).toContain("nothing was started");
});
test("files outside the caller's own folder, foreign links and mislabelled files are refused before anything is sent", async () => {
  put("product-images", `${OTHER}/a.png`, png()); put("product-images", `${UID}/fake.png`, new Uint8Array(2000));
  await expect(ensureRender(sb, renderGate(), request({ images: [{ kind: "object", bucket: "product-images", path: `${OTHER}/a.png` }] }))).rejects.toThrow("does not belong to your account");
  await expect(ensureRender(sb, renderGate(), request({ images: [{ kind: "object", bucket: "secrets", path: `${UID}/a.png` }] }))).rejects.toThrow("not in this app's storage");
  await expect(ensureRender(sb, renderGate(), request({ images: [{ kind: "object", bucket: "product-images", path: `${UID}/fake.png` }] }))).rejects.toThrow("not a supported file");
  expect(() => urlSources(["https://evil.example/a.png"], UID)).toThrow("Upload it instead of linking it");
  expect(() => urlSources([`${BASE}/storage/v1/object/public/product-images/${OTHER}/a.png`], UID)).toThrow(RenderError);
  expect(world.runs.length).toBe(0); expect(world.tables.ugc_render_jobs.length).toBe(0); expect([...world.files.keys()].some(k => k.startsWith("ugc-renders/"))).toBe(false);
});
test("an account cannot exceed its in-progress limit", async () => {
  put("product-images", `${UID}/a.png`, png());
  for (let i = 0; i < P.MAX_IN_FLIGHT; i++) await ensureRender(sb, renderGate(), request());
  await expect(ensureRender(sb, renderGate(), request())).rejects.toMatchObject({ code: "RENDER_BUSY", statusCode: 429 });
  expect(world.runs.length).toBe(P.MAX_IN_FLIGHT);
});
test("a result is accepted only when the stored bytes match the worker's checksum", async () => {
  put("product-images", `${UID}/a.png`, png());
  const good = await ensureRender(sb, renderGate(), request()); finishJob("job-1");
  const done = (await refreshRender(sb, good)).row;
  expect(done).toMatchObject({ status: "completed", result_format: "png", result_bytes: 2000 }); expect(done.result_sha256).toBe(sha(png()));
  const bad = await ensureRender(sb, renderGate(), request()); finishJob("job-2", { corrupt: true });
  const refused = (await refreshRender(sb, bad)).row;
  expect(refused.status).toBe("failed"); expect(world.files.has(`ugc-renders/${UID}/${bad.id}/result.png`)).toBe(false);
  const failed = await ensureRender(sb, renderGate(), request()); finishJob("job-3", { ok: false });
  expect((await refreshRender(sb, failed)).row.status).toBe("failed");
});
test("job states only move forward", () => {
  expect(R.canTransition("staging", "submitting")).toBe(true);
  for (const from of R.JOB_STATUSES) { expect(R.canTransition(from, "staging")).toBe(false); if (from !== "staging") expect(R.canTransition(from, "submitting")).toBe(false); }
  expect(R.canTransition("completed", "failed")).toBe(false); expect(R.canTransition("unknown", "queued")).toBe(false);
});

// ---------- Longer shots ----------
test("longer shots are split into ordered whole-second parts that add up exactly, never truncated", () => {
  expect(R.planParts(15).map(p => [p.start, p.seconds])).toEqual([[0, 5], [5, 5], [10, 5]]);
  expect(R.planParts(13).map(p => [p.start, p.seconds])).toEqual([[0, 5], [5, 5], [10, 3]]);
  expect(R.planParts(3)).toEqual([{ index: 0, start: 0, seconds: 3 }]);
  for (const total of [1, 5, 6, 59, 600, 1805]) expect(R.planParts(total).reduce((sum, p) => sum + p.seconds, 0)).toBe(total);
  expect(() => R.planParts(1806)).toThrow("longer than the renderer supports"); expect(() => R.planParts(2.5)).toThrow();
});
test("at most three references are used, character first, and the count dropped is reported", () => {
  expect(R.pickReferences(["p1", "p2", "p3"], ["c1", "c2"])).toEqual({ used: ["c1", "p1", "c2"], dropped: 2 });
  expect(R.pickReferences(["p1"], [])).toEqual({ used: ["p1"], dropped: 0 });
});
test("quality guidance is always kept; only an over-long direction is shortened, and that is reported", () => {
  const short = R.fitPrompt("A woman pours coffee.", [R.MOTION_SHORT, R.REALISM_SHORT]);
  expect(short.trimmed).toBe(false); expect(short.prompt).toContain(R.REALISM_SHORT);
  const long = R.fitPrompt("She walks through the market. ".repeat(200), [R.FRAME_SHORT, R.MOTION_SHORT, R.REALISM_SHORT]);
  expect(long.trimmed).toBe(true); expect(long.prompt.length).toBeLessThanOrEqual(R.PROMPT_MAX);
  for (const guide of [R.FRAME_SHORT, R.MOTION_SHORT, R.REALISM_SHORT]) expect(long.prompt).toContain(guide);
});
test("voiceover length is read from the file itself", () => {
  expect(R.audioDuration(wav(7))).toBe(7); expect(R.audioDuration(wav(12.5))).toBe(12.5); expect(R.audioDuration(png())).toBe(null);
});
test("only 16:9, 9:16 and 1:1 are accepted; 4:5 is refused with guidance, not converted", () => {
  expect(R.aspectError("9:16")).toBe(null); expect(R.aspectError("4:5")).toContain("16:9, 9:16 and 1:1");
});
test("a 15-second scene renders as three ordered parts, each continuing from the previous last frame, then joined once", async () => {
  const start = ref("start.png"); const ad = newAd(); let saved = null;
  const drive = () => driveRunpodScene(sb, renderGate(), { userId: UID, adId: ad.id, sceneId: crypto.randomUUID(), direction: "She crosses the room and opens the window.", aspect: "16:9", duration: 15, parts: saved, first: { operation: "image_video", images: urlSources([start], UID) }, save: async parts => { saved = structuredClone(parts); } });
  let result = await drive();
  expect(result.state).toBe("running"); expect(world.runs.length).toBe(1);
  await drive(); await drive();
  expect(world.runs.length).toBe(1);                       // polling a running part sends nothing
  finishJob("job-1"); result = await drive();
  expect(result.state).toBe("running"); expect(world.runs.length).toBe(2);
  finishJob("job-2"); await drive(); await drive();
  expect(world.runs.length).toBe(3);
  finishJob("job-3"); result = await drive();
  expect(result.state).toBe("done"); expect(result.bytes.length).toBe(5000); expect(world.runs.length).toBe(3); expect(world.joins.length).toBe(1);
  expect(world.runs.map(r => [r.input.operation, r.input.seconds, r.input.images.length])).toEqual([["image_video", 5, 1], ["image_video", 5, 1], ["image_video", 5, 1]]);
  expect(new Set(world.runs.map(r => r.input.request_id)).size).toBe(3);
  expect(world.runs[1].input.prompt).toContain("Part 2 of 3"); expect(world.runs[2].input.prompt).toContain("complete it");
  expect(world.joins[0]).toContain("fl_splice"); expect(world.joins[0]).toContain("/s--");
  expect(world.tables.ugc_render_jobs.map(j => j.part)).toEqual([0, 1, 2]);
});
test("a failed part gets a new request id on resume, and finished parts are not rendered again", async () => {
  const start = ref("start.png"); const ad = newAd(); let saved = null;
  const drive = () => driveRunpodScene(sb, renderGate(), { userId: UID, adId: ad.id, sceneId: crypto.randomUUID(), direction: "A slow push in.", aspect: "9:16", duration: 10, parts: saved, first: { operation: "image_video", images: urlSources([start], UID) }, save: async parts => { saved = structuredClone(parts); } });
  await drive(); finishJob("job-1"); await drive(); finishJob("job-2", { ok: false });
  const failed = await drive();
  expect(failed.state).toBe("failed"); expect(failed.error).toContain("Part 2 of 2");
  const failedId = world.runs[1].input.request_id;
  await drive();                                            // resume
  expect(world.runs.length).toBe(3); expect(world.runs[2].input.request_id).not.toBe(failedId); expect(world.runs[2].input.operation).toBe("image_video");
  expect(world.runs.filter(r => r.input.request_id === world.runs[0].input.request_id).length).toBe(1);
});
test("scenes longer than one part are refused before spend when joining is not connected", async () => {
  const { sceneSupportError } = await import("../../../supabase/functions/_shared/runpod-flows.ts");
  expect(sceneSupportError({ aspect: "9:16", duration: 15 })).toBe(null);
  expect(sceneSupportError({ aspect: "9:16", duration: 15, referenceVideoUrl: "https://x/y.mp4" })).toContain("Reference videos are not supported");
  env.CLOUDINARY_API_SECRET = "";
  expect(sceneSupportError({ aspect: "9:16", duration: 15 })).toContain("Nothing was started or charged");
  expect(sceneSupportError({ aspect: "9:16", duration: 5 })).toBe(null);
});

// ---------- Studio flows and credits ----------
test("an image is charged one credit exactly once, only after its verified result is saved", async () => {
  const ad = newAd({ productName: "Mug" });
  await startRunpodImage(sb, renderGate(), { userId: UID, adId: ad.id, direction: "A mug on a desk", aspect: "1:1", product: [ref("a.png"), ref("b.png"), ref("c.png"), ref("d.png")], characterPaths: [], consent: true });
  expect(world.runs.length).toBe(1); expect(world.runs[0].input.images.length).toBe(3); expect(adRow(ad.id).ad_copy.render).toMatchObject({ provider: "runpod", kind: "image", referencesUsed: 3, referencesDropped: 1 });
  expect(adRow(ad.id).ad_copy.render.requestId).toBe(world.runs[0].input.request_id);
  expect((await advanceRunpodAd(sb, renderGate(), UID, ad.id, false)).status).toBe("processing"); expect(world.credits).toBe(0);
  finishJob("job-1");
  const done = await advanceRunpodAd(sb, renderGate(), UID, ad.id, false);
  expect(done.status).toBe("completed"); expect(done.generatedImageUrl).toContain(`/ugc-generated/${UID}/render-${ad.id}.png`); expect(world.credits).toBe(1);
  await advanceRunpodAd(sb, renderGate(), UID, ad.id, false); await processRunpodAds(sb, renderGate());
  expect(world.credits).toBe(1); expect(world.runs.length).toBe(1); expect(world.tables.notifications.length).toBe(1);
});
test("a failed image costs nothing, an admin is not charged, and likeness permission is required for references", async () => {
  const failing = newAd();
  await startRunpodImage(sb, renderGate(), { userId: UID, adId: failing.id, direction: "A mug", aspect: "9:16", product: [], characterPaths: [], consent: false });
  expect(world.runs[0].input.operation).toBe("image"); expect(world.runs[0].input.images).toEqual([]);
  finishJob("job-1", { ok: false });
  expect((await advanceRunpodAd(sb, renderGate(), UID, failing.id, false)).status).toBe("failed"); expect(world.credits).toBe(0); expect(adRow(failing.id).status).toBe("failed");
  const admin = newAd();
  await startRunpodImage(sb, renderGate(), { userId: UID, adId: admin.id, direction: "A mug", aspect: "9:16", product: [ref("a.png")], characterPaths: [], consent: true });
  finishJob("job-2"); expect((await advanceRunpodAd(sb, renderGate(), UID, admin.id, true)).status).toBe("completed"); expect(world.credits).toBe(0);
  await expect(startRunpodImage(sb, renderGate(), { userId: UID, adId: newAd().id, direction: "A mug", aspect: "9:16", product: [ref("a.png")], characterPaths: [], consent: false })).rejects.toThrow("permission");
  await expect(startRunpodImage(sb, renderGate(), { userId: UID, adId: newAd().id, direction: "A mug", aspect: "4:5", product: [], characterPaths: [], consent: true })).rejects.toThrow("16:9, 9:16 and 1:1");
  expect(world.runs.length).toBe(2);
});
test("a talking video keeps the whole voiceover: ordered parts with source offsets, one credit, one join", async () => {
  world.voiceSeconds = 7;
  const draft = { aspectRatio: "9:16", selectedScript: 0, scripts: [{ hook: "Hi", body: "This is the serum.", cta: "Shop now" }], demographics: { gender: "female" } };
  const ad = newAd({ draft, productName: "Serum" });
  await startRunpodTalk(sb, renderGate(), { userId: UID, adId: ad.id, baseCopy: { draft, productName: "Serum" }, direction: "A creator holding the serum", aspect: "9:16", product: [ref("a.png")], characterPaths: [] });
  expect(world.runs.length).toBe(1); expect(world.runs[0].input.operation).toBe("reference_image");
  const step = () => advanceRunpodAd(sb, renderGate(), UID, ad.id, false);
  await step(); expect(world.runs.length).toBe(1); expect(world.credits).toBe(0);
  finishJob("job-1"); await step();                        // portrait saved, voiceover recorded, part 1 sent
  expect(world.runs.length).toBe(2); expect(world.credits).toBe(1);
  expect(world.runs[1].input).toMatchObject({ operation: "talk", seconds: 5, audio_start: 0, video_start: 0, video: null });
  expect(world.runs[1].input.audio).toContain("/source.wav"); expect(world.runs[1].input.images.length).toBe(1);
  await step(); await step(); expect(world.runs.length).toBe(2);
  finishJob("job-2"); await step();
  expect(world.runs[2].input).toMatchObject({ operation: "talk", seconds: 2, audio_start: 5 });
  finishJob("job-3");
  const done = await step();
  expect(done.status).toBe("completed"); expect(done.videoUrl).toContain(`ugc-${ad.id}.mp4`); expect(world.joins.length).toBe(1);
  expect(world.runs.length).toBe(3); expect(world.credits).toBe(1); expect(adRow(ad.id).video_duration).toBe(7);
  await step(); expect(world.credits).toBe(1); expect(world.runs.length).toBe(3);
});
test("Product Motion renders its three stills on the worker, then finishes and charges once", async () => {
  const draft = { aspectRatio: "9:16", selectedScript: 0, motionVoiceover: true, scripts: [{ hook: "Hook", body: "Body", cta: "Shop" }], demographics: { gender: "male" } };
  const ad = newAd({ draft });
  await startRunpodMotion(sb, renderGate(), { userId: UID, adId: ad.id, baseCopy: { draft }, direction: "A serum bottle", shots: ["SHOT 1", "SHOT 2", "SHOT 3"], aspect: "9:16", product: [ref("a.png")], characterPaths: [], durationSec: 15, captions: ["Hook", "Body", "Shop"] });
  expect(world.runs.length).toBe(3); expect(new Set(world.runs.map(r => r.input.request_id)).size).toBe(3);
  const step = () => advanceRunpodAd(sb, renderGate(), UID, ad.id, false);
  expect((await step()).stage).toContain("0 of 3"); expect(world.shotstack).toBe(0);
  finishAll(); await step(); await step();
  expect(world.shotstack).toBe(1); expect(world.credits).toBe(1); expect(world.runs.length).toBe(3);
  expect(adRow(ad.id).ad_copy.motion).toMatchObject({ renderId: "render-1", state: "rendering" }); expect(adRow(ad.id).ad_copy.motion.sourceImages.length).toBe(3);
});

// ---------- Access, migrations and callers ----------
const root = new URL("../../../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
test("render rows and private files are read-only to their owner, and the claim step is server-only", () => {
  const sql = read("drizzle/migrations/0007_ugc_render_jobs.sql");
  expect(sql).toContain("ALTER TABLE public.ugc_render_jobs ENABLE ROW LEVEL SECURITY");
  expect(sql).toContain("GRANT SELECT ON public.ugc_render_jobs TO authenticated");
  expect(sql.match(/CREATE POLICY/g).length).toBe(2); expect(sql.match(/FOR SELECT TO authenticated/g).length).toBe(2);
  expect(sql).not.toMatch(/FOR (INSERT|UPDATE|DELETE|ALL)/);
  expect(sql).toContain("user_id = (SELECT auth.uid())"); expect(sql).toContain("(storage.foldername(name))[1] = (SELECT auth.uid())::text");
  expect(sql).toContain("REVOKE EXECUTE ON FUNCTION public.claim_ugc_render(uuid, uuid, integer) FROM public, anon, authenticated");
  expect(sql).toContain("DROP FUNCTION IF EXISTS public.is_render_lab_owner()");
});
test("no account id, owner-only route or Render Lab remains in the app or its functions", () => {
  const walk = dir => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]);
  const files = [...walk("src/"), ...walk("supabase/functions/")].filter(f => /\.(ts|tsx)$/.test(f) && !f.includes("integrations/supabase/types"));
  for (const file of files) { const text = read(file); expect([file, /7500fd3f|is_render_lab_owner|render-lab|RenderLab/.test(text)]).toEqual([file, false]); }
});
test("worker keys and the endpoint stay out of everything the browser loads", () => {
  const walk = dir => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(`${dir}${e.name}/`) : [`${dir}${e.name}`]);
  for (const file of walk("src/").filter(f => /\.(ts|tsx)$/.test(f))) { const text = read(file); expect([file, /UGC_RUNPOD|render-runpod|runpod-jobs|runpod-flows|api\.runpod\.ai/.test(text)]).toEqual([file, false]); }
});
test("in the studio, every new image and video takes the worker path before any earlier provider is reached", () => {
  const fn = read("supabase/functions/ugc-studio/index.ts");
  const worker = fn.indexOf('if(gate.provider==="runpod"&&gate.ready){');
  expect(worker).toBeGreaterThan(-1);
  for (const legacy of ["generateFluxImage(", "submitSeedreamImage(ad.id,[prompt", "submitTalkingVideo(", "google/gemini-3.1-flash-image\",messages"]) expect(fn.indexOf(legacy, worker)).toBeGreaterThan(worker);
  expect(fn.slice(worker, fn.indexOf('if(!motionKey) throw new Error("Product Motion rendering is not configured.");', worker))).toContain("return json({adId,status:\"processing\",imageJob:true");
  expect(fn).toContain('if(runpod){await startRunpodImage(');
  expect(fn).toContain('if(media&&notReady)return json({error:NOT_READY_MESSAGE');
  const runner = read("supabase/functions/_shared/film-runner.ts");
  expect(runner.indexOf("const job = runpodParts ? {")).toBeGreaterThan(-1);
  expect(runner).toContain('if (gate.provider === "runpod" && !gate.ready) throw');
});
test("older generation routes refuse new work once the switch is on", () => {
  for (const name of ["generate-ugc-ad", "submit-ugc-image-ad", "submit-video-ad", "submit-ugc-request", "regenerate-scene-image", "regenerate-scene-video", "regenerate-all-scenes", "retry-failed-scenes", "submit-lyric-video", "render-lyric-video"]) {
    const text = read(`supabase/functions/${name}/index.ts`);
    expect([name, text.includes("retiredWhenRunpod(corsHeaders)") && text.indexOf("if (retired) return retired;") < text.search(/await req\.(json|text|formData)\(/)]).toEqual([name, true]);
  }
});

test("two checks preparing the same request at once send it once and neither discards the other's files", async () => {
  put("product-images", `${UID}/a.png`, png());
  const req = request();
  const [a, b] = await Promise.all([ensureRender(sb, renderGate(), req), ensureRender(sb, renderGate(), req)]);
  expect(world.runs.length).toBe(1); expect(a.id).toBe(b.id);
  expect(world.tables.ugc_render_jobs.length).toBe(1); expect(world.tables.ugc_render_jobs[0].status).toBe("queued");
});
test("a preparation left behind by a crashed call is taken over once, only after two minutes", async () => {
  put("product-images", `${UID}/a.png`, png());
  const req = request();
  world.tables.ugc_render_jobs.push({ id: req.requestId, user_id: UID, status: "staging", updated_at: new Date().toISOString() });
  expect((await ensureRender(sb, renderGate(), req)).status).toBe("staging"); expect(world.runs.length).toBe(0);
  world.tables.ugc_render_jobs[0].updated_at = new Date(Date.now() - 200000).toISOString();
  expect((await ensureRender(sb, renderGate(), req)).status).toBe("queued"); expect(world.runs.length).toBe(1);
});
test("a verified result that is later replaced in storage is never saved to the library", async () => {
  const ad = newAd({ productName: "Serum" });
  await startRunpodImage(sb, renderGate(), { userId: UID, adId: ad.id, direction: "A serum bottle", aspect: "1:1", product: [], characterPaths: [], consent: false });
  finishJob("job-1");
  const job = world.tables.ugc_render_jobs[0];
  await refreshRender(sb, structuredClone(job)); expect(job.status).toBe("completed");
  const other = png(); other[100] = 7;
  world.files.set(`ugc-renders/${UID}/${job.id}/result.png`, { bytes: other, type: "x" });
  await expect(advanceRunpodAd(sb, renderGate(), UID, ad.id, false)).rejects.toThrow("changed in storage");
  expect(world.credits).toBe(0); expect(adRow(ad.id).status).toBe("processing");
});
