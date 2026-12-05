import { describe, expect, test } from "bun:test";
import { downloadVideo } from "../../../supabase/functions/_shared/film-runner.ts";

const bigBytes = () => new Uint8Array(2048).fill(7);

function stubFetch(responses) {
  const original = globalThis.fetch;
  const seen = [];
  let index = 0;
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    const next = responses[Math.min(index, responses.length - 1)];
    index += 1;
    if (next.throw) throw new Error("network down");
    return {
      ok: next.ok,
      status: next.status ?? (next.ok ? 200 : 404),
      arrayBuffer: async () => (next.bytes ?? new Uint8Array(0)).buffer,
    };
  };
  return { seen, restore: () => { globalThis.fetch = original; } };
}

describe("Film clip downloads", () => {
  test("a reachable clip is returned in full", async () => {
    const stub = stubFetch([{ ok: true, bytes: bigBytes() }]);
    try {
      const bytes = await downloadVideo("https://example.test/clip.mp4", "Prism scene 3", 3, 1);
      expect(bytes.length).toBe(2048);
      expect(stub.seen.length).toBe(1);
    } finally {
      stub.restore();
    }
  });

  test("a clip that fails once is fetched again instead of losing the finished render", async () => {
    const stub = stubFetch([{ ok: false, status: 404 }, { ok: true, bytes: bigBytes() }]);
    try {
      const bytes = await downloadVideo("https://example.test/clip.mp4", "Prism scene 3", 3, 1);
      expect(bytes.length).toBe(2048);
      expect(stub.seen.length).toBe(2);
    } finally {
      stub.restore();
    }
  });

  test("a clip whose address stays dead reports the reason instead of hanging", async () => {
    const stub = stubFetch([{ ok: false, status: 404 }]);
    try {
      await expect(
        downloadVideo("https://example.test/clip.mp4", "Prism scene 3", 2, 1),
      ).rejects.toThrow("Prism scene 3 could not be downloaded (HTTP 404).");
      expect(stub.seen.length).toBe(2);
    } finally {
      stub.restore();
    }
  });

  test("an unfinished file is not accepted as a completed clip", async () => {
    const stub = stubFetch([{ ok: true, bytes: new Uint8Array(10) }]);
    try {
      await expect(
        downloadVideo("https://example.test/clip.mp4", "Prism scene 3", 2, 1),
      ).rejects.toThrow("the file was empty or incomplete");
    } finally {
      stub.restore();
    }
  });
});
