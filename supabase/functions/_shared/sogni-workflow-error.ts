const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};

/** Read only failure messages, never prompts or ordinary progress events. */
export function sogniWorkflowError(value: unknown): string | null {
  const workflow = record(value);
  const plan = record(workflow.plan);
  const events = [...(Array.isArray(workflow.events) ? workflow.events : []), ...(Array.isArray(plan.events) ? plan.events : [])];
  const failure = events.map(record).reverse().find(event => ["workflow_waiting_for_user", "step_failed", "workflow_failed"].includes(String(event.type)) && typeof event.message === "string" && event.message.trim());
  if (failure) return String(failure.message);
  for (const step of Array.isArray(workflow.steps) ? workflow.steps : []) {
    const error = record(step).error;
    if (typeof error === "string" && error.trim()) return error;
    if (typeof record(error).message === "string") return String(record(error).message);
  }
  const error = workflow.error;
  if (typeof error === "string" && error.trim()) return error;
  return typeof record(error).message === "string" ? String(record(error).message) : null;
}

export function sogniPauseCode(reason: unknown): string {
  return reason === "permission_required" ? "SOGNI_PERMISSION_REQUIRED" : reason === "safety_review_required" ? "SOGNI_SAFETY_REVIEW_REQUIRED" : "SOGNI_WORKFLOW_PAUSED";
}