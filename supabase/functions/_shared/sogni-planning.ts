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

type PlanningCompletion = {
  choices?: { finish_reason?: string; message?: { content?: unknown; refusal?: unknown } }[];
};
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map(part => part && typeof part === "object" && (part.type === "text" || part.type === "output_text") && typeof part.text === "string" ? part.text : "").join("");
}
function contentRefused(content: unknown): boolean {
  return Array.isArray(content) && content.some(part => part && typeof part === "object" && part.type === "refusal");
}
export function parsePlanningCompletion(payload: PlanningCompletion) {
  const choice = payload?.choices?.[0];
  if (choice?.message?.refusal || contentRefused(choice?.message?.content) || choice?.finish_reason === "content_filter") {
    throw new StructuredOutputError("Sogni declined this planning request. Your draft is preserved; no plan credit was charged.", 422, "AI_PROVIDER_REFUSAL");
  }
  if (choice?.finish_reason !== "stop") {
    throw new StructuredOutputError("Sogni planning did not finish. Your draft is preserved; try again when ready.", 502, "AI_OUTPUT_INCOMPLETE");
  }
  const text = contentText(choice.message?.content).trim();
  // Sogni can wrap JSON-object responses in a single Markdown fence. Never extract
  // arbitrary JSON from prose or reasoning: accept only an exact outer wrapper.
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  try { return parseStructuredOutput(fenced ? fenced[1] : text); }
  catch (error) {
    // Log only format metadata, never the owner's brief, generated text or keys.
    console.warn("Sogni planning response rejected", { characters: text.length, fenced: Boolean(fenced), finishReason: choice.finish_reason, code: error instanceof StructuredOutputError ? error.code : "UNKNOWN" });
    throw error;
  }
}

/** Rebuild a chat completion from SSE lines so long plans stream instead of hitting proxy idle timeouts. */
export function collectPlanningStream(raw: string) {
  // Some hosted workers return a normal completion despite stream:true.
  if (raw.trimStart().startsWith("{")) {
    try { return JSON.parse(raw) as PlanningCompletion; }
    catch { return { choices: [] }; }
  }
  let content = ""; let snapshot = ""; let refusal = ""; let finish_reason: string | undefined; let invalid = false;
  for (const event of raw.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
    if (!data || data === "[DONE]") continue;
    try {
      const payload = JSON.parse(data);
      if (payload?.error) { invalid = true; continue; }
      const choice = payload?.choices?.[0];
      if (contentRefused(choice?.delta?.content) || contentRefused(choice?.message?.content)) refusal += "Provider declined";
      content += contentText(choice?.delta?.content);
      const finalText = contentText(choice?.message?.content);
      if (finalText) snapshot = finalText;
      if (choice?.delta?.refusal) refusal += typeof choice.delta.refusal === "string" ? choice.delta.refusal : "Provider declined";
      if (choice?.message?.refusal) refusal += typeof choice.message.refusal === "string" ? choice.message.refusal : "Provider declined";
      if (choice?.finish_reason) finish_reason = choice.finish_reason;
    } catch { invalid = true; }
  }
  return { choices: [{ finish_reason: invalid ? undefined : finish_reason, message: { content: snapshot || content, refusal: refusal || undefined } }] };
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
