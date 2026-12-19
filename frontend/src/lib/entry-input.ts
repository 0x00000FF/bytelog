import type { Entry, ReferenceInput } from "./types";

/** An entry's references as the API takes them back. One to an entry the reader cannot see is dropped. */
export function referenceInputs(entry: Entry): ReferenceInput[] {
  return entry.references.flatMap((r): ReferenceInput[] => {
    if (r.kind === "entry") return r.entryId ? [{ kind: "entry", entryId: r.entryId, label: r.label ?? undefined }] : [];
    const { kind, authors, title, date, publisher, volume, issue, pageStart, pageEnd, doi, url } = r;
    return [{ kind, authors, title, date, publisher, volume, issue, pageStart, pageEnd, doi, url }];
  });
}
