"use client";
import * as React from "react";
import { DOCX_FRAME_SANDBOX, drawDocx, fitDocxFrame, linkParts, watchDocxFrame } from "@/lib/docx-frame";
import { plural } from "@/lib/utils";

/** The height in px of the row "Links in this file" (`.tsDocx-links` in globals.css). */
const LINKS_ROW = 32;

/**
 * A Word file as its own pages (SYN-159), as wide as the box this is in.
 * `lib/docx-frame.ts` draws the file into a frame that can do nothing. A link of
 * the file cannot be pressed there: a file says how large its link is, and one
 * as large as the page made every press open an address of a stranger. The
 * addresses are listed in a row under the pages, each with the host that the
 * browser will open, and a press there opens one in a new tab (SYN-162).
 *
 * `file` is null while it loads. `zoom` is a percentage; 100 fits the width.
 * `onFail` is called when the file cannot be drawn (not a Word file, damaged,
 * above a limit, empty, or one whose drawing stopped the page, now or before:
 * SYN-163): the screen then shows what it has for such a file.
 */
export function DocxPreview({ file, zoom = 100, title, onFail, style }: {
  file: Blob | null;
  zoom?: number;
  title: string;
  onFail: () => void;
  style?: React.CSSProperties;
}) {
  const el = React.useRef<HTMLDivElement>(null);
  const [outer, setBox] = React.useState({ w: 0, h: 0 });
  const frame = React.useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = React.useState<{ html: string; width: number; links: string[]; more: number; id: string } | null>(null);
  // The pages get the box without the row of the links.
  const box = { w: outer.w, h: Math.max(0, outer.h - (doc && doc.links.length > 0 ? LINKS_ROW : 0)) };
  const fail = React.useRef(onFail);
  fail.current = onFail;

  React.useEffect(() => {
    const node = el.current;
    if (!node) return;
    const measure = () => setBox({ w: node.clientWidth, h: node.clientHeight });
    // The observer also tells the size that the box has when it starts.
    const seen = new ResizeObserver(measure);
    seen.observe(node);
    return () => seen.disconnect();
  }, []);

  React.useEffect(() => {
    setDoc(null);
    if (!file) return;
    let stale = false;
    drawDocx(file).then(
      (drawn) => { if (!stale) setDoc(drawn); },
      () => { if (!stale) fail.current(); },
    );
    return () => { stale = true; };
  }, [file]);

  const fit = doc && fitDocxFrame(box, doc.width, zoom);
  const shown = Boolean(doc && fit);
  // A layout effect: the file has its mark before the browser draws the frame. A frame that stops the page is taken away.
  React.useLayoutEffect(() => {
    if (!doc || !frame.current) return;
    return watchDocxFrame(doc.id, frame.current, () => { setDoc(null); fail.current(); });
  }, [doc, shown]);
  return (
    <div ref={el} className="tsDocx" style={style}>
      {doc && fit ? (
        // The frame is drawn smaller or larger than it is; this box has the size that is seen.
        <div style={{ width: fit.shownWidth, height: box.h, overflow: "hidden", margin: "0 auto" }}>
          <iframe
            sandbox={DOCX_FRAME_SANDBOX}
            srcDoc={doc.html}
            title={title}
            ref={frame}
            style={{ width: doc.width, height: fit.frameHeight, border: "none", display: "block", transform: `scale(${fit.scale})`, transformOrigin: "0 0" }}
          />
        </div>
      ) : (
        <div className="small" style={{ color: "var(--muted)", padding: 12 }}>Loading the file…</div>
      )}
      {doc && doc.links.length > 0 && (
        <details className="tsDocx-links">
          <summary>{plural(doc.links.length + doc.more, "link")} in this file</summary>
          <div className="tsDocx-linksList">
            <div className="small">Links cannot be pressed in the preview. Check the address, then open it in a new tab.</div>
            <ul>
              {doc.links.map((href) => {
                const { host, address } = linkParts(href);
                return (
                  <li key={href}>
                    <a href={href} target="_blank" rel="noopener noreferrer" title={address}>
                      <b>{host}</b>
                      <span>{address}</span>
                    </a>
                  </li>
                );
              })}
            </ul>
            {doc.more > 0 && <div className="small">And {doc.more} more that are not listed.</div>}
          </div>
        </details>
      )}
    </div>
  );
}
