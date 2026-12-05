import { describe, expect, test } from "bun:test";
import { prismIdempotencyKey } from "../../../supabase/functions/_shared/sogni-prism.ts";

const AD = "c218b340-94d9-426e-903d-18a287a51d2c";

describe("Prism clip idempotency keys", () => {
  test("the same scene and attempt reuse one key so a crash before saving cannot double-charge", () => {
    expect(prismIdempotencyKey(AD, 1, 0)).toBe(prismIdempotencyKey(AD, 1, 0));
  });
  test("a resumed attempt gets a new key so Sogni starts a fresh render instead of replaying the dead clip", () => {
    expect(prismIdempotencyKey(AD, 1, 1)).not.toBe(prismIdempotencyKey(AD, 1, 0));
  });
  test("the key names the film and the scene", () => {
    const key = prismIdempotencyKey(AD, 2, 1);
    expect(key).toContain(AD);
    expect(key).toContain("scene-2");
    expect(key).toContain("attempt-1");
  });
  test("missing or odd attempt values fall back to the first attempt", () => {
    expect(prismIdempotencyKey(AD, 0)).toBe(prismIdempotencyKey(AD, 0, 0));
    expect(prismIdempotencyKey(AD, 0, -3)).toBe(prismIdempotencyKey(AD, 0, 0));
  });
});
