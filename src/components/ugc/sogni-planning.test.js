import { test, expect } from "bun:test";
import { planningRequest, parsePlanningCompletion, collectPlanningStream } from "../../../supabase/functions/_shared/sogni-planning";

test("film and screenplay planning selects the requested Sogni abliterated Qwen model", () => {
  const request = planningRequest("Plan scenes", "A journey", {type:"object"});
  expect(request.model).toBe("qwen3.5-35b-a3b-abliterated-gguf-q4km");
  expect(request.response_format).toEqual({type:"json_object"});
  expect(request.messages[1].content).toBe("A journey");
});
test("planning disables Sogni's automatic prompt assistant and media execution", () => {
  const request = planningRequest("Draft fresh from the brief", "A journey", {type:"object"});
  expect(request.sogni_tools).toBe(false);
  expect(request.sogni_tool_execution).toBe(false);
  expect(request.tool_choice).toBe("none");
});
test("completed Sogni scene plans remain editable structured data", () => {
  expect(parsePlanningCompletion({choices:[{finish_reason:"stop",message:{content:'{"scenes":[{"prompt":"Walk home"}]}'}}]})).toEqual({scenes:[{prompt:"Walk home"}]});
});
test("Sogni's exact JSON fence is accepted without accepting surrounding prose", () => {
  expect(parsePlanningCompletion({choices:[{finish_reason:"stop",message:{content:'```json\n{"screenplay":"A return home"}\n```'}}]})).toEqual({screenplay:"A return home"});
  expect(() => parsePlanningCompletion({choices:[{finish_reason:"stop",message:{content:'Here is a plan: {"scenes":[]}'}}]})).toThrow("empty or invalid");
});
test("truncated Sogni output cannot pass even when its JSON is valid", () => {
  expect(() => parsePlanningCompletion({choices:[{finish_reason:"length",message:{content:'{"scenes":[]}'}}]})).toThrow("Sogni planning did not finish");
});
test("Sogni refusals and malformed output still fail safely", () => {
  expect(() => parsePlanningCompletion({choices:[{finish_reason:"stop",message:{refusal:"Declined"}}]})).toThrow("Sogni declined");
  expect(() => parsePlanningCompletion({choices:[{finish_reason:"stop",message:{content:"I'm sorry, I cannot assist."}}]})).toThrow("provider declined");
  expect(() => parsePlanningCompletion({choices:[{finish_reason:"stop",message:{content:"not JSON"}}]})).toThrow("empty or invalid");
});test("streamed Sogni plans are rebuilt into a complete structured result", () => {
  const raw = 'data: {"choices":[{"delta":{"content":"{\\"screenplay\\":"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{"content":"\\"Home\\"}"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n';
  expect(parsePlanningCompletion(collectPlanningStream(raw))).toEqual({screenplay:"Home"});
  expect(() => parsePlanningCompletion(collectPlanningStream('data: {"choices":[{"delta":{"content":"{"}}]}\n'))).toThrow("did not finish");
});
