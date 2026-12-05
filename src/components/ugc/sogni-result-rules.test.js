import { describe, expect, test } from "bun:test";
import { sogniResultCoordinates, sogniResultWithheld, SOGNI_OUTPUT_WITHHELD } from "../../../supabase/functions/_shared/sogni-result-rules.ts";
import { checkPrismClip } from "../../../supabase/functions/_shared/sogni-prism.ts";
import { checkSeedreamImage } from "../../../supabase/functions/_shared/sogni-image.ts";
import { resumeFilm } from "../../../supabase/functions/_shared/film-runner.ts";

const url = "https://media.sogni.ai/video/2026-12-05/project-1/complete-result-1.mp4?verify=old";
const project = { completedWorkerJobs: [{ imgID: "result-1", triggeredNSFWFilter: true, reason: "sensitiveContent" }] };
function fakeReads(ad, prompt, allowWrites = false) {
  const calls = [];
  return { calls, from(table) {
    const chain = {
      select() { return chain; }, eq() { return chain; },
      maybeSingle: async () => ({ data: ad }),
      order: async () => ({ data: [{ id: "scene-1", index: 0, prompt }] }),
      update(values) { if (Object.hasOwn(values, "film_worker_token")) return chain; calls.push("update"); if (!allowWrites) throw new Error("Unexpected write"); return chain; },
      then(resolve) { resolve({ error: null }); },
    };
    return chain;
  }, rpc(name) { if (name === "claim_film_worker") return Promise.resolve({ data: true }); calls.push("charge"); throw new Error("Unexpected charge"); } };
}
describe("Sogni completed output verification", () => {
  test("only provider-owned result coordinates can be renewed", () => {
    expect(sogniResultCoordinates({ url })).toEqual({ kind: "video", projectId: "project-1", resultId: "result-1" });
    expect(sogniResultCoordinates({ url: url.replace("media.sogni.ai", "example.test") })).toBeNull();
    expect(sogniResultCoordinates({ url, metadata: { projectId: "other" } })).toBeNull();
  });
  test("withheld jobs are distinguished from harmless sensitivity labels", () => {
    expect(sogniResultWithheld(project, "result-1")).toBe(true);
    expect(sogniResultWithheld(project, "other")).toBe(false);
    expect(sogniResultWithheld({ completedWorkerJobs: [{ imgID: "result-1", nsfwDetected: true, triggeredNSFWFilter: false }] }, "result-1")).toBe(false);
  });
  test("a completed workflow with a withheld video or image is never offered for download", async () => {
    const originalFetch = globalThis.fetch;
    const originalDeno = globalThis.Deno;
    globalThis.Deno = { env: { get: () => "test-only" } };
    let kind = "video";
    const seen = [];
    globalThis.fetch = async (requestUrl) => {
      seen.push(String(requestUrl));
      const payload = String(requestUrl).includes("/v2/projects/") ? { data: { project } } : { data: { workflow: { status: "completed", artifacts: [{ kind, url: kind === "video" ? url : url.replace("/video/", "/image/").replace(".mp4", ".png") }] } } };
      return new Response(JSON.stringify(payload), { status: 200 });
    };
    try {
      const clip = await checkPrismClip("test-workflow");
      expect(clip.state).toBe("failed");
      expect(clip.code).toBe(SOGNI_OUTPUT_WITHHELD);
      kind = "image";
      expect((await checkSeedreamImage("test-workflow")).state).toBe("failed");
      expect(seen.some(value => value.startsWith("https://media.sogni.ai"))).toBe(false);
    } finally { globalThis.fetch = originalFetch; globalThis.Deno = originalDeno; }
  });
  test("resuming a known withheld scene neither writes nor submits a charge", async () => {
    const sb = fakeReads({ status: "failed", ad_copy: { film: {} } }, { status: "failed", failureCode: SOGNI_OUTPUT_WITHHELD, error: "Withheld" });
    expect((await resumeFilm(sb, "owner", "film")).status).toBe("failed");
    expect(sb.calls).toEqual([]);
  });
  test("a historical 404 is corrected to withheld without submitting another render", async () => {
    const originalFetch = globalThis.fetch;
    const originalDeno = globalThis.Deno;
    globalThis.Deno = { env: { get: () => "test-only" } };
    const methods = [];
    globalThis.fetch = async (requestUrl, init) => {
      methods.push(init?.method || "GET");
      return new Response(JSON.stringify(String(requestUrl).includes("/v2/projects/") ? { data: { project } } : { data: { workflow: { status: "completed", artifacts: [{ kind: "video", url }] } } }));
    };
    try {
      const sb = fakeReads({ status: "failed", ad_copy: { film: {} } }, { status: "failed", workflowId: "old-workflow", error: "Prism scene 1 could not be downloaded (HTTP 404)." }, true);
      const result = await resumeFilm(sb, "owner", "film");
      expect(result.status).toBe("failed");
      expect(result.scenes[0].error).toContain("sensitive-content filter");
      expect(methods).toEqual(["GET", "GET"]);
      expect(sb.calls).toEqual(["update", "update"]);
    } finally { globalThis.fetch = originalFetch; globalThis.Deno = originalDeno; }
  });
  test("resuming a completed film leaves its saved records unchanged", async () => {
    const sb = fakeReads({ status: "completed", generated_video_url: "saved.mp4", ad_copy: { film: {} } }, { status: "done", videoUrl: "clip.mp4" });
    expect((await resumeFilm(sb, "owner", "film")).videoUrl).toBe("saved.mp4");
    expect(sb.calls).toEqual([]);
  });
});