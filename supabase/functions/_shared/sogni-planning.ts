import { sogniRequest } from "./sogni-prism.ts";
import { parseStructuredOutput, StructuredOutputError } from "./ugc-structured-output.ts";

export const SOGNI_PLANNING_MODEL = "qwen3.5-35b-a3b-abliterated-gguf-q4km";

export function planningRequest(instructions: string, brief: string, schema: unknown) {
  return {
    model: SOGNI_PLANNING_MODEL,
    stream: false,
    max_tokens: 24000,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: `${instructions}\nReturn only a complete JSON object matching this schema: ${JSON.stringify(schema)}. No markdown, commentary, or reasoning. Keep scene directions concise and preserve the supplied story.` },
      { role: "user", content: brief },
    ],
  };
}

export function parsePlanningCompletion(payload: {
  choices?: { finish_reason?: string; message?: { content?: unknown; refusal?: unknown } }[];
}) {
  const choice = payload?.choices?.[0];
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter") {
    throw new StructuredOutputError("Sogni declined this planning request. Your draft is preserved; no plan credit was charged.", 422, "AI_PROVIDER_REFUSAL");
  }
  if (choice?.finish_reason !== "stop") {
    throw new StructuredOutputError("Sogni planning did not finish. Your draft is preserved; try again when ready.", 502, "AI_OUTPUT_INCOMPLETE");
  }
  const text = typeof choice.message?.content === "string" ? choice.message.content.trim() : "";
  // Sogni can wrap JSON-object responses in a single Markdown fence. Never extract
  // arbitrary JSON from prose or reasoning: accept only an exact outer wrapper.
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(text);
  return parseStructuredOutput(fenced ? fenced[1] : text);
}

export async function generateSogniPlan(instructions: string, brief: string, schema: unknown) {
  const payload = await sogniRequest("/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify(planningRequest(instructions, brief, schema)),
  }, "Qwen film planning");
  return parsePlanningCompletion(payload);
}