import { test, expect } from "bun:test";
import { parseStructuredOutput, readStructuredText } from "../../../supabase/functions/_shared/ugc-structured-output";

async function* events(items) { yield* items; }
test("plain-text provider refusal is a 422, never a JSON syntax crash", () => {
  try { parseStructuredOutput("I'm sorry, I cannot assist with that request."); throw new Error("Expected refusal"); }
  catch (error) { expect(error.code).toBe("AI_PROVIDER_REFUSAL"); expect(error.statusCode).toBe(422); expect(error.message).not.toContain("Unexpected token"); }
});
test("refusal events win over even valid-looking JSON without replay", async () => {
  await expect(readStructuredText(events([{type:"response.output_text.delta",delta:'{"screenplay":"partial"}'},{type:"response.refusal.done",refusal:"Declined"}]))).rejects.toMatchObject({code:"AI_PROVIDER_REFUSAL",statusCode:422});
});
test("empty, truncated, prose and non-object responses fail safely", () => {
  for (const text of ["", '{"screenplay":', "not JSON", "null", "[]"]) {
    expect(() => parseStructuredOutput(text)).toThrow("AI returned an empty or invalid response");
  }
});
test("complete streamed screenplay remains unchanged", async () => {
  const text = await readStructuredText(events([{type:"response.output_text.delta",delta:'{"screenplay":'},{type:"response.output_text.delta",delta:'"INT. HOME — DAY"}'},{type:"response.completed"}]));
  expect(parseStructuredOutput(text)).toEqual({screenplay:"INT. HOME — DAY"});
});
test("incomplete generation cannot be accepted even if JSON is valid", async () => {
  await expect(readStructuredText(events([{type:"response.output_text.delta",delta:'{"scenes":[]}'},{type:"response.incomplete"}]))).rejects.toMatchObject({code:"AI_OUTPUT_INCOMPLETE",statusCode:502});
});