type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue => value && typeof value === "object" ? value as RecordValue : {};

// Only coordinates returned by the authenticated workflow may be renewed.
export function sogniResultCoordinates(artifact: unknown) {
  const item = record(artifact);
  if (typeof item.url !== "string") return null;
  try {
    const url = new URL(item.url);
    if (url.protocol !== "https:" || url.hostname !== "media.sogni.ai") return null;
    const match = url.pathname.match(/^\/(video|image|audio)\/\d{4}-\d{2}-\d{2}\/([A-Za-z0-9-]+)\/complete-([A-Za-z0-9-]+)\.[A-Za-z0-9]+$/);
    if (!match) return null;
    const metadata = record(item.metadata);
    if (metadata.projectId && metadata.projectId !== match[2]) return null;
    return { kind: match[1], projectId: match[2], resultId: match[3] };
  } catch { return null; }
}

export function sogniResultWithheld(project: unknown, resultId: string): boolean {
  const jobs = record(project).completedWorkerJobs;
  if (!Array.isArray(jobs)) return false;
  return jobs.map(record).some(job => job.imgID === resultId && (job.triggeredNSFWFilter === true || job.reason === "sensitiveContent"));
}

export const SOGNI_OUTPUT_WITHHELD = "SOGNI_OUTPUT_WITHHELD";
export function withheldMessage(model: string) {
  return `Sogni withheld this ${model} output through its sensitive-content filter, so there is no file to download. Revise the scene or image brief before generating again; retrying the same request will not recover a file. Other saved clips and your draft are preserved.`;
}