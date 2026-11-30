"use client";
import * as React from "react";
import { uniqueTexts } from "@/lib/utils";
import { Icon } from "@/lib/icons";
import { Modal, Button, AIPill } from "@/components/ui";
import { Dropzone, FileRow } from "./Dropzone";
import { apiUpload, apiFetch } from "@/lib/api";
import { employmentTypeLabel, experienceLevelLabel, normalizeEmploymentType, normalizeExperienceLevel } from "@/lib/job-labels";

interface ParsedJD {
  title: string;
  department?: string | null;
  location?: string | null;
  employment_type?: string | null;
  experience_level?: string | null;
  salary_range?: string | null;
  required_skills: string[];
  nice_to_have_skills: string[];
  parse_id?: string;
}

interface JDUploadModalProps {
  onClose: () => void;
  onParsed?: (jd: ParsedJD) => void;
}

/** 90 s of 2 s polls. A parse that has not answered by then will not. */
const MAX_POLLS = 45;

export function JDUploadModal({ onClose, onParsed }: JDUploadModalProps) {
  const [stage, setStage] = React.useState<"drop" | "parsing" | "done" | "error">("drop");
  const [file, setFile] = React.useState<File | null>(null);
  const [parsed, setParsed] = React.useState<ParsedJD | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const pollRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

  // Clear polling on unmount
  React.useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  const handleFiles = async (files: any[]) => {
    const f = files[0];
    setFile(f);
    setStage("parsing");

    try {
      const formData = new FormData();
      formData.append("file", f);
      const { parseId } = await apiUpload<{ parseId: string }>("/api/jobs/parse-jd", formData);

      // The parse runs after the upload response; a worker that is cut off
      // never writes a result, and the API then says "processing" for a day.
      let polls = 0;
      pollRef.current = setInterval(async () => {
        if (++polls > MAX_POLLS) {
          clearInterval(pollRef.current!);
          pollRef.current = null;
          setError("This is taking longer than it should. Try again.");
          setStage("error");
          return;
        }
        try {
          const state = await apiFetch<{ status: string; result?: ParsedJD; error?: string }>(
            `/api/jobs/parse-jd/${parseId}`
          );

          if (state.status === "done" && state.result) {
            clearInterval(pollRef.current!);
            pollRef.current = null;
            setParsed(state.result);
            setStage("done");
          } else if (state.status === "error") {
            clearInterval(pollRef.current!);
            pollRef.current = null;
            setError(state.error ?? "Parsing failed");
            setStage("error");
          }
        } catch {
          // network error during poll — keep trying
        }
      }, 2000);
    } catch (err: any) {
      setError(err?.message ?? "Failed to parse job description");
      setStage("error");
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      width={620}
      title={
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span>Upload job description</span>
          <AIPill>AI-parsed</AIPill>
        </div>
      }
      subtitle="Upload a PDF or Word (.docx) file and we'll fill in the role and its requirements."
      footer={
        stage === "done" ? (
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="secondary" onClick={() => { setStage("drop"); setParsed(null); setFile(null); }}>
              Re-upload
            </Button>
            <Button variant="primary" icon={<Icon.ArrowRight size={13} />} onClick={() => { onParsed?.(parsed!); onClose(); }}>
              Continue with these fields
            </Button>
          </>
        ) : stage === "error" ? (
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button variant="secondary" onClick={() => { onParsed?.(null as any); onClose(); }}>
              Skip — start from scratch
            </Button>
          </>
        )
      }
    >
      {stage === "drop" && (
        <div>
          <Dropzone onFiles={handleFiles} />
          <div style={{ marginTop: 16, padding: 14, background: "var(--surface-2)", borderRadius: 10, display: "flex", gap: 12, alignItems: "flex-start" }}>
            <Icon.Info size={16} style={{ color: "var(--primary-3)", flexShrink: 0, marginTop: 1 }} />
            <div className="small" style={{ color: "var(--text-2)", lineHeight: 1.5 }}>
              <b style={{ color: "var(--text)" }}>What we extract:</b> role title, department, location, employment type, level, salary range, description, required and nice-to-have skills, minimum years of experience and education. Scoring weights are not set from the file — you set them in the Scoring priorities step. Everything is editable.
            </div>
          </div>
        </div>
      )}

      {stage === "parsing" && (
        <div>
          {/* One honest state: the API reports only "processing" until it is done.
              A percentage and a timed list of steps used to be invented here (SYN-020). */}
          <FileRow name={file?.name || "job-description.pdf"} size="" status="parsing" sub="Reading the job description" />
          <div className="small" style={{ color: "var(--muted)", marginTop: 10 }}>
            This usually takes less than a minute.
          </div>
        </div>
      )}

      {stage === "error" && (
        <div style={{ padding: 32, textAlign: "center" }}>
          <Icon.X size={32} style={{ color: "var(--danger)", marginBottom: 12 }} />
          <div style={{ fontWeight: 500, marginBottom: 8 }}>Parsing failed</div>
          <div className="small" style={{ color: "var(--muted)", marginBottom: 16 }}>{error}</div>
          <Button variant="secondary" onClick={() => { setStage("drop"); setFile(null); setError(null); }}>
            Try again
          </Button>
        </div>
      )}

      {stage === "done" && parsed && (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
            <Icon.Check size={16} stroke={3} style={{ color: "var(--success)" }} />
            <span style={{ fontWeight: 500 }}>Parsed successfully</span>
            <span className="small" style={{ color: "var(--muted)" }}>· edit any field on the next steps</span>
          </div>

          <div className="tsParsed">
            <div className="tsParsed-row">
              <span className="tiny">Role</span>
              <div style={{ fontWeight: 500 }}>{parsed.title}</div>
            </div>
            {parsed.department && (
              <div className="tsParsed-row">
                <span className="tiny">Department</span>
                <div>{parsed.department}</div>
              </div>
            )}
            {parsed.location && (
              <div className="tsParsed-row">
                <span className="tiny">Location</span>
                <div>{parsed.location}</div>
              </div>
            )}
            {parsed.salary_range && (
              <div className="tsParsed-row">
                <span className="tiny">Comp band</span>
                <div className="mono">{parsed.salary_range}</div>
              </div>
            )}
            {(parsed.employment_type || parsed.experience_level) && (
              <div className="tsParsed-row">
                <span className="tiny">Type · Level</span>
                {/* What the form will be filled with: the parsed text mapped to an option, by its name (SYN-025). */}
                <div>{[
                  parsed.employment_type && employmentTypeLabel(normalizeEmploymentType(parsed.employment_type)),
                  parsed.experience_level && experienceLevelLabel(normalizeExperienceLevel(parsed.experience_level)),
                ].filter(Boolean).join(" · ")}</div>
              </div>
            )}
          </div>

          {parsed.required_skills.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div className="tiny" style={{ marginBottom: 8 }}>
                Required skills <span style={{ color: "var(--success)" }}>· {uniqueTexts(parsed.required_skills).length} extracted</span>
              </div>
              <div className="tsChips">
                {uniqueTexts(parsed.required_skills).map((s) => (
                  <span key={s} className="tsChip tsChip-required">
                    <Icon.Check size={10} stroke={3} />
                    {s}
                  </span>
                ))}
              </div>
            </div>
          )}

          {parsed.nice_to_have_skills.length > 0 && (
            <div style={{ marginTop: 14 }}>
              <div className="tiny" style={{ marginBottom: 8 }}>Nice-to-have</div>
              <div className="tsChips">
                {uniqueTexts(parsed.nice_to_have_skills).map((s) => (
                  <span key={s} className="tsChip">{s}</span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export type { ParsedJD };
