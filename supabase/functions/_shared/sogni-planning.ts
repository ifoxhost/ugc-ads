import { sogniRequest } from "./sogni-prism.ts";

const SOGNI_GATEWAY = "https://connector-gateway.lovable.dev/udc_sogni_ai";
const TRANSIENT = new Set([502, 503, 504, 520, 522, 524]);
import { parseStructuredOutput, StructuredOutputError } from "./ugc-structured-output.ts";

export const SOGNI_PLANNING_MODEL = "qwen3.5-35b-a3b-abliterated-gguf-q4km";

export function planningRequest(instructions: string, brief: string, schema: unknown) {
  return {
    model: SOGNI_PLANNING_MODEL,
    stream: true,
    // Sogni injects creative assistant tools even without a caller tools array.
    // Planning must stay text-only: never enhance prompts or auto-render media.
    sogni_tools: false,
    sogni_tool_execution: false,
    tool_choice: "none",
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

/** Rebuild a chat completion from SSE lines so long plans stream instead of hitting proxy idle timeouts. */
export function collectPlanningStream(raw: string) {
  let content = ""; let refusal = ""; let finish_reason: string | undefined;
  for (const line of raw.split(/\r?\n/)) {
    const data = line.startsWith("data:") ? line.slice(5).trim() : "";
    if (!data || data === "[DONE]") continue;
    try {
      const choice = JSON.parse(data)?.choices?.[0];
      if (typeof choice?.delta?.content === "string") content += choice.delta.content;
      if (typeof choice?.delta?.refusal === "string") refusal += choice.delta.refusal;
      if (choice?.finish_reason) finish_reason = choice.finish_reason;
    } catch { /* ignore keep-alive or partial lines */ }
  }
  return { choices: [{ finish_reason, message: { content, refusal: refusal || undefined } }] };
}

export async function generateSogniPlan(instructions: string, brief: string, schema: unknown) {
  const body = JSON.stringify(planningRequest(instructions, brief, schema));
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch(`${SOGNI_GATEWAY}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${Deno.env.get("LOVABLE_API_KEY")}`,
        "X-Connection-Api-Key": Deno.env.get("UDC_SOGNI_AI_API_KEY") || "",
        "Content-Type": "application/json",
      },
      body,
    });
    if (response.ok) return parsePlanningCompletion(collectPlanningStream(await response.text()));
    if (TRANSIENT.has(response.status) && attempt < 2) {
      await response.body?.cancel();
      console.warn("Sogni planning transient failure, retrying", { status: response.status, attempt });
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    if (TRANSIENT.has(response.status)) {
      await response.body?.cancel();
      throw new StructuredOutputError("Sogni is temporarily unavailable (its server returned a gateway error). Your draft is preserved; try again in a minute.", 502, "AI_PROVIDER_UNAVAILABLE");
    }
    await response.body?.cancel();
    // Reuse the shared error mapping (Spark, consent, rate limits) for non-transient failures.
    return parsePlanningCompletion(await sogniRequest("/v1/chat/completions", { method: "POST", body: body.replace('"stream":true', '"stream":false') }, "Qwen film planning"));
  }
  throw new StructuredOutputError("Sogni planning could not start. Your draft is preserved.", 502, "AI_PROVIDER_UNAVAILABLE");
}
