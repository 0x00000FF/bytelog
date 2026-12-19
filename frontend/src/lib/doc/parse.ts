import { DOC_VERSION, type Doc } from "./schema";

/** A document from a body's JSON text (as the API returns it), or null when it isn't one. */
export function parseDoc(body: string | null | undefined): Doc | null {
  if (!body) return null;
  try {
    const d = JSON.parse(body) as Doc;
    return d && d.v === DOC_VERSION && Array.isArray(d.rows) ? { ...d, refs: Array.isArray(d.refs) ? d.refs : [] } : null;
  } catch {
    return null;
  }
}
