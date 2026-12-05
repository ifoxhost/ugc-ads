import { test, expect } from "bun:test";
import { sogniWorkflowError } from "../../../supabase/functions/_shared/sogni-workflow-error.ts";
import { checkPrismClip, prismWorkflowBody, storyboardWorkflowBody } from "../../../supabase/functions/_shared/sogni-prism.ts";
import { checkSeedreamImage } from "../../../supabase/functions/_shared/sogni-image.ts";
import { advanceFilm, resumeFilm } from "../../../supabase/functions/_shared/film-runner.ts";

const capacity = "You've used up your plan's daily fair-use capacity on the Fast (Nvidia) network, so Fast rendering is paused for 17 hours, 14 minutes. You can keep Fast rendering right now with Premium Spark.";
const waiting = { status: "waiting_for_user", waitingReason: "permission_required", events: [{ type: "workflow_progress", message: "Not a failure" }, { type: "workflow_waiting_for_user", message: capacity }] };
async function withProvider(callback, responder = () => waiting) {
  const oldFetch = globalThis.fetch, oldDeno = globalThis.Deno, requests = [];
  globalThis.Deno = { env: { get: () => "test-key-only" } };
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init?.method || "GET", body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ data: { workflow: responder(requests) } }));
  };
  try { await callback(requests); } finally { globalThis.fetch = oldFetch; globalThis.Deno = oldDeno; }
}
function database(prompt) {
  const writes = [], charges = [];
  const ad = { status: "failed", ad_copy: { film: { storyboard: true, selectedScene: 0 } } };
  return { writes, charges, from(table) {
    const chain = { select() { return chain; }, eq() { return chain; }, maybeSingle: async () => ({ data: ad }), order: async () => ({ data: [{ id: "scene", index: 0, prompt }] }),
      update(values) { if (!Object.hasOwn(values, "film_worker_token")) { writes.push({ table, values }); if (table === "video_scenes") Object.assign(prompt, values.prompt); else Object.assign(ad, values); } return chain; }, then(resolve) { resolve({ error: null }); } };
    return chain;
  }, rpc(name) { if (name === "claim_film_worker") return Promise.resolve({ data: true }); charges.push(name); throw new Error("Unexpected credit charge"); } };
}
test("permission pause reports the exact Fast-network capacity failure", async () => {
  await withProvider(async () => { expect(await checkPrismClip("existing-job")).toEqual({ state: "failed", paused: true, code: "SOGNI_PERMISSION_REQUIRED", error: capacity }); });
});
test("image workflows also preserve provider capacity errors instead of suggesting likeness consent", async () => {
  await withProvider(async () => { expect((await checkSeedreamImage("existing-image")).error).toBe(capacity); });
});
test("failure extraction supports nested plan events without returning progress or prompts", () => {
  expect(sogniWorkflowError({ plan: { events: waiting.events } })).toBe(capacity);
  expect(sogniWorkflowError({ input: { prompt: "private" }, events: [{ type: "workflow_progress", message: "private" }] })).toBeNull();
});
test("H3 film and both storyboard modes opt into Premium Spark token billing", () => {
  const options = { adId: "film", sceneIndex: 0, prompt: "Traveler waits", imageUrls: ["https://example.test/start.png"], startImageUrl: "https://example.test/start.png", aspectRatio: "16:9", duration: 15 };
  for (const body of [prismWorkflowBody(options), storyboardWorkflowBody(options), storyboardWorkflowBody({ ...options, videoMode: "references" })]) {
    expect(body.billing_mode).toBe("tokens"); expect(body.token_type).toBe("spark"); expect(body.safe_content_filter).toBe(false);
  }
});
test("recording a provider pause does not advance the attempt or discard its workflow", async () => {
  await withProvider(async () => {
    const sb = database({ status: "rendering", workflowId: "accepted-job", attempt: 2, duration: 15 });
    expect((await advanceFilm(sb, "owner", "film", true)).status).toBe("failed");
    const saved = sb.writes.find(write => write.table === "video_scenes").values.prompt;
    expect(saved.attempt).toBe(2); expect(saved.workflowId).toBe("accepted-job"); expect(saved.providerPaused).toBe(true); expect(sb.charges).toEqual([]);
  });
});
test("reading a historical generic pause repairs its saved error without resuming or submitting", async () => {
  await withProvider(async requests => {
    const sb = database({ status: "failed", workflowId: "accepted-job", attempt: 2, error: "Sogni paused this scene (permission_required). Review the Sogni account, then resume." });
    expect((await advanceFilm(sb, "owner", "film", true)).error).toBe(capacity);
    expect(requests.map(request => request.method)).toEqual(["GET"]); expect(sb.charges).toEqual([]);
    expect(sb.writes[0].values.prompt.workflowId).toBe("accepted-job"); expect(sb.writes[0].values.prompt.attempt).toBe(2);
  });
});
test("explicit capacity resume reuses a historical accepted job with token billing and no second credit", async () => {
  await withProvider(async requests => {
    const sb = database({ status: "failed", workflowId: "accepted-job", attempt: 1, error: "Sogni paused this scene (permission_required). Review the Sogni account, then resume." });
    expect((await resumeFilm(sb, "owner", "film", true)).status).toBe("processing");
    expect(requests.filter(request => request.method === "POST")).toEqual([{ url: "https://connector-gateway.lovable.dev/udc_sogni_ai/v1/creative-agent/workflows/accepted-job/resume", method: "POST", body: { app_source: "ugc-ads-studio", token_type: "spark", billing_mode: "tokens" } }]);
    expect(sb.charges).toEqual([]); expect(sb.writes.find(write => write.table === "video_scenes").values.prompt.workflowId).toBe("accepted-job");
  }, requests => requests.length === 1 ? waiting : { status: "running" });
});
test("a continuing capacity pause is preserved instead of creating another paid render", async () => {
  await withProvider(async requests => {
    const sb = database({ status: "failed", providerPaused: true, workflowId: "accepted-job", attempt: 3 });
    expect((await resumeFilm(sb, "owner", "film", true)).error).toBe(capacity);
    expect(requests.filter(request => request.method === "POST").map(request => request.url.split("/").at(-1))).toEqual(["resume"]);
    expect(sb.charges).toEqual([]); expect(sb.writes[0].values.prompt.attempt).toBe(3);
  });
});
test("safety-review pauses never send a resume or approval request", async () => {
  await withProvider(async requests => {
    const sb = database({ status: "failed", providerPaused: true, workflowId: "review-job" });
    expect((await resumeFilm(sb, "owner", "film", true)).status).toBe("failed");
    expect(requests.map(request => request.method)).toEqual(["GET"]); expect(sb.charges).toEqual([]);
  }, () => ({ status: "waiting_for_user", waitingReason: "safety_review_required" }));
});