"use client";
import { jobTabHref } from "@/lib/job-tab";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Modal, Button, Card, Badge, Avatar, ScoreRing, ScoreBar, ScorePill, StagePill, Slider, Toggle, Checkbox, SearchInput, AIPill, Select, useToast } from "@/components/ui";
import { useAllCandidates, useCandidate, useUpdateCandidateStage } from "@/hooks/queries/useCandidates";
import { useJob, useJobs } from "@/hooks/queries/useJobs";
import { useParams } from "next/navigation";
import { ResumeBatchModal } from "./ResumeBatchModal";
import type { ApiJob, ApiCandidateSummary } from "@/lib/api";
import { candidateDisplay } from "@/lib/candidate-display";
import { FailedUploads } from "./FailedUploads";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { formatDate, plural, uniqueTexts } from "@/lib/utils";
import { STAGE_FILTER_OPTIONS, stageLabel, stageTone } from "@/lib/stages";
import { parseAiAnalysis } from "@/lib/scoring";
import { employmentTypeLabel, experienceLevelLabel, jobStatusLabel } from "@/lib/job-labels";

const { useState: useS_c } = React;

/** API candidate → what the card, the list row and the quick view render. */
function toCard(c: ApiCandidateSummary) {
  return {
    ...c,
    ...candidateDisplay(c), // state, name, score (null until scored)
    skillsScore: c.skills_score ?? 0,
    expScore: c.experience_score ?? 0,
    eduScore: c.education_score ?? 0,
    achScore: c.achievements_score ?? 0,
    skills: c.technical_skills ?? [],
    stage: c.status,
  };
}

// ── Entry point ───────────────────────────────────────────────────────────────

function Candidates({ jobId, hideUpload }: { jobId?: string; hideUpload?: boolean }) {
  const { jobId: paramId } = useParams() as { jobId?: string };
  const actualJobId = jobId ?? paramId;

  if (!actualJobId) return <CandidatesGlobal />;
  return <CandidatesScoped jobId={actualJobId} hideUpload={hideUpload} />;
}

// ── Global /candidates — job-grouped layout ───────────────────────────────────

function CandidatesGlobal() {
  const router = useRouter();
  const [search, setSearch] = useS_c("");
  const [stageFilter, setStageFilter] = useS_c("");
  const [jobFilter, setJobFilter] = useS_c("");
  const [showUpload, setShowUpload] = useS_c(false);
  const [uploadJobId, setUploadJobId] = useS_c("");
  // isPending, not isLoading: a paused (offline) first load has no data either.
  const { data: jobsData, isPending: isLoading, isError: jobsError, refetch: reloadJobs } = useJobs();
  const jobs = jobsData?.items ?? [];

  const jobOptions = [
    { value: "", label: "All Jobs" },
    ...jobs.map(j => ({ value: j.id, label: j.title })),
  ];

  if (isLoading) return <div className="tsPage"><div style={{ padding: 32, color: "var(--muted)" }}>Loading...</div></div>;
  // Nothing to show at all: "No jobs yet" would be false.
  if (jobsError && !jobsData) return <div className="tsPage"><div style={{ padding: 32 }}><ListLoadError what="the jobs" onRetry={() => reloadJobs()}/></div></div>;

  return (
    <div className="tsPage">
      <div className="tsPage-head">
        <div className="tsPage-headMain">
          <div className="h1">Candidates</div>
          <div className="small" style={{ color: "var(--muted)" }}>
            {plural(jobs.reduce((sum, j) => sum + (j.candidate_count ?? 0), 0), "candidate")} across {plural(jobs.length, "job")}
          </div>
        </div>
        <div className="tsPage-actions">
          <SearchInput value={search} onChange={setSearch} placeholder="Search candidates…" kbd=""/>
        </div>
      </div>

      {/* A failed refresh keeps the last list on screen, under the error. */}
      {jobsError && <ListLoadError what="the jobs" onRetry={() => reloadJobs()}/>}

      {/* Filter bar */}
      <div style={{ display: "flex", gap: 10, marginBottom: 20, flexWrap: "wrap" }}>
        <Select
          value={stageFilter}
          onChange={e => setStageFilter(e.target.value)}
          options={STAGE_FILTER_OPTIONS}
        />
        <Select
          value={jobFilter}
          onChange={e => setJobFilter(e.target.value)}
          options={jobOptions}
        />
      </div>

      {jobs.length === 0 ? (
        <Card padded>
          <div style={{ padding: "60px 0", textAlign: "center" }}>
            <Icon.Users size={40} style={{ color: "var(--muted)", marginBottom: 16 }}/>
            <div className="h3" style={{ marginBottom: 8 }}>No jobs yet</div>
            <div className="small" style={{ color: "var(--muted)", marginBottom: 20 }}>
              Create a job first, then upload resumes to start reviewing candidates.
            </div>
            <Button variant="primary" onClick={() => router.push("/jobs/new")}>Create your first job</Button>
          </div>
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
          {jobs.filter(job => !jobFilter || job.id === jobFilter).map(job => (
            <JobCandidateSection
              key={job.id}
              job={job}
              search={search}
              stageFilter={stageFilter}
              onUpload={() => { setUploadJobId(job.id); setShowUpload(true); }}
              onViewJob={() => router.push(jobTabHref(job.id, 'candidates'))}
            />
          ))}
        </div>
      )}

      {showUpload && (
        <ResumeBatchModal
          jobId={uploadJobId}
          onClose={() => setShowUpload(false)}
        />
      )}
    </div>
  );
}

function JobCandidateSection({ job, search, stageFilter, onUpload, onViewJob }: {
  job: ApiJob; search: string; stageFilter?: string; onUpload: () => void; onViewJob: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [detailCand, setDetailCand] = useS_c<any>(null);
  const queryParams: Record<string, string> = { job_id: job.id };
  if (stageFilter) queryParams.status = stageFilter;
  const { data, isPending: isLoading, isError, refetch } = useAllCandidates(queryParams);
  const updateStage = useUpdateCandidateStage();
  const candidates = data?.items ?? [];
  const filtered = search
    ? candidates.filter(c => candidateDisplay(c).name.toLowerCase().includes(search.toLowerCase()))
    : candidates;

  return (
    <div>
      {/* Section header */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 14 }}>
        <Badge variant={job.status === "active" ? "success" : "warning"} dot>
          {jobStatusLabel(job.status)}
        </Badge>
        <button
          onClick={onViewJob}
          className="h3"
          style={{ fontWeight: 600, fontSize: 16, cursor: "pointer", background: "none", border: "none", color: "var(--text)", padding: 0 }}
        >
          {job.title}
        </button>
        {job.department && <span className="small" style={{ color: "var(--muted)" }}>{job.department}</span>}
        <span className="small" style={{ color: "var(--muted)" }}>·</span>
        {/* No count until the list is in: "0 candidates" beside a list that failed to load would be false. */}
        <span className="small" style={{ color: "var(--muted)" }}>{data ? plural(candidates.length, "candidate") : isError ? "Not loaded" : "…"}</span>
        <div style={{ flex: 1 }}/>
        <button className="tsLink small" onClick={onViewJob}>View all →</button>
        <Button variant="secondary" icon={<Icon.Upload size={13}/>} size="sm" onClick={onUpload}>
          Upload resumes
        </Button>
      </div>

      {/* A failed refresh keeps the last complete list on screen, under the error. */}
      {isError && <ListLoadError what="these candidates" onRetry={() => refetch()}/>}

      {!search && <FailedUploads uploads={data?.failed_uploads}/>}

      {/* Cards or empty state */}
      {isLoading ? (
        <div style={{ padding: "20px 0", color: "var(--muted)", fontSize: 13 }}>Loading...</div>
      ) : isError && candidates.length === 0 ? (
        null
      ) : filtered.length === 0 ? (
        <div style={{
          border: "1px dashed var(--border)",
          borderRadius: 12,
          padding: "28px 24px",
          display: "flex",
          alignItems: "center",
          gap: 16,
          color: "var(--muted)",
        }}>
          <Icon.Upload size={20} style={{ flexShrink: 0 }}/>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 500, color: "var(--text-2)", marginBottom: 2 }}>
              {search ? "No candidates match your search" : "No candidates yet"}
            </div>
            <div className="small">
              {search ? "Try a different name." : (
                <span>Upload resumes to start reviewing candidates for <strong>{job.title}</strong>.</span>
              )}
            </div>
          </div>
          {!search && (
            <Button variant="ghost" size="sm" icon={<Icon.Upload size={12}/>} onClick={onUpload} style={{ marginLeft: "auto" }}>
              Upload
            </Button>
          )}
        </div>
      ) : (
        <div className="tsCands-grid">
          {filtered.slice(0, 6).map((c, i) => {
            const mapped = toCard(c);
            return (
              <CandidateCard
                key={c.id}
                c={mapped}
                idx={i}
                onView={() => setDetailCand(mapped)}
                onProfile={() => router.push(`/candidates/${c.id}`)}
                onShortlist={() => updateStage.mutate({ id: c.id, status: "shortlisted" }, {
                  onSuccess: () => toast({ message: "Candidate moved to Shortlisted." }),
                  onError: () => toast({ message: "Failed to update.", variant: "error" }),
                })}
                onReject={() => updateStage.mutate({ id: c.id, status: "rejected" }, {
                  onSuccess: () => toast({ message: "Candidate marked as Rejected." }),
                  onError: () => toast({ message: "Failed to update.", variant: "error" }),
                })}
              />
            );
          })}
          {filtered.length > 6 && (
            <div
              onClick={onViewJob}
              style={{
                border: "1px dashed var(--border)",
                borderRadius: 12,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexDirection: "column",
                gap: 6,
                cursor: "pointer",
                minHeight: 120,
                color: "var(--muted)",
                fontSize: 13,
                transition: "background 0.15s",
              }}
              onMouseEnter={e => (e.currentTarget.style.background = "var(--surface-2)")}
              onMouseLeave={e => (e.currentTarget.style.background = "")}
            >
              <Icon.ArrowRight size={18}/>
              <span>+{filtered.length - 6} more</span>
              <span className="small">View all →</span>
            </div>
          )}
        </div>
      )}

      {detailCand && (
        <CandidateQuickModal
          c={detailCand}
          onClose={() => setDetailCand(null)}
          onProfile={() => { setDetailCand(null); router.push(`/candidates/${detailCand.id}`); }}
        />
      )}
    </div>
  );
}

// ── Job-scoped layout (inside Job detail → Candidates tab) ────────────────────

function CandidatesScoped({ jobId, hideUpload }: { jobId: string; hideUpload?: boolean }) {
  const router = useRouter();
  const { data: job } = useJob(jobId);
  const [view, setView] = useS_c("grid");
  const [filters, setFilters] = useS_c({
    minOverall: 0, minSkills: 0, minExp: 0, minEdu: 0, minAch: 0,
    required: [] as string[], nice: [] as string[],
    minYears: 0,
    industries: { Tech: false, Finance: false, Healthcare: false, Consumer: false },
    leadership: false,
    degrees: { hs: false, bachelor: false, master: false, phd: false },
  });
  const [detailCand, setDetailCand] = useS_c<any>(null);
  const [showUpload, setShowUpload] = useS_c(false);
  const [sortBy, setSortBy] = useS_c("overall");
  const toast = useToast();
  const updateStage = useUpdateCandidateStage();

  const candidateParams = Object.fromEntries(
    Object.entries({
      job_id: jobId,
      min_score: filters.minOverall > 0 ? String(filters.minOverall) : undefined,
    }).filter(([, v]) => v !== undefined) as [string, string][]
  );
  const { data: candidateData, isPending: candidatesLoading, isError: candidatesError, refetch: reloadCandidates } = useAllCandidates(candidateParams);
  const rawCandidates = candidateData?.items ?? [];

  // Client-side filter by individual dimension scores
  const filtered = rawCandidates.filter(c => {
    if (filters.minSkills > 0 && (c.skills_score ?? 0) < filters.minSkills) return false;
    if (filters.minExp > 0 && (c.experience_score ?? 0) < filters.minExp) return false;
    if (filters.minEdu > 0 && (c.education_score ?? 0) < filters.minEdu) return false;
    if (filters.minAch > 0 && (c.achievements_score ?? 0) < filters.minAch) return false;
    return true;
  });

  // Client-side sort
  const candidates = [...filtered].sort((a, b) => {
    switch (sortBy) {
      case "skills":     return (b.skills_score ?? 0) - (a.skills_score ?? 0);
      case "experience": return (b.experience_score ?? 0) - (a.experience_score ?? 0);
      case "education":  return (b.education_score ?? 0) - (a.education_score ?? 0);
      case "achievements": return (b.achievements_score ?? 0) - (a.achievements_score ?? 0);
      case "recent":     return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      default:           return (b.overall_score ?? 0) - (a.overall_score ?? 0);
    }
  });

  const totalCands = candidates.length;

  if (view === "pipeline") { router.push("/pipeline"); return null; }

  return (
    <div className="tsCands-page">
      <div className="tsCands-layout">
        {/* Left: Job summary */}
        <aside className="tsJobDetail">
          {job ? (
            <>
              <div style={{ marginBottom: 8 }}>
                <Badge variant={job.status === "active" ? "success" : "warning"} dot>
                  {jobStatusLabel(job.status)}
                </Badge>
              </div>
              <div className="h2" style={{ marginBottom: 6 }}>{job.title}</div>
              <div className="small" style={{ color: "var(--muted)", marginBottom: 18 }}>
                {[job.department, job.location].filter(Boolean).join(" · ")}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {job.salary_range && <MetaRow label="Compensation" val={job.salary_range}/>}
                <MetaRow label="Type" val={[employmentTypeLabel(job.employment_type), experienceLevelLabel(job.experience_level)].filter(Boolean).join(" · ")}/>
                <MetaRow label="Created" val={formatDate(job.created_at)}/>
                <div style={{ borderTop: "1px solid var(--border)", margin: "4px 0" }}/>
                <div>
                  <div className="tiny" style={{ marginBottom: 8 }}>Candidates</div>
                  {/* No count until the list is in: "0" beside a failed load would be false. */}
                  {candidateData
                    ? <PipeMini label="Total" count={totalCands} max={Math.max(totalCands, 1)} color="var(--stage-new)"/>
                    : <span className="small" style={{ color: "var(--muted)" }}>{candidatesError ? "Not loaded" : "…"}</span>}
                </div>
                {job.required_skills?.length > 0 && (
                  <div>
                    <div className="tiny" style={{ marginBottom: 8 }}>Required skills</div>
                    <div className="tsChips" style={{ gap: 4 }}>
                      {uniqueTexts(job.required_skills).slice(0, 6).map(s => (
                        <span key={s} className="tsChip" style={{ fontSize: 11 }}>{s}</span>
                      ))}
                      {/* "+N" counts what is not shown — of the list without repeats. */}
                      {uniqueTexts(job.required_skills).length > 6 && (
                        <span className="tsChip" style={{ fontSize: 11 }}>+{uniqueTexts(job.required_skills).length - 6}</span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div style={{ color: "var(--muted)", fontSize: 13 }}>Loading...</div>
          )}
        </aside>

        {/* Right: Filters + Candidates */}
        <main className="tsCands-main">
          <CandidateFilters filters={filters} setFilters={setFilters}/>

          <div className="tsCands-list">
            <div className="tsCands-toolbar">
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 500 }}>
                  {candidateData ? plural(totalCands, "candidate") : candidatesError ? "Not loaded" : "…"}
                </div>
                <div className="small" style={{ color: "var(--muted)" }}>
                  {sortBy === "overall" ? "Sorted by overall score" : sortBy === "skills" ? "Sorted by skills match" : sortBy === "experience" ? "Sorted by experience" : sortBy === "education" ? "Sorted by education" : sortBy === "achievements" ? "Sorted by achievements" : sortBy === "recent" ? "Most recently added" : "Sorted by overall score"}
                </div>
              </div>
              <div style={{ flex: 1 }}/>
              {!hideUpload && (
                <Button variant="secondary" icon={<Icon.Upload size={13}/>} size="sm" onClick={() => setShowUpload(true)}>
                  Upload resumes
                </Button>
              )}
              <Select
                value={sortBy}
                onChange={e => setSortBy(e.target.value)}
                options={[
                  { value: "overall", label: "Sort: Overall score" },
                  { value: "skills", label: "Sort: Skills match" },
                  { value: "experience", label: "Sort: Experience" },
                  { value: "education", label: "Sort: Education" },
                  { value: "achievements", label: "Sort: Achievements" },
                  { value: "recent", label: "Sort: Recently added" },
                ]}
              />
              <div className="tsViewToggle">
                <button className={view === "grid" ? "active" : ""} onClick={() => setView("grid")}><Icon.Grid size={14}/></button>
                <button className={view === "list" ? "active" : ""} onClick={() => setView("list")}><Icon.List size={14}/></button>
                <button onClick={() => router.push("/pipeline")}><Icon.Kanban size={14}/></button>
              </div>
            </div>

            {candidatesLoading && <div style={{ padding: 32, color: "var(--muted)" }}>Loading candidates...</div>}

            {candidatesError && <ListLoadError what="the candidates" onRetry={() => reloadCandidates()}/>}

            <FailedUploads uploads={candidateData?.failed_uploads}/>

            {!candidatesLoading && !candidatesError && candidates.length === 0 && (
              <div style={{ padding: "48px 0", textAlign: "center", color: "var(--muted)" }}>
                <Icon.Users size={32} style={{ marginBottom: 12 }}/>
                <div style={{ fontSize: 14, fontWeight: 500, marginBottom: 6 }}>No candidates yet</div>
                <div className="small" style={{ marginBottom: 16 }}>Upload resumes to start reviewing candidates for this job.</div>
                {!hideUpload && (
                  <Button variant="secondary" icon={<Icon.Upload size={13}/>} size="sm" onClick={() => setShowUpload(true)}>
                    Upload resumes
                  </Button>
                )}
              </div>
            )}

            <div className={view === "grid" ? "tsCands-grid" : "tsCands-listView"}>
              {candidates.map((c, i) => {
                const mapped = toCard(c);
                return view === "grid"
                  ? <CandidateCard key={c.id} c={mapped} idx={i} onView={() => setDetailCand(mapped)} onProfile={() => router.push(`/candidates/${c.id}`)}
                      onShortlist={() => updateStage.mutate({ id: c.id, status: "shortlisted" }, {
                        onSuccess: () => toast({ message: `${mapped.name} shortlisted.` }),
                        onError: () => toast({ message: "Failed to update.", variant: "error" }),
                      })}
                      onReject={() => updateStage.mutate({ id: c.id, status: "rejected" }, {
                        onSuccess: () => toast({ message: `${mapped.name} rejected.` }),
                        onError: () => toast({ message: "Failed to update.", variant: "error" }),
                      })}
                    />
                  : <CandidateListRow key={c.id} c={mapped} onClick={() => router.push(`/candidates/${c.id}`)}/>;
              })}
            </div>
          </div>
        </main>
      </div>

      {detailCand && (
        <CandidateQuickModal
          c={detailCand}
          onClose={() => setDetailCand(null)}
          onProfile={() => { setDetailCand(null); router.push(`/candidates/${detailCand.id}`); }}
        />
      )}
      {showUpload && <ResumeBatchModal jobId={jobId} onClose={() => setShowUpload(false)}/>}
    </div>
  );
}

// ===== Helpers =====
const MetaRow = ({ label, val }: any) => (
  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 12.5 }}>
    <span style={{ color: "var(--muted)" }}>{label}</span>
    <span style={{ color: "var(--text)", textAlign: "right" }}>{val}</span>
  </div>
);

const PipeMini = ({ label, count, max, color }: any) => (
  <div style={{ display: "grid", gridTemplateColumns: "90px 1fr 36px", gap: 10, alignItems: "center", fontSize: 12 }}>
    <span style={{ color: "var(--text-2)" }}>{label}</span>
    <div style={{ height: 4, background: "var(--surface-3)", borderRadius: 999 }}>
      <div style={{ height: "100%", borderRadius: 999, background: color, width: `${(count / max) * 100}%` }}/>
    </div>
    <span className="mono" style={{ textAlign: "right" }}>{count}</span>
  </div>
);

// ===== Filters =====
function CandidateFilters({ filters, setFilters }: any) {
  return (
    <aside className="tsFilters">
      <div className="tsFilters-head">
        <div className="h4" style={{ fontWeight: 500, fontSize: 13 }}>Filters</div>
        <button className="tsBtn tsBtn-ghost tsBtn-sm" onClick={() => setFilters({
          minOverall: 0, minSkills: 0, minExp: 0, minEdu: 0, minAch: 0,
          required: [], nice: [], minYears: 0,
          industries: { Tech: false, Finance: false, Healthcare: false, Consumer: false },
          leadership: false,
          degrees: { hs: false, bachelor: false, master: false, phd: false },
        })}>Clear</button>
      </div>

      <FilterGroup title="Scores">
        <FilterSlider label="Overall" value={filters.minOverall} onChange={v => setFilters((f: any) => ({ ...f, minOverall: v }))}/>
        <FilterSlider label="Skills match" value={filters.minSkills} onChange={v => setFilters((f: any) => ({ ...f, minSkills: v }))} color="var(--primary)"/>
        <FilterSlider label="Experience" value={filters.minExp} onChange={v => setFilters((f: any) => ({ ...f, minExp: v }))} color="var(--info)"/>
        <FilterSlider label="Education" value={filters.minEdu} onChange={v => setFilters((f: any) => ({ ...f, minEdu: v }))} color="var(--success)"/>
        <FilterSlider label="Achievements" value={filters.minAch} onChange={v => setFilters((f: any) => ({ ...f, minAch: v }))} color="var(--warning)"/>
      </FilterGroup>

      <FilterGroup title="Experience">
        <FilterSlider label="Min years" value={filters.minYears} onChange={v => setFilters((f: any) => ({ ...f, minYears: v }))} max={20} unit=" yr"/>
        <div className="tiny" style={{ marginTop: 10, marginBottom: 6 }}>Industry</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
          {Object.keys(filters.industries).map(k => (
            <Checkbox key={k} checked={filters.industries[k]} onChange={v => setFilters((f: any) => ({ ...f, industries: { ...f.industries, [k]: v } }))} label={k}/>
          ))}
        </div>
        <div style={{ marginTop: 12 }}>
          <Toggle checked={filters.leadership} onChange={v => setFilters((f: any) => ({ ...f, leadership: v }))} label="Must have led a team" size="sm"/>
        </div>
      </FilterGroup>

      <FilterGroup title="Education">
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
          {[{ id: "hs", l: "High school" }, { id: "bachelor", l: "Bachelor's" }, { id: "master", l: "Master's" }, { id: "phd", l: "PhD" }].map(d => (
            <Checkbox key={d.id} checked={filters.degrees[d.id]} onChange={v => setFilters((f: any) => ({ ...f, degrees: { ...f.degrees, [d.id]: v } }))} label={d.l}/>
          ))}
        </div>
      </FilterGroup>
    </aside>
  );
}

function FilterGroup({ title, children }: any) {
  const [open, setOpen] = useS_c(true);
  return (
    <div className="tsFilterGroup">
      <button className="tsFilterGroup-head" onClick={() => setOpen((o: boolean) => !o)}>
        <Icon.ChevronDown size={12} style={{ transform: open ? "" : "rotate(-90deg)", transition: "transform 0.18s" }}/>
        {title}
      </button>
      {open && <div className="tsFilterGroup-body">{children}</div>}
    </div>
  );
}

const FilterSlider = ({ label, value, onChange, color, max = 100, unit = "%" }: any) => (
  <div style={{ marginBottom: 8 }}>
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, marginBottom: 4 }}>
      <span style={{ color: "var(--text-2)" }}>{label}</span>
      <span className="mono" style={{ color: value > 0 ? "var(--text)" : "var(--muted)" }}>≥{value}{unit}</span>
    </div>
    <Slider value={value} max={max} onChange={onChange} color={color}/>
  </div>
);

// ===== Candidate Card =====
function CandidateCard({ c, idx, onView, onProfile, onShortlist, onReject }: any) {
  // Not scored yet: no score, no bars, and nothing to shortlist or reject (the API refuses it).
  const scored = c.score != null;
  const tone = !scored ? "pending" : c.score >= 80 ? "success" : c.score >= 60 ? "warning" : "danger";
  return (
    <div className="tsCandCard" style={{ animationDelay: `${idx * 30}ms` }}>
      <div className="tsCandCard-head">
        <Avatar name={c.name} size={40}/>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <div style={{ fontWeight: 500, fontSize: 14 }}>{c.name}</div>
            {c.stage && scored && (
              <Badge variant={stageTone(c.stage)} style={{ fontSize: 10, padding: "1px 6px" }}>
                {stageLabel(c.stage)}
              </Badge>
            )}
          </div>
          {/* A list row carries no years of experience, and the job is this page's own heading; the location is what is left to show. */}
          {c.location && <div className="small" style={{ color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.location}</div>}
        </div>
        {scored ? (
          <div className={`tsCandCard-score tsCandCard-score-${tone}`}>
            <span className="mono">{c.score}</span>
            <span style={{ fontSize: 10, opacity: 0.7 }}>%</span>
          </div>
        ) : (
          <div className="tsCandCard-score" style={{ color: "var(--muted)" }} title="Not scored yet">
            <span className="mono">—</span>
          </div>
        )}
      </div>

      {scored ? (
        <div className="tsCandCard-bars">
          <ScoreBar label="Skills" value={c.skillsScore}/>
          <ScoreBar label="Experience" value={c.expScore}/>
          <ScoreBar label="Education" value={c.eduScore}/>
          <ScoreBar label="Achievements" value={c.achScore}/>
        </div>
      ) : (
        <div className="small" style={{ color: "var(--muted)" }}>
          {c.state === "processing"
            ? "The resume is being read and scored. This card updates on its own."
            : "No score was recorded for this candidate."}
        </div>
      )}

      {c.skills.length > 0 && (
        <div className="tsCandCard-chips">
          {/* The resume's skills, as listed. Which ones the job asks for is on the candidate page (SYN-015). */}
          {uniqueTexts(c.skills).slice(0, 4).map((s: string) => (
            <span key={s} className="tsChip" style={{ fontSize: 10.5 }}>{s}</span>
          ))}
          {uniqueTexts(c.skills).length > 4 && <span className="tsChip" style={{ fontSize: 10.5, color: "var(--muted)" }}>+{uniqueTexts(c.skills).length - 4}</span>}
        </div>
      )}

      <div className="tsCandCard-foot">
        {c.state === "processing" ? <span/> : <button className="tsBtn tsBtn-ghost tsBtn-sm" onClick={onView}>View details</button>}
        <div style={{ display: "flex", gap: 6 }}>
          {c.state !== "processing" && (
            <>
              <button className="tsIconBtn" title="Shortlist" aria-label="Shortlist" style={{ color: "var(--success)" }} onClick={onShortlist}><Icon.Check size={15} stroke={2.5}/></button>
              <button className="tsIconBtn" title="Reject" aria-label="Reject" style={{ color: "var(--danger)" }} onClick={onReject}><Icon.X size={15} stroke={2.5}/></button>
            </>
          )}
          <button className="tsBtn tsBtn-primary tsBtn-sm" onClick={onProfile}>Open <Icon.ArrowRight size={11}/></button>
        </div>
      </div>
    </div>
  );
}

function CandidateListRow({ c, onClick }: any) {
  return (
    <div className="tsCandRowFull" onClick={onClick}>
      <Avatar name={c.name} size={36}/>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 500 }}>{c.name}</div>
        {c.location && <div className="small" style={{ color: "var(--muted)" }}>{c.location}</div>}
      </div>
      <div style={{ display: "flex", gap: 4 }}>
        {uniqueTexts(c.skills).slice(0, 3).map((s: string) => <span key={s} className="tsChip" style={{ fontSize: 10 }}>{s}</span>)}
      </div>
      <div style={{ width: 140 }}>
        {c.score != null && <ScoreBar label="" value={c.score}/>}
      </div>
      <ScorePill score={c.score}/>
      {c.state === "processing" ? <Badge variant="neutral">Processing</Badge> : <StagePill stage={c.stage}/>}
    </div>
  );
}

// ===== Quick view modal =====
// Scores come from the list row; strengths and concerns are part of the AI
// analysis, which only the candidate itself carries — so the dialog loads it.
function CandidateQuickModal({ c, onClose, onProfile }: any) {
  const toast = useToast();
  const { data: detail, isPending, isError, refetch } = useCandidate(c.id);
  const updateStage = useUpdateCandidateStage();
  const analysis = parseAiAnalysis(detail?.ai_analysis);
  // "None flagged." is only true of an analysis that could be read.
  const readable = !!(analysis.summary || analysis.strengths.length || analysis.concerns.length);
  // Once Shortlist has succeeded the stage is known, whatever a later refetch does.
  const stage = updateStage.isSuccess ? "shortlisted" : detail?.status ?? c.stage;
  const scored = c.score != null;

  const flags = (items: string[]) =>
    isPending ? <div className="small" style={{ color: "var(--muted)" }}>Loading…</div>
    : items.length ? items.map((s, i) => <div key={i} className="small" style={{ marginBottom: 4 }}>• {s}</div>)
    : <div className="small" style={{ color: "var(--muted)" }}>{isError || !scored ? "—" : readable ? "None flagged." : "Not available."}</div>;

  return (
    <Modal open={true} onClose={onClose} width={580}
      title={
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Avatar name={c.name} size={40}/>
          <div>
            <div>{c.name}</div>
            {c.location && <div className="small" style={{ color: "var(--muted)" }}>{c.location}</div>}
          </div>
        </div>
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button variant="secondary" icon={<Icon.Check size={13} stroke={3}/>}
            disabled={stage === "shortlisted" || updateStage.isPending}
            onClick={() => updateStage.mutate({ id: c.id, status: "shortlisted" }, {
              onSuccess: () => toast({ message: "Candidate moved to Shortlisted." }),
              onError: () => toast({ message: "Failed to update.", variant: "error" }),
            })}>
            {stage === "shortlisted" ? "Shortlisted" : "Shortlist"}
          </Button>
          <Button variant="primary" icon={<Icon.ArrowRight size={13}/>} onClick={() => { onClose(); onProfile(); }}>View full profile</Button>
        </>
      }
    >
      {scored ? (
        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 24, alignItems: "center" }}>
          <ScoreRing score={c.score} size={120} label="Overall"/>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <ScoreBar label="Technical skills" value={c.skillsScore}/>
            <ScoreBar label="Experience relevance" value={c.expScore}/>
            <ScoreBar label="Education fit" value={c.eduScore}/>
            <ScoreBar label="Achievements impact" value={c.achScore}/>
          </div>
        </div>
      ) : (
        <div className="small" style={{ color: "var(--muted)" }}>No score was recorded for this candidate.</div>
      )}
      {isError && <ListLoadError what="the strengths and concerns" onRetry={() => refetch()}/>}
      <div style={{ marginTop: isError ? 0 : 24, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div className="tsFlagBox tsFlagBox-warn">
          <div className="tiny" style={{ color: "var(--warning)", marginBottom: 8, display: "flex", alignItems: "center", gap: 4 }}>
            <Icon.AlertTriangle size={11}/> Concerns
          </div>
          {flags(analysis.concerns)}
        </div>
        <div className="tsFlagBox tsFlagBox-good">
          <div className="tiny" style={{ color: "var(--success)", marginBottom: 8, display: "flex", alignItems: "center", gap: 4 }}>
            <Icon.Check size={11} stroke={3}/> Strengths
          </div>
          {flags(analysis.strengths)}
        </div>
      </div>
    </Modal>
  );
}

export { Candidates, CandidateCard, CandidateListRow, CandidateFilters as FilterPanel };
export default Candidates;
