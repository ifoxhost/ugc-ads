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
test("terminal message-style stream events retain their completed JSON instead of becoming empty", () => {
  const raw = 'data: {"choices":[{"message":{"content":"{\\"screenplay\\":\\"Home\\"}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n';
  expect(parsePlanningCompletion(collectPlanningStream(raw))).toEqual({screenplay:"Home"});
});
test("a provider that returns a normal JSON completion despite stream true is accepted", () => {
  const raw = JSON.stringify({choices:[{message:{content:'{"screenplay":"Home"}'},finish_reason:"stop"}]});
  expect(parsePlanningCompletion(collectPlanningStream(raw))).toEqual({screenplay:"Home"});
});
test("exact inline JSON fences and text content blocks are accepted without extracting prose", () => {
  expect(parsePlanningCompletion({choices:[{finish_reason:"stop",message:{content:'```json {"screenplay":"Home"}```'}}]})).toEqual({screenplay:"Home"});
  expect(parsePlanningCompletion({choices:[{finish_reason:"stop",message:{content:[{type:"text",text:'{"screenplay":"Home"}'}]}}]})).toEqual({screenplay:"Home"});
});
test("message-style refusal beats completed text and malformed stream events cannot be silently dropped", () => {
  const refusal='data: {"choices":[{"message":{"content":"{\\"screenplay\\":\\"Home\\"}","refusal":"Declined"},"finish_reason":"stop"}]}\n\n';
  expect(() => parsePlanningCompletion(collectPlanningStream(refusal))).toThrow("Sogni declined");
  const malformed='data: not valid JSON\n\ndata: {"choices":[{"delta":{"content":"{\\"screenplay\\":\\"Home\\"}"},"finish_reason":"stop"}]}\n\n';
  expect(() => parsePlanningCompletion(collectPlanningStream(malformed))).toThrow("did not finish");
});
test("refusal content blocks cannot be hidden behind otherwise valid text blocks", () => {
  expect(() => parsePlanningCompletion({choices:[{finish_reason:"stop",message:{content:[{type:"text",text:'{"screenplay":"Home"}'},{type:"refusal",refusal:"Declined"}]}}]})).toThrow("Sogni declined");
});
test("a full final snapshot replaces streamed deltas instead of duplicating the JSON", () => {
  const raw='data: {"choices":[{"delta":{"content":"{\\"screenplay\\":"}}]}\n\ndata: {"choices":[{"message":{"content":"{\\"screenplay\\":\\"Home\\"}"},"finish_reason":"stop"}]}\n\n';
  expect(parsePlanningCompletion(collectPlanningStream(raw))).toEqual({screenplay:"Home"});
});
