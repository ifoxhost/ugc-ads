/** Never reinterpret a provider refusal as a script or automatically replay it. */
export class StructuredOutputError extends Error {
  constructor(message: string, public statusCode: number, public code: string) {
    super(message);
    this.name = "StructuredOutputError";
  }
}

type TextEvent = {
  type: string;
  delta?: string;
  text?: string;
  refusal?: string;
};

export async function readStructuredText(stream: AsyncIterable<TextEvent>): Promise<string> {
  let text = "";
  let refusal = "";
  let incomplete = false;
  for await (const event of stream) {
    if (event.type === "response.output_text.delta") text += event.delta || "";
    if (event.type === "response.output_text.done" && !text) text = event.text || "";
    if (event.type === "response.refusal.delta") refusal += event.delta || "";
    if (event.type === "response.refusal.done") refusal = event.refusal || refusal;
    if (["response.incomplete", "response.failed", "error"].includes(event.type)) incomplete = true;
  }
  if (refusal.trim()) throw providerRefusal();
  if (incomplete) throw new StructuredOutputError("AI generation did not finish. Your draft is preserved; try again when ready.", 502, "AI_OUTPUT_INCOMPLETE");
  return text;
}

function providerRefusal() {
  return new StructuredOutputError("The AI provider declined this request. Review your story or directions before trying again. Your draft is preserved; no plan credit was charged.", 422, "AI_PROVIDER_REFUSAL");
}

export function parseStructuredOutput(text: string): unknown {
  const trimmed = text.trim();
  // Some providers deliver refusals as ordinary output_text instead of refusal events.
  if (/^(?:I'm sorry|I am sorry|Sorry[, :]|I (?:cannot|can't|can’t|won't|won’t|am unable)|I'm unable)/i.test(trimmed)) throw providerRefusal();
  try {
    const value: unknown = JSON.parse(trimmed);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Expected object");
    return value;
  } catch {
    throw new StructuredOutputError("AI returned an empty or invalid response. Your draft is preserved; try a new request when ready.", 502, "AI_OUTPUT_INVALID");
  }
}