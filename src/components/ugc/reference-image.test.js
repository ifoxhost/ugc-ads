import { describe, expect, it } from "vitest";
import { fitWithin } from "@/lib/reference-image";
describe("reference image sizing", () => {
  it("shrinks huge camera photos to a 2048px long edge", () => expect(fitWithin(6605, 8256)).toEqual({ width: 1638, height: 2048 }));
  it("keeps small images unchanged", () => expect(fitWithin(512, 512)).toEqual({ width: 512, height: 512 }));
});
