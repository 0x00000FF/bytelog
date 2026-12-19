import type { CaptionKind, Inline } from "@/lib/doc/schema";
import { Inlines, type InlineModel } from "./Inlines";
import { captionLabel, type DocModel } from "./model";

/** "그림 1. …" / "Figure 1. …": the kind's label and number, then the caption's runs. */
export function Caption({ as: Tag = "figcaption", className, kind, n, runs, model, children }: {
  as?: "figcaption" | "div"; className?: string; kind: CaptionKind; n?: number; runs?: Inline[]; model: Pick<DocModel, "t"> & InlineModel; children?: React.ReactNode;
}) {
  return (
    <Tag className={className ? `doc-caption ${className}` : "doc-caption"}>
      {runs && n !== undefined && (
        <>
          <span className="doc-caption-label">{captionLabel(model.t, kind)} {n}.</span>
          <span className="doc-caption-text"><Inlines runs={runs} model={model} /></span>
        </>
      )}
      {children}
    </Tag>
  );
}
