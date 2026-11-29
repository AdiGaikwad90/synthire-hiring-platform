"use client";
import * as React from "react";
import { Icon } from "@/lib/icons";
import { ScorePill, AIPill } from "@/components/ui";
import type { UploadRowStatus } from "@/lib/upload-status";
import { UPLOAD_STATUS_LABELS } from "@/lib/upload-status";

interface DropzoneProps {
  onFiles: (files: File[] | { name: string }[]) => void;
  multiple?: boolean;
  accept?: string;
  hint?: string;
}

/**
 * What the upload endpoints take (SYN-020): PDF and DOCX, recognised by their
 * first bytes, up to MAX_UPLOAD_BYTES (10 MB in every environment of
 * backend/wrangler.toml). Change the server and this text together — the text
 * once promised plain text, .doc and "up to 200 files".
 */
const ACCEPTED = "PDF or Word (.docx)";
const MAX_SIZE = "10 MB";

export function Dropzone({ onFiles, multiple, accept = ".pdf,.docx", hint }: DropzoneProps) {
  const [over, setOver] = React.useState(false);
  const inputId = React.useId();

  const handleFiles = (files: FileList | null) => {
    const arr = Array.from(files || []);
    if (arr.length) onFiles(multiple ? arr : [arr[0]]);
  };

  return (
    <div
      className={`tsDrop ${over ? "tsDrop-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        handleFiles(e.dataTransfer.files);
      }}
    >
      <input
        id={inputId}
        type="file"
        multiple={multiple}
        accept={accept}
        style={{ display: "none" }}
        onChange={(e) => handleFiles(e.target.files)}
      />
      <div className="tsDrop-icon">
        <Icon.Upload size={22} />
      </div>
      <div style={{ fontSize: 14, fontWeight: 500 }}>
        {over ? "Drop to upload" : multiple ? "Drag & drop resumes here" : "Drag & drop a JD here"}
      </div>
      <div className="small" style={{ color: "var(--muted)", marginTop: 4 }}>
        {hint || `${ACCEPTED} — up to ${MAX_SIZE}${multiple ? " each" : ""}`}
      </div>
      <label htmlFor={inputId} className="tsBtn tsBtn-secondary tsBtn-sm" style={{ marginTop: 14, cursor: "pointer" }}>
        <Icon.FileText size={12} /> Browse files
      </label>
    </div>
  );
}

interface FileRowProps {
  name: string;
  size: string;
  status: UploadRowStatus;
  score?: number | null;
  sub?: string;
}

export function FileRow({ name, size, status, score, sub }: FileRowProps) {
  return (
    <div className="tsFileRow">
      <div className="tsFileRow-icon">
        <Icon.FileText size={14} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {name}
        </div>
        <div className="small" style={{ color: "var(--muted)" }}>
          {size} · {sub || UPLOAD_STATUS_LABELS[status]}
        </div>
      </div>
      {status === "uploading" && (
        <div className="tsFileRow-status">
          <span className="tsFileRow-spin" />
          <span className="small">Uploading</span>
        </div>
      )}
      {status === "queued" && (
        <div className="tsFileRow-status">
          <span className="tsFileRow-spin" />
          <span className="small">Queued</span>
        </div>
      )}
      {status === "background" && (
        <span className="small" style={{ color: "var(--muted)" }}>Still processing — results will appear on the candidate page</span>
      )}
      {status === "parsing" && (
        <div className="tsFileRow-status">
          <span className="tsFileRow-spin" />
          <span className="small">Parsing</span>
        </div>
      )}
      {status === "scoring" && (
        <div className="tsFileRow-status">
          <span className="tsFileRow-spin" style={{ borderRightColor: "#A855F7" }} />
          <AIPill>Scoring</AIPill>
        </div>
      )}
      {status === "done" && score != null && <ScorePill score={score} />}
      {status === "done" && score == null && <Icon.Check size={14} stroke={3} style={{ color: "var(--success)" }} />}
      {status === "error" && <span className="tsBadge tsBadge-danger">Failed</span>}
    </div>
  );
}
