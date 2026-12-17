"use client";
import { jobTabHref } from "@/lib/job-tab";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Modal, Button, Badge, AIPill, Select } from "@/components/ui";
import { Dropzone, FileRow } from "./Dropzone";
import { useJobs } from "@/hooks/queries/useJobs";
import { CANDIDATE_SOURCES, sourceLabel } from "@/lib/sources";
import { useUploadResume, useUploadProgress } from "@/hooks/queries/useCandidates";
import { ApiError } from "@/lib/api";
import { uploadRow, isSettledUploadStatus, batchOutcome, fileSizeLabel, pickedFileProblem, withoutRepeats } from "@/lib/upload-status";
import { plural, withinDoubleClick } from "@/lib/utils";
import { ListLoadError } from "@/components/shared/ListLoadError";

/** What the dialog itself knows about a file; everything shown is derived from this plus the candidate record. */
interface BatchFile {
  id: string;
  name: string;
  size: string;
  candidateId: string | null;
  uploadError: string | null;
}

/** A file on the list before the upload: checked in the browser, not sent yet (SYN-115). */
interface PickedFile {
  file: File;
  /** Why it cannot be uploaded, or null. */
  problem: string | null;
}

const pickKey = (f: File) => `${f.name}|${f.size}|${f.lastModified}`;

interface ResumeBatchModalProps {
  onClose: () => void;
  jobId?: string;
}

export function ResumeBatchModal({ onClose, jobId }: ResumeBatchModalProps) {
  const [picked, setPicked] = React.useState<PickedFile[]>([]);
  const [files, setFiles] = React.useState<BatchFile[]>([]);
  // When the upload was started. A double click on "Upload" must not send the
  // batch twice. Its second click must do nothing else either: the dialog
  // changes size under the pointer, so that click lands on the backdrop (which
  // closes the dialog) or on a button that took the place of "Upload" (SYN-138).
  const startedAt = React.useRef(0);
  const unlessJustStarted = (act: () => void) => () => { if (!withinDoubleClick(startedAt.current)) act(); };
  const close = unlessJustStarted(onClose);
  const [job, setJob] = React.useState(jobId ?? "");
  // Where these resumes came from (SYN-041): optional, one for the whole batch.
  const [source, setSource] = React.useState("");
  const router = useRouter();
  const { data: jobsData, isError: jobsError, refetch: reloadJobs } = useJobs();
  const upload = useUploadResume();
  // Progress checks and the list/count refreshes live in the hook; nothing here
  // owns a timer, so closing the dialog stops them (SYN-005).
  const progress = useUploadProgress(files.flatMap((f) => (f.candidateId ? [f.candidateId] : [])));

  // Picking only adds to the list. Each file gets the API's own checks here,
  // before anything is sent; a file picked twice is listed once.
  const addFiles = async (fileList: File[]) => {
    const checked = await Promise.all(fileList.map(async (file) => ({ file, problem: await pickedFileProblem(file) })));
    setPicked((list) => {
      const fresh = new Set(withoutRepeats(list.map((p) => p.file), checked.map((c) => c.file)));
      return [...list, ...checked.filter((c) => fresh.has(c.file))];
    });
  };
  // When a row goes, the next row's remove button is under the pointer: the
  // second click of a double click must not take that file off too (UI_CONVENTIONS §7).
  const removedAt = React.useRef(0);
  const remove = (p: PickedFile) => () => {
    if (withinDoubleClick(removedAt.current)) return;
    removedAt.current = Date.now();
    setPicked((list) => list.filter((x) => x !== p));
  };
  const ready = picked.filter((p) => !p.problem);

  const startUpload = () => {
    // Resumes are scored against a job: the button is off without one.
    if (!job || ready.length === 0 || withinDoubleClick(startedAt.current)) return;
    startedAt.current = Date.now();
    const batch = ready.map(({ file }, i) => ({
      file,
      entry: {
        id: `f${Date.now()}-${i}`,
        name: file.name || `resume_${i + 1}.pdf`,
        size: fileSizeLabel(file.size),
        candidateId: null,
        uploadError: null,
      } as BatchFile,
    }));
    setPicked([]);
    setFiles(batch.map((b) => b.entry));

    const patch = (id: string, change: Partial<BatchFile>) =>
      setFiles((arr) => arr.map((x) => (x.id === id ? { ...x, ...change } : x)));

    batch.forEach(({ file, entry }) => {
      upload.mutateAsync({ file, jobId: job, source: source || undefined })
        .then(({ candidateId }) => patch(entry.id, { candidateId }))
        .catch((err) => patch(entry.id, { uploadError: err instanceof ApiError && err.message ? err.message : "Upload failed" }));
    });
  };

  const rows = files.map((f) => ({
    ...f,
    ...uploadRow({
      accepted: !!f.candidateId,
      uploadError: f.uploadError,
      candidate: (f.candidateId && progress.byId[f.candidateId]) || null,
      ticks: progress.quiet,
    }),
  }));

  const stage: "drop" | "processing" | "done" =
    rows.length === 0 ? "drop" : rows.every((r) => isSettledUploadStatus(r.status)) ? "done" : "processing";

  const sortedFiles = [...rows].sort((a, b) => (b.score || 0) - (a.score || 0));
  const highMatches = sortedFiles.filter((f) => (f.score || 0) >= 80).length;
  const mediumMatches = sortedFiles.filter((f) => (f.score || 0) >= 60 && (f.score || 0) < 80).length;
  // What the finished dialog says, and whether there are candidates to view (SYN-032).
  const outcome = batchOutcome(rows);
  // Only files that were actually scored — a failed upload is not a low score.
  const belowThreshold = sortedFiles.filter((f) => f.score != null && f.score < 60).length;

  return (
    <Modal
      open
      onClose={close}
      width={720}
      title={
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span>Upload resumes</span>
          {stage === "processing" && <Badge variant="warning" dot>Processing</Badge>}
          {stage === "done" && (!outcome.finished
            ? <Badge variant="warning" dot>Still processing</Badge>
            : outcome.canViewCandidates
              ? <Badge variant="success" dot>Complete</Badge>
              : <Badge variant="danger" dot>Not processed</Badge>)}
        </div>
      }
      subtitle={
        stage === "drop"
          ? picked.length > 0
            ? "Check the list, then upload. Each resume is read and scored against the job."
            : "Drop one or more resumes — each one is read and scored against the job."
          : stage === "processing"
            ? "Each resume is read, then scored against the job. You can close this dialog — processing continues."
            : outcome.summary
      }
      footer={
        stage === "done" ? (
          <>
            <Button variant="ghost" onClick={close}>Close</Button>
            <Button variant="secondary" onClick={unlessJustStarted(() => setFiles([]))}>Upload more</Button>
            {/* The candidates exist from the moment a file is accepted: this button only goes to them.
                It used to read as if this click added them, and closed with a message saying so (SYN-032). */}
            {outcome.canViewCandidates && (
              <Button
                variant="primary"
                icon={<Icon.ArrowRight size={13} />}
                onClick={unlessJustStarted(() => { onClose(); router.push(jobTabHref(job, 'candidates')); })}
              >
                View candidates
              </Button>
            )}
          </>
        ) : stage === "processing" ? (
          // Not "Cancel": closing stops nothing — uploads in flight finish, and
          // accepted files are processed on the queue.
          <Button variant="ghost" onClick={close}>Close</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={close}>Cancel</Button>
            {picked.length > 0 && (
              <Button variant="primary" icon={<Icon.Upload size={13} />} disabled={!job || ready.length === 0} onClick={startUpload}>
                Upload {plural(ready.length, "file")}
              </Button>
            )}
          </>
        )
      }
    >
      {stage === "drop" && (
        <div>
          <div style={{ marginBottom: 14 }}>
            <div className="tiny" style={{ marginBottom: 6 }}>Score against</div>
            <Select
              value={job}
              onChange={(e) => setJob(e.target.value)}
              options={[
                { value: "", label: "Select a job…" },
                ...(jobsData?.items ?? []).map((j) => ({
                  value: j.id,
                  label: j.department ? `${j.title} · ${j.department}` : j.title,
                })),
              ]}
            />
            {jobsError && <ListLoadError what="the jobs" onRetry={() => reloadJobs()}/>}
            {picked.length > 0 && !job && (
              <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 6 }}>
                Choose a job first — resumes are scored against a job.
              </div>
            )}
          </div>
          <div style={{ marginBottom: 14 }}>
            <Select
              label="Source (optional)"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              options={[
                { value: "", label: "Not recorded" },
                ...CANDIDATE_SOURCES.map((s) => ({ value: s, label: sourceLabel(s) })),
              ]}
            />
          </div>
          <Dropzone onFiles={addFiles} multiple compact={picked.length > 0} />
          {picked.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div className="small" style={{ marginBottom: 6, color: "var(--muted)" }}>
                {plural(ready.length, "file")} to upload
                {ready.length < picked.length && ` · ${picked.length - ready.length} can't be uploaded and will be left out`}
              </div>
              <div className="tsFileList" style={{ maxHeight: 240 }}>
                {picked.map((p) => (
                  <FileRow
                    key={pickKey(p.file)}
                    name={p.file.name}
                    size={fileSizeLabel(p.file.size)}
                    sub={p.problem ?? "Ready to upload"}
                    problem={!!p.problem}
                    onRemove={remove(p)}
                  />
                ))}
              </div>
            </div>
          )}
          {picked.length === 0 && <div style={{ marginTop: 14, display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
            {[
              { icon: <Icon.FileText size={14} />, t: "Text-based files", s: "Scanned or image-only pages can't be read" },
              { icon: <Icon.Target size={14} />, t: "Scored against the job", s: "With the job's skills and scoring weights" },
              { icon: <Icon.Cpu size={14} />, t: "Usually under a minute each", s: "Runs in the background after upload" },
            ].map((it) => (
              <div key={it.t} className="tsCapsule">
                <div style={{ color: "var(--primary-3)" }}>{it.icon}</div>
                <div style={{ fontSize: 12, fontWeight: 500, marginTop: 6 }}>{it.t}</div>
                <div className="small" style={{ color: "var(--muted)" }}>{it.s}</div>
              </div>
            ))}
          </div>}
        </div>
      )}

      {(stage === "processing" || stage === "done") && (
        <div>
          {stage === "processing" && (
            <div className="ai-border" style={{ padding: 14, borderRadius: 12, marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                <AIPill>Live progress</AIPill>
                <span className="mono small">
                  {rows.filter((f) => f.status === "done").length}/{rows.length} scored
                </span>
              </div>
              <div className="tsBigProgress" style={{ height: 6 }}>
                <div
                  className="tsBigProgress-fill"
                  style={{ width: `${(rows.filter((f) => f.status === "done").length / Math.max(1, rows.length)) * 100}%` }}
                />
              </div>
            </div>
          )}

          {stage === "done" && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 14 }}>
              <div className="tsResStat">
                <div className="mono" style={{ fontSize: 24, fontWeight: 600, color: "var(--success)" }}>{highMatches}</div>
                <div className="small" style={{ color: "var(--muted)" }}>Strong (≥80%)</div>
              </div>
              <div className="tsResStat">
                <div className="mono" style={{ fontSize: 24, fontWeight: 600, color: "var(--warning)" }}>{mediumMatches}</div>
                <div className="small" style={{ color: "var(--muted)" }}>Medium (60-79%)</div>
              </div>
              <div className="tsResStat">
                <div className="mono" style={{ fontSize: 24, fontWeight: 600, color: "var(--muted)" }}>
                  {belowThreshold}
                </div>
                <div className="small" style={{ color: "var(--muted)" }}>Below threshold</div>
              </div>
            </div>
          )}

          <div className="tsFileList">
            {(stage === "done" ? sortedFiles : rows).map((f) => (
              <FileRow key={f.id} name={f.name} size={f.size} status={f.status} score={f.score} sub={f.sub} />
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
