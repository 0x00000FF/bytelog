"use client";

import { HashMismatchError } from "@/lib/doc/files";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useI18n } from "@/i18n/client";
import type { FileRef } from "@/lib/doc/schema";
import { PreviewStatus } from "./PreviewStatus";

/** Pages rendered at first, and per "more" click. */
const PAGE_STEP = 3;

type PdfJs = typeof import("pdfjs-dist");
let pdfjs: Promise<PdfJs> | null = null;

/**
 * pdf.js, loaded on first use, with its worker bundled and served from this site ('self'): no
 * iframe or <object> (the CSP allows neither) and no eval.
 */
function loadPdfJs(): Promise<PdfJs> {
  pdfjs ??= import("pdfjs-dist").then((lib) => {
    if (!lib.GlobalWorkerOptions.workerPort) {
      lib.GlobalWorkerOptions.workerPort = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
    }
    return lib;
  });
  pdfjs.catch(() => { pdfjs = null; });
  return pdfjs;
}

function PdfPage({ doc, number }: { doc: PDFDocumentProxy; number: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState<boolean | "hash">(false);

  useEffect(() => {
    let cancelled = false;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    (async () => {
      const page = await doc.getPage(number);
      const el = canvas.current;
      if (cancelled || !el) return;
      const width = el.parentElement?.clientWidth || 640;
      const base = page.getViewport({ scale: 1 });
      const scale = width / base.width;
      const ratio = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: scale * ratio });
      el.width = Math.floor(viewport.width);
      el.height = Math.floor(viewport.height);
      el.style.width = `${Math.floor(viewport.width / ratio)}px`;
      el.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
      task = page.render({ canvas: el, viewport });
      await task.promise;
    })().catch((e: unknown) => {
      if (!cancelled && (e as { name?: string })?.name !== "RenderingCancelledException") setFailed(true);
    });
    return () => { cancelled = true; task?.cancel(); };
  }, [doc, number]);

  return (
    <div className="doc-pdf-page" data-page={number}>
      {failed ? <PreviewStatus failed={failed} /> : <canvas ref={canvas} />}
    </div>
  );
}

/** A PDF's first pages as canvases, scaled to the card's width; more on request. */
export function PdfPreview({ file, open }: { file: FileRef; open: (file: FileRef) => Promise<Blob> }) {
  const { m, plur } = useI18n();
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [failed, setFailed] = useState<boolean | "hash">(false);
  const [shown, setShown] = useState(PAGE_STEP);

  useEffect(() => {
    let live = true;
    let task: { destroy: () => Promise<void> } | null = null;
    (async () => {
      const [lib, blob] = await Promise.all([loadPdfJs(), open(file)]);
      const data = new Uint8Array(await blob.arrayBuffer());
      if (!live) return;
      const loading = lib.getDocument({ data, useWasm: false, enableXfa: false });
      task = loading;
      const loaded = await loading.promise;
      if (live) setDoc(loaded);
    })().catch((e: unknown) => { if (live) setFailed(e instanceof HashMismatchError ? "hash" : true); });
    return () => {
      live = false;
      void task?.destroy();
    };
  }, [file, open]);

  if (failed) return <PreviewStatus failed={failed} />;
  if (!doc) return <PreviewStatus />;
  const count = Math.min(shown, doc.numPages);
  return (
    <div className="doc-pdf">
      {Array.from({ length: count }, (_, i) => <PdfPage key={i} doc={doc} number={i + 1} />)}
      <div className="doc-pdf-foot">
        <span className="muted">{plur(m.fileCard.pages, doc.numPages)}</span>
        {count < doc.numPages && (
          <button type="button" className="link-button" onClick={() => setShown((n) => n + PAGE_STEP)}>{m.fileCard.morePages}</button>
        )}
      </div>
    </div>
  );
}
