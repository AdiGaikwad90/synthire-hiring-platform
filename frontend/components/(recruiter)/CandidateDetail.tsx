"use client";
import { jobTabHref } from "@/lib/job-tab";
import { can } from "@/lib/permissions";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { AIPill, Avatar, Badge, Button, Card, IconButton, Modal, ScoreBar, ScorePill, ScoreRing, StagePill } from "@/components/ui";
import { useCandidate, useUpdateCandidateStage, useGenerateQuestions, useDeleteCandidate } from "@/hooks/queries/useCandidates";
import { useJob } from "@/hooks/queries/useJobs";
import { useParams } from "next/navigation";
import { ScheduleModal } from "./ScheduleModal";
import { FailedUploadView } from "./FailedUploadView";
import { ActivityRow } from "./Dashboard";
import { useAuth } from "@/context/AuthContext";
import { useToast } from "@/components/ui";
import { formatDate, joinPresent, guardedBy, plural, uniqueTexts } from "@/lib/utils";
import { apiErrorMessage, apiFetchBlob, aiFailure } from "@/lib/api";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { candidateDisplay } from "@/lib/candidate-display";
import { educationDisplay } from "@/lib/education";
import { WORD_PREVIEW_NOTE, downloadResume, pdfFrameUrl, resumeFile } from "@/lib/resume-file";
import { DocxPreview } from "@/components/shared/DocxPreview";
import type { ApiJob } from "@/lib/api";
import { VERDICT_META, VERDICT_ORDER, attributionRows, evaluationCoverage, parseAiAnalysis, parseAttribution, questionFocusLabel, skillsUnavailableReason, sortSkillMatches, verdictCounts } from "@/lib/scoring";

// Candidate Detail — Resume + AI Analysis
const { useState: useS_cd, useEffect: useE_cd } = React;


function CandidateDetail({ candidateId }: { candidateId?: string }) {
  const router = useRouter();
  const { candidateId: paramId } = useParams() as { candidateId?: string };
  const actualId = candidateId ?? paramId ?? '';

  const { data: apiCandidate, isLoading } = useCandidate(actualId);
  const { mutate: updateStage } = useUpdateCandidateStage();
  const { user } = useAuth();
  const { data: appliedJob } = useJob(apiCandidate?.job_id ?? '');
  const toast = useToast();
  // Set in the click itself: isPending arrives a render later, after a second click (SYN-111).
  // These buttons stay on the page, so after a success the ref is released a moment later:
  // the second click of a double click can come after a fast answer.
  const moving = React.useRef(false);
  const moveTo = (status: 'rejected' | 'shortlisted', done: string) => {
    if (moving.current) return;
    moving.current = true;
    updateStage({ id: actualId, status }, guardedBy(moving, {
      onSuccess: () => toast({ message: done, variant: status === 'rejected' ? 'info' : undefined }),
      onError: () => toast({ message: 'Failed to update status', variant: 'error' }),
    }));
  };

  const [tab, setTab] = useS_cd("overview");
  const [zoom, setZoom] = useS_cd(100);
  const [showSchedule, setShowSchedule] = useS_cd(false);
  const deleteCandidate = useDeleteCandidate();
  const [confirmDelete, setConfirmDelete] = useS_cd(false);
  const [deleteError, setDeleteError] = useS_cd<string | null>(null);
  const [resumeBlobUrl, setResumeBlobUrl] = useS_cd<string | null>(null);
  const [resumeError, setResumeError] = useS_cd<string | null>(null);
  // A PDF goes into a frame by its address. A browser cannot show a Word file in a
  // frame (it may start a download), so DocxPreview draws that one as pages (SYN-159).
  const [resumeDocx, setResumeDocx] = useS_cd<Blob | null>(null);
  const [wordFailed, setWordFailed] = useS_cd(false);
  const fileExt = resumeFile(apiCandidate, '')?.ext;

  useE_cd(() => {
    if (!actualId || !fileExt) return;
    let revoked = false;
    apiFetchBlob(`/api/candidates/${actualId}/resume`).then(
      (blob) => {
        if (revoked) return;
        if (fileExt === 'docx') setResumeDocx(blob);
        else setResumeBlobUrl(URL.createObjectURL(blob));
      },
      (e) => {
        if (!revoked) setResumeError(e instanceof Error ? `Could not load the resume file: ${e.message}` : 'Could not load the resume file.');
      },
    );
    return () => {
      revoked = true;
      setResumeDocx(null);
      setWordFailed(false);
      setResumeBlobUrl(prev => { if (prev) URL.revokeObjectURL(prev); return null; });
    };
  }, [actualId, fileExt]);

  if (isLoading) return <div style={{padding:32,color:'var(--muted)'}}>Loading candidate...</div>;
  if (!apiCandidate) return <div style={{padding:32,color:'var(--danger)'}}>Candidate not found</div>;

  // 'processing' and 'failed' rows have no real name, score or stage to act on (SYN-008).
  const shown = candidateDisplay(apiCandidate);
  // A failed upload is not a candidate: it has a short page of its own (SYN-128).
  if (shown.state === "failed") return <FailedUploadView upload={apiCandidate} jobTitle={appliedJob?.title} fileUrl={resumeBlobUrl} fileBlob={resumeDocx} fileError={resumeError}/>;
  const analysis = parseAiAnalysis(apiCandidate.ai_analysis);

  // Map API fields to the shape the UI expects
  const c = {
    ...apiCandidate,
    name: shown.name,
    score: apiCandidate.overall_score ?? 0,
    skillsScore: apiCandidate.skills_score ?? 0,
    expScore: apiCandidate.experience_score ?? 0,
    eduScore: apiCandidate.education_score ?? 0,
    achScore: apiCandidate.achievements_score ?? 0,
    stage: apiCandidate.status as any,
    skills: apiCandidate.technical_skills ?? [],
    experience: (apiCandidate.professional_experience as any[]) ?? [],
    education: (apiCandidate.education_details as any[]) ?? [],
    ai_analysis: analysis.summary,
    strengths: analysis.strengths,
    concerns: analysis.concerns,
    avatar: '',
    title: '',
    years: 0,
  };

  const file = resumeFile(apiCandidate, c.name);
  const resumeFilename = file?.filename ?? `${c.name.replace(/\s+/g, '_')}_Resume.pdf`;
  // A failure said nothing, and the button looked dead (SYN-148).
  const download = () => {
    downloadResume(actualId, resumeFilename)
      .catch(() => toast({ message: "Could not download the resume file. Try again.", variant: "error" }));
  };

  return (
    <div className="tsCD">
      {/* Header */}
      <div className="tsCD-header">
        <div className="tsCD-who">
          <IconButton icon={<Icon.ArrowLeft size={16}/>} label="Back to candidates" onClick={() => router.push("/candidates")} />
          <Avatar name={c.name} color={c.avatar} size={42}/>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "4px 10px", flexWrap: "wrap" }}>
              <div className="h2" style={{ fontSize: 20 }}>{c.name}</div>
              {shown.state === "ready" && <><StagePill stage={c.stage}/><Badge variant="ai"><Icon.Sparkles size={10}/>AI-screened</Badge></>}
              {shown.state === "processing" && <Badge variant="neutral">Processing</Badge>}
            </div>
            <div className="small" style={{ color: "var(--muted)", overflowWrap: "anywhere" }}>
              {joinPresent([c.title, c.location])}{c.email && <>{joinPresent([c.title, c.location]) && " · "}<span className="mono">{c.email}</span></>}
            </div>
            {appliedJob && (
              <div className="small" style={{ color: "var(--muted)", marginTop: 2 }}>
                {/* The job a recruiter uploaded this resume to. The candidate applied for nothing here (SYN-085). */}
                Job: <span style={{ color: "var(--text-2)", fontWeight: 500 }}>{appliedJob.title}</span>
              </div>
            )}
          </div>
        </div>
        <div className="tsCD-actions">
          <div className="tsCD-overall">
            {/* null until scoring completes — "0" in green would read as a real score */}
            <div className="mono" style={{ fontSize: 22, fontWeight: 600, color: apiCandidate.overall_score == null ? "var(--muted)" : "var(--success)" }}>{apiCandidate.overall_score ?? "—"}</div>
            <div className="tiny">Overall</div>
          </div>
          <div className="tsCD-divider"/>
          {can(user, 'candidates.move') && shown.state === 'ready' && (
            <>
              <Button variant="ghost" icon={<Icon.X size={14}/>} onClick={() => moveTo('rejected', 'Candidate rejected')}>Reject</Button>
              <Button variant="secondary" icon={<Icon.Check size={14} stroke={3}/>} onClick={() => moveTo('shortlisted', 'Candidate shortlisted')}>Shortlist</Button>
            </>
          )}
          {can(user, 'interviews.schedule') && shown.state === 'ready' && (
            <Button variant="primary" icon={<Icon.Calendar size={14}/>} onClick={() => setShowSchedule(true)}>Schedule interview</Button>
          )}
          {/* Also while processing: a stuck upload is exactly what needs removing. */}
          {can(user, 'candidates.write') && (
            <IconButton icon={<Icon.Trash size={15}/>} label="Delete candidate" onClick={() => { setDeleteError(null); setConfirmDelete(true); }} />
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title={`Delete ${c.name}?`}
        confirmLabel="Delete candidate"
        cancelLabel="Keep"
        pending={deleteCandidate.isPending}
        error={deleteError}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => deleteCandidate.mutate(actualId, {
          onSuccess: () => {
            toast({ message: `${c.name} was deleted.` });
            router.push(apiCandidate.job_id ? jobTabHref(apiCandidate.job_id, 'candidates') : "/candidates");
          },
          onError: (err) => setDeleteError(apiErrorMessage(err, "The candidate could not be deleted.")),
        })}
      >
        The candidate, the resume file, the scores and the AI analysis are deleted, with every interview and its feedback.
        Interview emails that have not been sent yet are cancelled. This cannot be undone.
      </ConfirmDialog>

      {/* Body */}
      <div className="tsCD-body">
        {/* Left: Resume */}
        <div className="tsCD-resume">
          <div className="tsCD-resumeBar">
            <div className="small" style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 0 }}>
              <Icon.FileText size={14} style={{ flexShrink: 0 }}/>
              <span className="tsCD-fileName" title={resumeFilename}>{resumeFilename}</span>
            </div>
            <div className="tsZoom">
              <IconButton icon={<Icon.ChevronDown size={14}/>} label="Zoom out" title="Zoom out" onClick={() => setZoom(z => Math.max(50, z - 10))}/>
              <span className="mono small" style={{ width: 40, textAlign: "center" }}>{zoom}%</span>
              <IconButton icon={<Icon.ChevronUp size={14}/>} label="Zoom in" title="Zoom in" onClick={() => setZoom(z => Math.min(200, z + 10))}/>
              <IconButton icon={<Icon.Download size={14}/>} label="Download resume" title="Download resume" onClick={download}/>
            </div>
          </div>
          <div className="tsCD-resumeView">
            {resumeBlobUrl ? (
              <iframe
                src={pdfFrameUrl(resumeBlobUrl)}
                style={{ width: `${zoom}%`, height: '100%', border: 'none', display: 'block', margin: '0 auto' }}
                title="Resume"
              />
            ) : fileExt === 'docx' && !wordFailed && !resumeError ? (
              <DocxPreview file={resumeDocx} zoom={zoom} title="Resume" onFail={() => setWordFailed(true)}/>
            ) : (
              <div className="tsResume" style={{ transform: `scale(${zoom/100})`, transformOrigin: "top center" }}>
                {wordFailed && (
                  <div className="small" style={{ color: "var(--muted)", padding: "8px 12px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <span>{WORD_PREVIEW_NOTE}</span>
                    <Button variant="secondary" size="sm" icon={<Icon.Download size={12}/>} onClick={download}>Download .docx</Button>
                  </div>
                )}
                {resumeError && (
                  <div className="small" style={{ color: "var(--danger)", padding: "8px 12px" }}>
                    {resumeError} Showing the parsed preview instead.
                  </div>
                )}
                <ResumePreview c={c}/>
              </div>
            )}
          </div>
        </div>

        {/* Right: Analysis */}
        <div className="tsCD-analysis">
          <div className="tsCD-tabs">
            <button className={`tsTab ${tab === "overview" ? "tsTab-active" : ""}`} onClick={() => setTab("overview")}>Overview</button>
            <button className={`tsTab ${tab === "breakdown" ? "tsTab-active" : ""}`} onClick={() => setTab("breakdown")}>Resume breakdown</button>
            <button className={`tsTab ${tab === "ai" ? "tsTab-active" : ""}`} onClick={() => setTab("ai")}>AI analysis</button>
            <button className={`tsTab ${tab === "activity" ? "tsTab-active" : ""}`} onClick={() => setTab("activity")}>Activity</button>
          </div>

          <div className="tsCD-tabBody">
            {tab === "overview" && <OverviewTab c={c} job={appliedJob}/>}
            {tab === "breakdown" && <BreakdownTab c={c}/>}
            {tab === "ai" && <AITab c={c}/>}
            {tab === "activity" && <ActivityTab c={c}/>}
          </div>
        </div>
      </div>

      {showSchedule && <ScheduleModal c={c} onClose={() => setShowSchedule(false)}/>}
    </div>
  );
};

// ===== Resume preview (faux PDF) =====
const ResumePreview = ({ c }: any) => (
  <div className="tsResume-doc">
    <div className="tsResume-name">{c.name}</div>
    <div className="tsResume-contact">
      <span>{joinPresent([c.email, c.location])}</span>
    </div>
    {c.experience.length > 0 && (
      <div className="tsResume-section">
        <div className="tsResume-h">Experience</div>
        {c.experience.map((e: any, i: number) => (
          <div key={i} className="tsResume-exp">
            <div className="tsResume-expHead">
              <span className="tsResume-expRole">{e.role}</span>
              <span className="tsResume-expDates">{e.from}{e.to ? ` – ${e.to}` : ''}</span>
            </div>
            <div className="tsResume-expCo">{e.company}</div>
            {e.description && <div className="tsResume-p">{e.description}</div>}
          </div>
        ))}
      </div>
    )}
    {c.education.length > 0 && (
      <div className="tsResume-section">
        <div className="tsResume-h">Education</div>
        {c.education.map((entry: unknown, i: number) => {
          const ed = educationDisplay(entry);
          return (
            <div key={i} className="tsResume-edu">
              <span><b>{ed.qualification}</b>{ed.qualification && ed.school ? ", " : ""}{ed.school}</span>
              <span className="tsResume-dates">{ed.dates}</span>
            </div>
          );
        })}
      </div>
    )}
    {c.skills.length > 0 && (
      <div className="tsResume-section">
        <div className="tsResume-h">Technical skills</div>
        <div className="tsResume-p">{c.skills.join(', ')}</div>
      </div>
    )}
  </div>
);

// ===== Overview tab =====
function OverviewTab({ c, job }: { c: any; job?: ApiJob }) {
  const attribution = parseAttribution(c.score_attribution);
  const matches = sortSkillMatches(c.skill_matches ?? []);
  const counts = verdictCounts(matches);
  const coverage = evaluationCoverage(matches, job?.required_skills ?? [], job?.nice_to_have_skills ?? []);
  // Nothing to match against: no skills on the job and no stored verdicts.
  const showSkills = matches.length > 0 || coverage.total > 0;
  const unavailable = skillsUnavailableReason(c.processing_status, attribution !== null);
  // Until scoring completes there is nothing to break down — a 0 ring and four
  // 0% bars would present an unscored candidate as one that scored zero.
  const scored = c.processing_status === "complete";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* Score panel */}
      <Card padded={false} className="ai-border">
        <div style={{ padding: 22, position: "relative" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 16 }}>
            <AIPill>AI score breakdown</AIPill>
            {/* updated_at is the scoring time only until the first stage change (SYN-013). */}
            {scored && c.status === "new" && c.updated_at && <span className="small" style={{ color: "var(--muted)" }}>Scored {formatDate(c.updated_at)}</span>}
          </div>
          {!scored ? (
            <span className="small" style={{ color: "var(--muted)" }}>{unavailable.attribution}</span>
          ) : (
          <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 24, alignItems: "center" }}>
            <ScoreRing score={c.score} size={132} stroke={9} label="Match"/>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {attribution ? attributionRows(attribution).map(r => (
                <div key={r.id}>
                  <ScoreBar
                    label={<>{r.label} <span style={{ color: "var(--muted)" }}>· {Math.round(r.weightPct)}% weight</span></>}
                    value={r.score}
                    display={`${r.points.toFixed(1)} pts`}
                  />
                  {r.subDimensions.length > 0 && (
                    <details className="tsAttr">
                      <summary className="small">Sub-scores</summary>
                      <div className="tsAttr-subs">
                        {r.subDimensions.map(s => (
                          <React.Fragment key={s.key}>
                            <span className="small">{s.label}</span>
                            <span className="small mono">{s.score}</span>
                          </React.Fragment>
                        ))}
                      </div>
                    </details>
                  )}
                </div>
              )) : (
                <>
                  {/* Scored before attribution shipped: the scores are real, the weights were never recorded. */}
                  <ScoreBar label="Skills" value={c.skillsScore}/>
                  <ScoreBar label="Experience" value={c.expScore}/>
                  <ScoreBar label="Education & certifications" value={c.eduScore}/>
                  <ScoreBar label="Achievements" value={c.achScore}/>
                  <span className="small" style={{ color: "var(--muted)" }}>{unavailable.attribution}</span>
                </>
              )}
            </div>
          </div>
          )}
        </div>
      </Card>

      {/* Skills match */}
      {showSkills && (
        <Card padded={false}>
          <div className="tsCardHead" style={{ paddingBottom: 8 }}>
            <div className="h3">Skills match</div>
            {matches.length > 0 && (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {VERDICT_ORDER.filter(v => counts[v] > 0).map(v => (
                  <Badge key={v} variant={VERDICT_META[v].variant}>{counts[v]} {VERDICT_META[v].label.toLowerCase()}</Badge>
                ))}
              </div>
            )}
          </div>
          {matches.length === 0 ? (
            <div className="small" style={{ padding: "0 22px 18px", color: "var(--muted)" }}>
              {unavailable.skills}
            </div>
          ) : (
            <div className="tsSkillTable">
              <div className="tsSkillTable-head">
                <div>Skill</div>
                <div>Requirement</div>
                <div>Verdict</div>
              </div>
              {matches.map(m => (
                <div key={m.skill} className="tsSkillTable-row">
                  <div>
                    {m.evidence || m.via ? (
                      <details>
                        <summary style={{ fontWeight: 500, cursor: "pointer" }}>{m.skill}</summary>
                        <div className="small" style={{ color: "var(--muted)", marginTop: 4 }}>
                          {m.via && <>Credited via <strong>{m.via}</strong>. </>}{m.evidence}
                        </div>
                      </details>
                    ) : <span style={{ fontWeight: 500 }}>{m.skill}</span>}
                  </div>
                  <div>{m.requirement === "required" ? <Badge variant="primary">Required</Badge> : <span className="small" style={{ color: "var(--muted)" }}>Nice-to-have</span>}</div>
                  <div><Badge variant={VERDICT_META[m.verdict].variant}>{VERDICT_META[m.verdict].label}</Badge></div>
                </div>
              ))}
            </div>
          )}
          {matches.length > 0 && coverage.notEvaluated.length > 0 && (
            <div className="small" style={{ padding: "10px 22px 16px", color: "var(--muted)" }}>
              Not evaluated ({coverage.notEvaluated.length} of {coverage.total}): {coverage.notEvaluated.join(", ")}
            </div>
          )}
        </Card>
      )}

      {/* Experience timeline */}
      <Card padded={false}>
        <div className="tsCardHead"><div className="h3">Experience</div></div>
        <div className="tsXp">
          {c.experience.map((e, i) => (
            <div key={i} className="tsXp-row">
              <div className="tsXp-dot"/>
              <div style={{ flex: 1 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                  <div style={{ fontWeight: 500 }}>{e.role}{e.company && <span style={{ color: "var(--muted)", fontWeight: 400 }}>{e.role ? " · " : ""}{e.company}</span>}</div>
                  <div className="mono small" style={{ color: "var(--muted)" }}>{joinPresent([e.from, e.to], " – ")}</div>
                </div>
                <div className="small" style={{ color: "var(--text-2)", margin: "4px 0 8px", lineHeight: 1.5 }}>{e.description}</div>
                <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                  {uniqueTexts(e.stack ?? e.technologies).map((s: string) => <span key={s} className="tsChip" style={{ fontSize: 10.5 }}>{s}</span>)}
                </div>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* Education */}
      <Card padded={false}>
        <div className="tsCardHead"><div className="h3">Education</div></div>
        <div style={{ padding: "0 24px 20px", display: "grid", gridTemplateColumns: c.education.length > 1 ? "1fr 1fr" : "1fr", gap: 10 }}>
          {c.education.map((entry, i) => {
            const ed = educationDisplay(entry);
            return (
              <div key={i} className="tsEduCard">
                <Icon.Book size={20} style={{ color: "var(--primary-3)" }}/>
                <div>
                  <div style={{ fontWeight: 500, fontSize: 13.5 }}>{ed.qualification}</div>
                  <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([ed.school, ed.dates])}</div>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Flags */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
        <div className="tsFlagBox tsFlagBox-good">
          <div className="tiny" style={{ color: "var(--success)", marginBottom: 10, display: "flex", alignItems: "center", gap: 5 }}>
            <Icon.Check size={12} stroke={3}/> Strengths
          </div>
          {c.strengths.map((s, i) => <div key={i} className="tsFlag-row"><Icon.Check size={11} stroke={3} style={{ color: "var(--success)" }}/>{s}</div>)}
        </div>
        <div className="tsFlagBox tsFlagBox-warn">
          <div className="tiny" style={{ color: "var(--warning)", marginBottom: 10, display: "flex", alignItems: "center", gap: 5 }}>
            <Icon.AlertTriangle size={12}/> Concerns
          </div>
          {c.concerns.length ? c.concerns.map((s, i) => <div key={i} className="tsFlag-row"><Icon.AlertTriangle size={11} style={{ color: "var(--warning)" }}/>{s}</div>) :
            <div className="small" style={{ color: "var(--muted)" }}>{scored ? "No major concerns identified." : "—"}</div>}
        </div>
      </div>
    </div>
  );
};

// ===== Resume breakdown tab =====
function BreakdownTab({ c }: any) {
  // Each once: these lists are keyed by their text, and a resume can list a skill twice (SYN-031).
  const skills: string[] = uniqueTexts(c.skills);
  const certs: string[] = uniqueTexts((c as any).certifications);
  const achievements: string[] = (c as any).achievements ?? [];
  const sections = [
    skills.length > 0 && { id: "skills", title: "Technical skills", count: skills.length, icon: <Icon.Code size={14}/>,
      groups: [
        { name: "Detected skills", items: skills.map(s => ({ v: s, years: 0 })) },
      ]},
    c.experience?.length > 0 && { id: "exp", title: "Professional experience", count: c.experience.length, icon: <Icon.Briefcase size={14}/>, experience: c.experience },
    c.education?.length > 0 && { id: "edu", title: "Education", count: c.education.length, icon: <Icon.Book size={14}/>, education: c.education },
    certs.length > 0 && { id: "certs", title: "Certifications", count: certs.length, icon: <Icon.ShieldCheck size={14}/>,
      certs: certs.map(name => ({ name })) },
    achievements.length > 0 && { id: "ach", title: "Achievements", count: achievements.length, icon: <Icon.Award size={14}/>,
      items: achievements },
  ].filter(Boolean) as any[];
  if (sections.length === 0) {
    return <div style={{ padding: 24, color: 'var(--muted)', fontSize: 13 }}>No detailed breakdown available yet.</div>;
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {sections.map(s => <BreakdownSection key={s.id} s={s}/>)}
    </div>
  );
};

function BreakdownSection({ s }: any) {
  const [open, setOpen] = useS_cd(s.id === "skills" || s.id === "certs");
  return (
    <div className="tsBreakdown">
      <button className="tsBreakdown-head" onClick={() => setOpen(o => !o)}>
        <Icon.ChevronDown size={14} style={{ transform: open ? "" : "rotate(-90deg)", transition: "transform 0.18s" }}/>
        <div className="tsBreakdown-icon">{s.icon}</div>
        <span style={{ flex: 1, fontWeight: 500 }}>{s.title}</span>
        <span className="tiny mono" style={{ color: "var(--muted)" }}>{plural(s.count, "item")}</span>
      </button>
      {open && (
        <div className="tsBreakdown-body">
          {s.groups && s.groups.map(g => (
            <div key={g.name} className="tsBreakdown-group">
              <div className="tiny" style={{ marginBottom: 6 }}>{g.name}</div>
              <div className="tsBreakdown-items">
                {g.items.map(it => (
                  <div key={it.v} className="tsBreakdown-item">
                    <span>{it.v}</span>
                    {it.years > 0 && <span className="mono tiny" style={{ color: "var(--muted)" }}>{it.years}y</span>}
                  </div>
                ))}
              </div>
            </div>
          ))}
          {s.certs && (
            <div className="tsBreakdown-items" style={{ flexDirection: "column", gap: 8 }}>
              {s.certs.map(cert => (
                <div key={cert.name} className="tsCertCard">
                  <Icon.Award size={16} style={{ color: "var(--text-2)" }}/>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 500, fontSize: 13 }}>{cert.name}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {s.items && Array.isArray(s.items) && s.items[0]?.v && (
            <div className="tsBreakdown-items" style={{ flexDirection: "column", gap: 6 }}>
              {s.items.map((it, i) => (
                <div key={i} className="small" style={{ padding: "6px 10px", background: "var(--surface-2)", borderRadius: 6 }}>{it.v}</div>
              ))}
            </div>
          )}
          {s.items && Array.isArray(s.items) && typeof s.items[0] === "string" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {s.items.map((it, i) => (
                <div key={i} className="small" style={{ display: "flex", gap: 8, padding: "6px 10px", background: "var(--surface-2)", borderRadius: 6 }}>
                  <Icon.Check size={12} stroke={3} style={{ color: "var(--success)", flexShrink: 0, marginTop: 2 }}/>
                  <span>{it}</span>
                </div>
              ))}
            </div>
          )}
          {s.experience && Array.isArray(s.experience) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 0' }}>
              {s.experience.map((e: any, i: number) => (
                <div key={i} style={{ borderLeft: '2px solid var(--border)', paddingLeft: 14 }}>
                  <div style={{ fontWeight: 500, fontSize: 13 }}>{e.role}{e.company && <span style={{ color: 'var(--muted)', fontWeight: 400 }}>{e.role ? " · " : ""}{e.company}</span>}</div>
                  <div className="small mono" style={{ color: 'var(--muted)', marginBottom: 4 }}>{e.from ?? ''}{e.to ? ' – ' + e.to : ''}</div>
                  {e.description && <div className="small" style={{ color: 'var(--text-2)', lineHeight: 1.5, marginBottom: 6 }}>{e.description}</div>}
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {uniqueTexts(e.stack ?? e.technologies).map((t: string) => <span key={t} className="tsChip" style={{ fontSize: 10.5 }}>{t}</span>)}
                  </div>
                </div>
              ))}
            </div>
          )}
          {s.education && Array.isArray(s.education) && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {s.education.map((entry: unknown, i: number) => {
                const ed = educationDisplay(entry);
                return (
                  <div key={i} style={{ display: 'flex', gap: 12, padding: '10px 14px', background: 'var(--surface-2)', borderRadius: 8 }}>
                    <Icon.Book size={18} style={{ color: 'var(--primary-3)', flexShrink: 0, marginTop: 2 }}/>
                    <div>
                      <div style={{ fontWeight: 500, fontSize: 13 }}>{ed.qualification}</div>
                      <div className="small" style={{ color: 'var(--muted)' }}>{joinPresent([ed.school, ed.dates])}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ===== AI tab =====
function AITab({ c }: any) {
  const [questions, setQuestions] = React.useState<{ q: string; why: string }[]>([]);
  const [focusLabel, setFocusLabel] = React.useState<string | null>(null);
  const { mutate: generateQs, isPending, error } = useGenerateQuestions(c.id);
  // A failed generation says what happened; questions already on screen stay (SYN-059).
  const failure = error && !isPending ? aiFailure(error) : null;

  // With questions on screen the button is "Regenerate": it must not return the cached answer.
  const handleGenerate = () => {
    generateQs({ regenerate: questions.length > 0 }, {
      onSuccess: (data) => { setQuestions(data.questions ?? []); setFocusLabel(questionFocusLabel(data.focus)); },
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <Card padded={false} className="ai-border">
        <div style={{ padding: 22, position: "relative" }}>
          <AIPill>AI summary</AIPill>
          <div style={{ marginTop: 14, fontSize: 14, lineHeight: 1.65 }}>
            {c.ai_analysis ? (
              <span style={{ color: 'var(--text-2)' }}>{c.ai_analysis}</span>
            ) : (
              <span className="small" style={{ color: 'var(--muted)' }}>AI analysis will appear here once the resume is scored.</span>
            )}
          </div>
        </div>
      </Card>

      <Card padded={false}>
        <div className="tsCardHead">
          <div>
            <div className="h3">Suggested interview questions</div>
            {/* Says which gaps, from the API's answer — never a blanket "tailored to gaps" (SYN-016). */}
            {focusLabel && <div className="small" style={{ color: "var(--muted)", marginTop: 2 }}>{focusLabel}</div>}
          </div>
          {questions.length > 0 && (
            <Button variant="secondary" size="sm" icon={<Icon.Sparkles size={12}/>} loading={isPending} onClick={handleGenerate}>Regenerate</Button>
          )}
        </div>
        <div style={{ padding: "0 24px 22px", display: "flex", flexDirection: "column", gap: 10 }}>
          {failure && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div role="alert" className="small" style={{ color: 'var(--danger)', flex: 1 }}>
                {questions.length > 0 ? 'New questions could not be generated; the ones below are the earlier set. ' : 'Questions could not be generated. '}
                {failure.message}
              </div>
              {failure.retry && <Button variant="secondary" size="sm" onClick={handleGenerate}>Try again</Button>}
            </div>
          )}
          {/* Hidden while "Try again" is offered; kept when a retry cannot help now (a daily limit), so the panel always has a way on. */}
          {questions.length === 0 && !isPending && !failure?.retry && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div className="small" style={{ color: 'var(--muted)', flex: 1 }}>Generate questions from this candidate’s resume, the job’s required skills and the gaps between them.</div>
              <Button variant="secondary" size="sm" icon={<Icon.Sparkles size={12}/>} onClick={handleGenerate}>Generate</Button>
            </div>
          )}
          {isPending && <div className="small" style={{ color: 'var(--muted)' }}>Generating questions...</div>}
          {questions.map((it, i) => (
            <div key={i} className="tsAIQ">
              <div style={{ display: "flex", gap: 10 }}>
                <span className="tsAIQ-num mono">{String(i+1).padStart(2,"0")}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 500, lineHeight: 1.45 }}>{it.q}</div>
                  <div className="small" style={{ color: "var(--muted)", marginTop: 6 }}><b style={{ color: "var(--text-2)" }}>Why:</b> {it.why}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
};

// ===== Activity tab =====
const ActivityTab = ({ c }: any) => (
  <Card padded={false}>
    <div className="tsCardHead"><div className="h3">Activity</div></div>
    <div className="tsTimeline" style={{ padding: "0 24px 22px" }}>
      {[
        c.overall_score != null && { who: "AI", action: `scored candidate at ${c.overall_score}%`, // updated_at is the scoring time only until the first stage change; after that it is unknown.
          time: c.status === "new" ? c.updated_at : null, type: "ai" },
        // When the row was created: a recruiter uploaded the resume — the candidate submitted nothing (SYN-085).
        // A row whose resume is still being read, or failed, has a placeholder for a name: say what happened to the file.
        c.created_at && (candidateDisplay(c).state === "ready"
          ? { who: c.name, action: "was added as a candidate", time: c.created_at, type: "neutral" }
          : { who: "A resume", action: "was uploaded", time: c.created_at, type: "neutral" }),
      ].filter(Boolean).map((a, i) => <ActivityRow key={i} a={a}/>)}
    </div>
  </Card>
);


export { CandidateDetail };
export default CandidateDetail;
