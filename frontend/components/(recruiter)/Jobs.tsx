"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Badge, Button, Card, IconButton, SearchInput, useToast } from "@/components/ui";
import { useJobs, useJob, useUpdateJob, useDeleteJob } from "@/hooks/queries/useJobs";
import { ResumeBatchModal } from "./ResumeBatchModal";
import { Candidates } from "./Candidates";
import { apiErrorMessage, apiFetchBlob, ApiError, type ApiJob } from "@/lib/api";
import { JD_WORD_NOTE, jdFile } from "@/lib/jd-file";
import { pdfFrameUrl, saveFile } from "@/lib/resume-file";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { DocxPreview } from "@/components/shared/DocxPreview";
import { formatDate, joinPresent, plural, uniqueTexts } from "@/lib/utils";
import { JOB_STATUSES, employmentTypeLabel, experienceLevelLabel, educationLabel, jobStatusLabel } from "@/lib/job-labels";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { JOB_TABS, jobTab, jobTabHref, type JobTab } from "@/lib/job-tab";

const { useState: useS_jobs, useEffect, useRef } = React;

// ── Job context menu ──────────────────────────────────────────────────────────

function JobContextMenu({ job, onEdit, onStatusChange }: { job: ApiJob; onEdit: () => void; onStatusChange: (s: string) => void }) {
  const [open, setOpen] = useS_jobs(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, setOpen]);

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <IconButton
        icon={<Icon.MoreH size={16}/>}
        label="Job actions"
        onClick={e => { e.stopPropagation(); setOpen(o => !o); }}
      />
      {open && (
        <div style={{ position: "absolute", right: 0, top: "100%", zIndex: 100, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8, padding: "4px 0", minWidth: 160, boxShadow: "0 8px 24px rgba(0,0,0,0.3)" }}>
          <button
            style={{ display: "block", width: "100%", padding: "8px 14px", textAlign: "left", fontSize: 13, background: "none", border: "none", cursor: "pointer", color: "var(--text-1)" }}
            onClick={e => { e.stopPropagation(); setOpen(false); onEdit(); }}
          >
            Edit job
          </button>
          <div style={{ height: 1, background: "var(--border)", margin: "4px 0" }}/>
          {job.status !== "active" && (
            <button
              style={{ display: "block", width: "100%", padding: "8px 14px", textAlign: "left", fontSize: 13, background: "none", border: "none", cursor: "pointer", color: "var(--text-1)" }}
              onClick={e => { e.stopPropagation(); setOpen(false); onStatusChange("active"); }}
            >
              Set Active
            </button>
          )}
          {job.status !== "paused" && (
            <button
              style={{ display: "block", width: "100%", padding: "8px 14px", textAlign: "left", fontSize: 13, background: "none", border: "none", cursor: "pointer", color: "var(--text-1)" }}
              onClick={e => { e.stopPropagation(); setOpen(false); onStatusChange("paused"); }}
            >
              Pause
            </button>
          )}
          {job.status !== "closed" && (
            <button
              style={{ display: "block", width: "100%", padding: "8px 14px", textAlign: "left", fontSize: 13, background: "none", border: "none", cursor: "pointer", color: "var(--text-1)" }}
              onClick={e => { e.stopPropagation(); setOpen(false); onStatusChange("closed"); }}
            >
              Close
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Jobs list (/jobs) ─────────────────────────────────────────────────────────

function Jobs() {
  const router = useRouter();
  const toast = useToast();
  const [filter, setFilter] = useS_jobs("all");
  const [search, setSearch] = useS_jobs("");
  const [view, setView] = useS_jobs("table");

  // isPending, not isLoading: a paused (offline) first load has no data either.
  const { data, isPending: isLoading, isError, refetch } = useJobs();
  const updateJob = useUpdateJob();

  const handleStatusChange = (jobId: string, status: string) => {
    updateJob.mutate({ id: jobId, data: { status } }, {
      onSuccess: () => toast({ message: `Job status updated to ${jobStatusLabel(status)}.` }),
      onError: () => toast({ message: "Failed to update job status.", variant: "error" }),
    });
  };

  const filtered = (data?.items ?? []).filter(j =>
    (filter === "all" || j.status === filter) &&
    (!search || j.title.toLowerCase().includes(search.toLowerCase()))
  );

  if (isLoading) return <div className="tsPage"><div style={{padding:32,color:'var(--muted)'}}>Loading jobs...</div></div>;
  // Nothing to show at all: an empty table would read as "no jobs".
  if (isError && !data) return <div className="tsPage"><div style={{ padding: 32 }}><ListLoadError what="the jobs" onRetry={() => refetch()}/></div></div>;

  return (
    <div className="tsPage">
      <div className="tsPage-head">
        <div className="tsPage-headMain">
          <div className="h1">Jobs</div>
          {/* "Open" is the active jobs only — paused and closed ones were counted too (SYN-029). */}
          <div className="small" style={{ color: "var(--muted)" }}>{plural((data?.items ?? []).filter(j => j.status === "active").length, "open position")}</div>
        </div>
        <div className="tsPage-actions">
          <Button variant="primary" icon={<Icon.Plus size={14}/>} onClick={() => router.push("/jobs/new")}>New job</Button>
        </div>
      </div>

      <div className="tsFilterBar">
        <div className="tsTabs tsTabs-pill">
          {(["all", ...JOB_STATUSES.map(s => s.value)] as const).map(f => (
            <button key={f} className={`tsTab ${filter === f ? "tsTab-active" : ""}`} onClick={() => setFilter(f)}>
              {f === "all" ? "All" : jobStatusLabel(f)}{" "}
              <span className="tsTab-count">{f === "all" ? (data?.pagination?.total ?? 0) : (data?.items ?? []).filter(j => j.status === f).length}</span>
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }}/>
        <SearchInput value={search} onChange={setSearch} placeholder="Search jobs…" kbd=""/>
        <div className="tsViewToggle">
          <button className={view === "table" ? "active" : ""} onClick={() => setView("table")} aria-label="Table"><Icon.List size={14}/></button>
          <button className={view === "grid" ? "active" : ""} onClick={() => setView("grid")} aria-label="Grid"><Icon.Grid size={14}/></button>
        </div>
      </div>

      {/* A failed refresh keeps the last list on screen, under the error. */}
      {isError && <ListLoadError what="the jobs" onRetry={() => refetch()}/>}

      {view === "table" ? (
        <Card padded={false}>
          <div className="tsJobsTable">
            <div className="tsJobsTable-head">
              <div>Role</div><div>Department</div><div>Location</div>
              <div style={{ textAlign: "right" }}>Candidates</div>
              <div></div>
            </div>
            {filtered.length === 0 && (
              <div style={{ padding: "48px 24px", textAlign: "center", color: "var(--muted)" }}>
                No jobs found. <button className="tsLink" onClick={() => router.push("/jobs/new")}>Create your first job →</button>
              </div>
            )}
            {filtered.map((j, i) => (
              <div key={j.id} className="tsJobsTable-row" onClick={() => router.push(`/jobs/${j.id}`)} style={{ animationDelay: `${i * 30}ms` }}>
                <div>
                  <div className="tsJobsTable-title">{j.title}</div>
                  <div className="small">
                    <Badge variant={j.status === "active" ? "success" : j.status === "closed" ? "danger" : "warning"} dot>{jobStatusLabel(j.status)}</Badge>
                    <span style={{ marginLeft: 8, color: "var(--muted)" }}>Created {formatDate(j.created_at)}</span>
                  </div>
                </div>
                <div>{j.department ?? ''}</div>
                <div className="small">{j.location ?? ''}</div>
                <div style={{ textAlign: "right" }}>
                  <div className="mono" style={{ fontWeight: 600 }}>{j.candidate_count ?? '—'}</div>
                  <div className="small">{j.candidate_count === 1 ? "candidate" : "candidates"}</div>
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <JobContextMenu job={j} onEdit={() => router.push(`/jobs/${j.id}/edit`)} onStatusChange={s => handleStatusChange(j.id, s)} />
                </div>
              </div>
            ))}
          </div>
        </Card>
      ) : (
        <div className="tsGrid tsGrid-3">
          {filtered.map(j => (
            <JobCard key={j.id} job={j} onClick={() => router.push(`/jobs/${j.id}`)} onEdit={() => router.push(`/jobs/${j.id}/edit`)} onStatusChange={s => handleStatusChange(j.id, s)}/>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Job detail (/jobs/[jobId]) ────────────────────────────────────────────────

function JobDetail({ jobId }: { jobId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const toast = useToast();
  const { data: job, isLoading } = useJob(jobId);
  const updateJob = useUpdateJob();
  const deleteJob = useDeleteJob();
  const [confirmDelete, setConfirmDelete] = useS_jobs(false);
  const [deleteError, setDeleteError] = useS_jobs<string | null>(null);
  // The tab is the address's, so a reload, Back and a link keep it (SYN-089).
  const tab = jobTab(searchParams.get('tab'));
  const setTab = (t: JobTab) => router.replace(jobTabHref(jobId, t), { scroll: false });
  const [showUpload, setShowUpload] = useS_jobs(false);

  if (isLoading) return <div className="tsPage"><div style={{padding:32,color:'var(--muted)'}}>Loading...</div></div>;
  if (!job) return <div className="tsPage"><div style={{padding:32,color:'var(--muted)'}}>Job not found.</div></div>;

  return (
    <div className="tsPage">
      <div className="tsPage-head">
        <button className="tsBackBtn" onClick={() => router.push("/jobs")}>
          <Icon.ArrowLeft size={14}/> Back to jobs
        </button>
        <div className="tsPage-actions">
          {tab === "candidates" && (
            <Button variant="secondary" icon={<Icon.Upload size={15}/>} onClick={() => setShowUpload(true)}>
              Upload resumes
            </Button>
          )}
          <Button variant="secondary" icon={<Icon.Pencil size={14}/>} onClick={() => router.push(`/jobs/${jobId}/edit`)}>
            Edit job
          </Button>
          <Button variant="ghost" icon={<Icon.Trash size={14}/>} onClick={() => { setDeleteError(null); setConfirmDelete(true); }}>
            Delete job
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete this job?"
        confirmLabel="Delete job"
        cancelLabel="Keep it"
        pending={deleteJob.isPending}
        error={deleteError}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => deleteJob.mutate(jobId, {
          onSuccess: () => { toast({ message: `"${job.title}" was deleted.` }); router.push("/jobs"); },
          // 409 while the job still has candidates or failed uploads: the server's message says how many of each, and is shown as it is (SYN-122).
          onError: (err) => setDeleteError(apiErrorMessage(err, "The job could not be deleted.")),
        })}
      >
        <b>{job.title}</b> and its attached job description are deleted. This cannot be undone.
        <br/>A job with candidates or failed uploads cannot be deleted: remove them first, or set the job to Closed to stop hiring and keep its history.
      </ConfirmDialog>

      {/* Job header */}
      <div style={{ marginBottom: 20, padding: "18px 24px", background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 12 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
              <span style={{ width: 8, height: 8, borderRadius: "50%", background: job.status === "active" ? "var(--success)" : "var(--warning)", display: "inline-block", flexShrink: 0 }}/>
              <span className="h2" style={{ fontSize: 20 }}>{job.title}</span>
            </div>
            <div className="small" style={{ color: "var(--muted)" }}>
              {[job.department, job.location, employmentTypeLabel(job.employment_type)].filter(Boolean).join(" · ")}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            {job.salary_range && <Badge variant="neutral">{job.salary_range}</Badge>}
            <Badge variant={job.status === "active" ? "success" : "warning"}>{jobStatusLabel(job.status)}</Badge>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="tsTabs" style={{ marginBottom: 20 }}>
        {JOB_TABS.map(t => (
          <button key={t} className={`tsTab ${tab === t ? "tsTab-active" : ""}`} onClick={() => setTab(t)}>
            {t.charAt(0).toUpperCase() + t.slice(1)}
            {t === "candidates" && (job.candidate_count ?? 0) > 0 && (
              <span className="tsTab-badge">{job.candidate_count}</span>
            )}
          </button>
        ))}
      </div>

      {tab === "overview" && <JobOverviewTab job={job}/>}
      {tab === "candidates" && <Candidates jobId={job.id} hideUpload/>}
      {tab === "settings" && (
        <JobSettingsTab
          job={job}
          onSave={(data) => updateJob.mutate({ id: jobId, data }, {
            onSuccess: () => toast({ message: "Job updated." }),
          })}
        />
      )}

      {showUpload && <ResumeBatchModal jobId={job.id} onClose={() => setShowUpload(false)}/>}
    </div>
  );
}

// ── Overview tab ──────────────────────────────────────────────────────────────

/** 404: the job has a file on record, but storage no longer holds it. */
const loadProblem = (e: unknown) => e instanceof ApiError && e.status === 404
  ? "This file is no longer in storage."
  : "The file could not be loaded. Try again.";

/**
 * The job description file that was uploaded with the job, shown with the page
 * as a resume is on the candidate page: a PDF in a frame, a Word file as its
 * pages (SYN-160). "Hide" closes it, "Download" saves it (SYN-033).
 */
function JobDescriptionFile({ job }: { job: ApiJob }) {
  const file = jdFile(job);
  const hasFile = file !== null;
  const [blob, setBlob] = React.useState<Blob | null>(null);
  const [url, setUrl] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(true);
  const [busy, setBusy] = React.useState<"view" | "download" | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [wordFailed, setWordFailed] = React.useState(false);

  // A request that answers after the card is gone must not leave a file in memory.
  const alive = React.useRef(true);
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  React.useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  // The card is keyed on the file, so this asks one time for a file. A file that
  // did not load closes the card: "View" then asks again.
  React.useEffect(() => {
    if (!hasFile) return;
    let stale = false;
    apiFetchBlob(`/api/jobs/${job.id}/jd`).then(
      (got) => { if (!stale) { setBlob(got); setUrl(URL.createObjectURL(got)); } },
      (e) => { if (!stale) { setError(loadProblem(e)); setOpen(false); } },
    );
    return () => { stale = true; };
  }, [job.id, hasFile]);

  if (!file) return null;
  // The first load has no button of its own: nothing is saved before the file is there.
  const loading = open && !url;

  const run = async (what: "view" | "download") => {
    setBusy(what);
    setError(null);
    try {
      let fileUrl = url;
      if (!fileUrl) {
        const got = await apiFetchBlob(`/api/jobs/${job.id}/jd`);
        if (!alive.current) return;
        fileUrl = URL.createObjectURL(got);
        setBlob(got);
        setUrl(fileUrl);
      }
      if (what === "view") { setOpen(true); return; }
      saveFile(fileUrl, file.filename);
    } catch (e) {
      setError(loadProblem(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card padded>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <Icon.FileText size={18} style={{ color: "var(--text-2)", flexShrink: 0 }}/>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="h4">Job description file</div>
          <div className="small" style={{ color: "var(--muted)" }}>{file.kind}</div>
        </div>
        {open
          ? <Button variant="secondary" size="sm" aria-expanded onClick={() => setOpen(false)}>Hide</Button>
          : <Button variant="secondary" size="sm" aria-expanded={false} icon={<Icon.Eye size={12}/>} loading={busy === "view"} disabled={busy !== null} onClick={() => run("view")}>View</Button>}
        <Button variant="secondary" size="sm" icon={<Icon.Download size={12}/>} loading={busy === "download"} disabled={busy !== null || loading} onClick={() => run("download")}>Download</Button>
      </div>
      {error && <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 10 }}>{error}</div>}
      {!open ? null : !url ? (
        <div className="small" style={{ color: "var(--muted)", marginTop: 14 }}>Loading the file…</div>
      ) : file.ext === "pdf" ? (
        <iframe src={pdfFrameUrl(url)} title={`Job description of ${job.title}`}
          style={{ width: "100%", height: 560, marginTop: 14, border: "1px solid var(--border)", borderRadius: 8, background: "#fff" }}/>
      ) : wordFailed ? (
        <div className="small" style={{ color: "var(--muted)", marginTop: 14 }}>{JD_WORD_NOTE}</div>
      ) : (
        <DocxPreview file={blob} title={`Job description of ${job.title}`} onFail={() => setWordFailed(true)}
          style={{ height: 560, marginTop: 14, border: "1px solid var(--border)", borderRadius: 8 }}/>
      )}
    </Card>
  );
}

function JobOverviewTab({ job }: { job: ApiJob }) {
  const details = [
    { label: "Department", value: job.department },
    { label: "Location", value: job.location },
    { label: "Type", value: employmentTypeLabel(job.employment_type) },
    { label: "Level", value: experienceLevelLabel(job.experience_level) },
    { label: "Salary", value: job.salary_range },
    { label: "Min. experience", value: job.min_years_experience ? plural(job.min_years_experience, "yr") : null },
    { label: "Education", value: educationLabel(job.education_requirement) },
    { label: "Created", value: formatDate(job.created_at) },
  ].filter(r => r.value);

  return (
    // Two columns when each has 420 px, else one: a column of "1fr" is never narrower than what is in it, and the
    // pages of a Word file have the width that their box had, so a narrower window could not make them smaller (SYN-160).
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(420px, 100%), 1fr))", gap: 20 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Card padded>
          <div className="h3" style={{ marginBottom: 14 }}>Job details</div>
          {details.map(row => (
            <div key={row.label} style={{ display: "grid", gridTemplateColumns: "130px 1fr", padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
              <span className="small" style={{ color: "var(--muted)" }}>{row.label}</span>
              <span style={{ fontSize: 13.5 }}>{row.value}</span>
            </div>
          ))}
        </Card>

        {/* Keyed on the file: a replaced file (same job, the job re-dated) starts with nothing loaded,
            so the old one is never shown or saved under the new one's name. */}
        <JobDescriptionFile key={`${job.jd_url}|${job.updated_at}`} job={job}/>

        {job.description && (
          <Card padded>
            <div className="h4" style={{ marginBottom: 10 }}>Description</div>
            <div className="small" style={{ color: "var(--text-2)", whiteSpace: "pre-wrap", lineHeight: 1.7 }}>{job.description}</div>
          </Card>
        )}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {(job.required_skills?.length > 0) && (
          <Card padded>
            <div className="h4" style={{ marginBottom: 10 }}>Required skills</div>
            <div className="tsChips">
              {uniqueTexts(job.required_skills).map(s => (
                <span key={s} className="tsChip tsChip-required" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <Icon.Check size={10} stroke={3}/>{s}
                </span>
              ))}
            </div>
          </Card>
        )}
        {(job.nice_to_have_skills?.length > 0) && (
          <Card padded>
            <div className="h4" style={{ marginBottom: 10 }}>Nice-to-have skills</div>
            <div className="tsChips">
              {uniqueTexts(job.nice_to_have_skills).map(s => <span key={s} className="tsChip">{s}</span>)}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

// ── Settings tab ──────────────────────────────────────────────────────────────

function JobSettingsTab({ job, onSave }: { job: ApiJob; onSave: (data: any) => void }) {
  const [status, setStatus] = useS_jobs(job.status);

  const handleStatus = (s: string) => {
    setStatus(s);
    onSave({ status: s });
  };

  return (
    <div style={{ maxWidth: 560, display: "flex", flexDirection: "column", gap: 20 }}>
      <Card padded>
        <div className="h3" style={{ marginBottom: 4 }}>Job status</div>
        <div className="small" style={{ color: "var(--muted)", marginBottom: 16 }}>Only an active job counts as an open position. Resumes can still be uploaded to a paused or closed job.</div>
        <div style={{ display: "flex", gap: 8 }}>
          {JOB_STATUSES.map(({ value: s }) => (
            <Button key={s} variant={status === s ? "primary" : "secondary"} size="sm"
              onClick={() => handleStatus(s)}>{jobStatusLabel(s)}</Button>
          ))}
        </div>
      </Card>

      {job.scoring_dimensions && (
        <Card padded>
          <div className="h3" style={{ marginBottom: 4 }}>Scoring priorities</div>
          <div className="small" style={{ color: "var(--muted)", marginBottom: 16 }}>How much each dimension counts in a candidate’s score for this job, each from 0 to 100.</div>
          {Object.entries(job.scoring_dimensions).map(([key, dim]: [string, any]) => (
            <div key={key} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
              <span style={{ fontSize: 13.5, textTransform: "capitalize", width: 110 }}>{key}</span>
              <div style={{ flex: 1, height: 6, background: "var(--border)", borderRadius: 3 }}>
                <div style={{ width: `${dim.importance}%`, height: "100%", background: "var(--primary)", borderRadius: 3 }}/>
              </div>
              <span className="mono small" style={{ width: 36, textAlign: "right" }}>{dim.importance}</span>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}

// ── Job card (grid view) ──────────────────────────────────────────────────────

const JobCard = ({ job, onClick, onEdit, onStatusChange }: { job: ApiJob; onClick: () => void; onEdit: () => void; onStatusChange: (s: string) => void }) => (
  <Card hoverable onClick={onClick}>
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
      <Badge variant={job.status === "active" ? "success" : job.status === "closed" ? "danger" : "warning"} dot>
        {jobStatusLabel(job.status)}
      </Badge>
      <JobContextMenu job={job} onEdit={onEdit} onStatusChange={onStatusChange} />
    </div>
    <div className="h3" style={{ marginBottom: 4 }}>{job.title}</div>
    <div className="small" style={{ color: "var(--muted)", marginBottom: 14 }}>
      {joinPresent([job.department, job.location, job.salary_range])}
    </div>
    <div style={{ display: "flex", gap: 18, marginBottom: 14 }}>
      <div>
        <div className="mono" style={{ fontSize: 18, fontWeight: 600 }}>{job.candidate_count ?? 0}</div>
        <div className="tiny">{job.candidate_count === 1 ? "Candidate" : "Candidates"}</div>
      </div>
    </div>
    <div className="small" style={{ marginTop: 12, color: "var(--muted)" }}>
      Created {formatDate(job.created_at)}
    </div>
  </Card>
);

const JobPipelineBar = ({ job }: any) => <div className="tsPipeBar"/>;

export { Jobs, JobDetail, JobCard, JobPipelineBar };
export default Jobs;
