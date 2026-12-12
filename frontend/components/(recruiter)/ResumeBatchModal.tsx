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
import { uploadRow, isSettledUploadStatus, batchOutcome } from "@/lib/upload-status";
import { ListLoadError } from "@/components/shared/ListLoadError";

/** What the dialog itself knows about a file; everything shown is derived from this plus the candidate record. */
interface BatchFile {
  id: string;
  name: string;
  size: string;
  candidateId: string | null;
  uploadError: string | null;
}

interface ResumeBatchModalProps {
  onClose: () => void;
  jobId?: string;
}

export function ResumeBatchModal({ onClose, jobId }: ResumeBatchModalProps) {
  const [files, setFiles] = React.useState<BatchFile[]>([]);
  const [job, setJob] = React.useState(jobId ?? "");
  // Where these resumes came from (SYN-041): optional, one for the whole batch.
  const [source, setSource] = React.useState("");
  const router = useRouter();
  const { data: jobsData, isError: jobsError, refetch: reloadJobs } = useJobs();
  const upload = useUploadResume();
  // Progress checks and the list/count refreshes live in the hook; nothing here
  // owns a timer, so closing the dialog stops them (SYN-005).
  const progress = useUploadProgress(files.flatMap((f) => (f.candidateId ? [f.candidateId] : [])));

  const handleFiles = (fileList: File[]) => {
    const batch = fileList.map((f, i) => ({
      file: f,
      entry: {
        id: `f${Date.now()}-${i}`,
        name: f.name || `resume_${i + 1}.pdf`,
        size: ((f.size / 1024) | 0) + " KB",
        candidateId: null,
        // Resumes are scored against a job; without one the server refuses the
        // file with a field error, so say it plainly and skip the request.
        uploadError: job ? null : "Choose a job first — resumes are scored against a job",
      } as BatchFile,
    }));
    setFiles(batch.map((b) => b.entry));
    if (!job) return;

    const patch = (id: string, change: Partial<BatchFile>) =>
      setFiles((arr) => arr.map((x) => (x.id === id ? { ...x, ...change } : x)));

    batch.forEach(({ file, entry }) => {
      upload.mutateAsync({ file, jobId: job, source: source || undefined })
        .then(({ candidateId }) => patch(entry.id, { candidateId }))
        .catch((err) => patch(entry.id, { uploadError: err instanceof ApiError && err.message ? err.message : "Upload failed" }));
    });
  };

  const rows = files.map((f) => {
    const seen = f.candidateId ? progress.get(f.candidateId) : undefined;
    return {
      ...f,
      ...uploadRow({ accepted: !!f.candidateId, uploadError: f.uploadError, candidate: seen?.candidate ?? null, ticks: seen?.ticks ?? 0 }),
    };
  });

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
      onClose={onClose}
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
          ? "Drop one or more resumes — each one is read and scored against the job."
          : stage === "processing"
            ? "Each resume is read, then scored against the job. You can close this dialog — processing continues."
            : outcome.summary
      }
      footer={
        stage === "done" ? (
          <>
            <Button variant="ghost" onClick={onClose}>Close</Button>
            <Button variant="secondary" onClick={() => setFiles([])}>Upload more</Button>
            {/* The candidates exist from the moment a file is accepted: this button only goes to them.
                It used to read as if this click added them, and closed with a message saying so (SYN-032). */}
            {outcome.canViewCandidates && (
              <Button
                variant="primary"
                icon={<Icon.ArrowRight size={13} />}
                onClick={() => { onClose(); router.push(jobTabHref(job, 'candidates')); }}
              >
                View candidates
              </Button>
            )}
          </>
        ) : stage === "processing" ? (
          // Not "Cancel": closing stops nothing — uploads in flight finish, and
          // accepted files are processed on the queue.
          <Button variant="ghost" onClick={onClose}>Close</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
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
          </div>
          <div style={{ marginBottom: 14 }}>
            <div className="tiny" style={{ marginBottom: 6 }}>Source (optional)</div>
            <Select
              aria-label="Source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              options={[
                { value: "", label: "Not recorded" },
                ...CANDIDATE_SOURCES.map((s) => ({ value: s, label: sourceLabel(s) })),
              ]}
            />
          </div>
          <Dropzone onFiles={handleFiles} multiple />
          <div style={{ marginTop: 14, display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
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
          </div>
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
