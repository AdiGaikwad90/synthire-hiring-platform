"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { AIPill, Avatar, Badge, Button, IconButton, Modal, ScorePill, Textarea, useToast } from "@/components/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useInterview, useSubmitFeedback, useInterviewFeedback } from "@/hooks/queries/useInterviews";
import { useCandidate, useGenerateQuestions, useInterviewQuestions } from "@/hooks/queries/useCandidates";
import { useJob } from "@/hooks/queries/useJobs";
import { useParams } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { formatDate, formatDateTime, joinPresent, plural, uniqueTexts } from "@/lib/utils";
import { educationDisplay } from "@/lib/education";
import { WORD_PREVIEW_NOTE, downloadResume, pdfFrameUrl, resumeFile, saveFile } from "@/lib/resume-file";
import { JD_WORD_NOTE, jdFile } from "@/lib/jd-file";
import { DocxPreview } from "@/components/shared/DocxPreview";
import { employmentTypeLabel, interviewStatusLabel } from "@/lib/job-labels";
import { notesAreUnsent, notesHint, notesCount, feedbackTextProblem, FEEDBACK_TEXT_MAX } from "@/lib/interview-notes";
import { interviewerLabel } from "@/lib/interviewer";
import { meetingLink, openMeeting, MEETING_LINK_LABEL, NO_MEETING_LINK_LABEL } from "@/lib/meeting-link";
import { questionFocusLabel } from "@/lib/scoring";
import { ratingAveragePercent } from "@/lib/insights";
import { apiFetchBlob, aiFailure, ApiError } from "@/lib/api";
import { AssignInterviewer } from "@/components/shared/AssignInterviewer";
import { InterviewChangeButtons } from "@/components/(recruiter)/InterviewChangeButtons";

const { useState: useS_ic, useEffect: useE_ic, useRef: useR_ic } = React;

function InterviewConduct({ interviewId }: { interviewId?: string }) {
  const router = useRouter();
  const { interviewId: paramId } = useParams() as { interviewId?: string };
  const actualId = interviewId ?? paramId ?? '';

  const { data: interview, isLoading } = useInterview(actualId);
  const { data: candidate } = useCandidate(interview?.candidate_id ?? '');
  const { data: job } = useJob(interview?.job_id ?? '');
  const { data: existingFeedback } = useInterviewFeedback(actualId);
  const { user } = useAuth();

  const [tab, setTab] = useS_ic("resume");
  const [timerStarted, setTimerStarted] = useS_ic(false);
  const [seconds, setSeconds] = useS_ic(0);
  const [feedbackOpen, setFeedbackOpen] = useS_ic(false);
  const [scores, setScores] = useS_ic({ tech: 0, comm: 0, problem: 0, culture: 0 });
  const [notes, setNotes] = useS_ic("");

  useE_ic(() => {
    if (!timerStarted) return;
    const t = setInterval(() => setSeconds(s => s + 1), 1000);
    return () => clearInterval(t);
  }, [timerStarted]);

  // The notes and the quick ratings are on this page only until feedback is submitted.
  // The header used to say "Auto-saved" although nothing was saved (SYN-080). While
  // there is something to lose, the browser asks before a reload or a closed tab.
  const feedbackSubmitted = interview?.status === 'completed' || !!existingFeedback;
  const unsentNotes = notesAreUnsent(notes, feedbackSubmitted) || (!feedbackSubmitted && Object.values(scores).some(Boolean));
  // After feedback the box shows what was sent — the form's notes field can be edited before sending.
  const shownNotes = feedbackSubmitted && existingFeedback ? (existingFeedback.notes ?? "") : notes;
  // Against the limit of the feedback field the notes go into (SYN-119).
  const count = notesCount(shownNotes.length, feedbackSubmitted);
  useE_ic(() => {
    if (!unsentNotes) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [unsentNotes]);

  const totalSeconds = (interview?.duration_minutes ?? 60) * 60;
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  const durMM = String(interview?.duration_minutes ?? 60).padStart(2, "0");
  const progress = Math.min(seconds / totalSeconds, 1);
  const overTime = seconds > totalSeconds;

  if (isLoading) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh", color: "var(--muted)", gap: 10 }}>
      <Icon.Refresh size={18} style={{ animation: "spin 1s linear infinite" }}/> Loading interview…
    </div>
  );
  if (!interview) return <div style={{ padding: 32, color: "var(--danger)" }}>Interview not found.</div>;

  const candidateName = candidate?.name ?? interview.candidate_name ?? 'Candidate';

  const c = {
    id: interview.candidate_id,
    name: candidateName,
    score: candidate?.overall_score ?? 0,
    stage: interview.status,
  };

  const formattedDate = formatDateTime(interview.scheduled_at);

  return (
    <div className="tsConduct">
      <div className="tsConduct-head">
        <IconButton icon={<Icon.ArrowLeft size={16}/>} label="Go back" onClick={() => router.back()} />
        <Avatar name={c.name} size={36}/>
        <div className="tsConduct-who">
          <div style={{ display: "flex", alignItems: "center", gap: "4px 8px", flexWrap: "wrap" }}>
            <span className="h3" style={{ fontWeight: 600 }}>{c.name}</span>
            <Badge variant={interview.status === 'scheduled' ? 'warning' : interview.status === 'completed' ? 'success' : interview.status === 'cancelled' ? 'danger' : 'neutral'} dot>
              {interviewStatusLabel(interview.status)}
            </Badge>
          </div>
          <div className="small" style={{ color: "var(--muted)" }}>
            {job?.title ?? 'Interview'} · Interviewer: {interviewerLabel(interview, user?.id)} · {formattedDate}
          </div>
        </div>

        {/* One group: when the row is too narrow for it, the whole group goes under the name (SYN-156). */}
        <div className="tsConduct-actions">
        {/* A cancelled interview has no meeting to time or join (SYN-110). */}
        {interview.status !== 'cancelled' && (
          <>
            {/* Timer */}
            <div className="tsConduct-timer" style={{ position: "relative" }}>
              {timerStarted ? (
                <>
                  <span className="tsConduct-timer-dot" style={{ background: overTime ? "var(--danger)" : "var(--success)" }}/>
                  <span className="tsConduct-timer-time" style={{ color: overTime ? "var(--danger)" : undefined }}>
                    {mm}:{ss}
                  </span>
                  <span className="small" style={{ color: "var(--muted)" }}>/ {durMM}:00</span>
                </>
              ) : (
                <Button variant="secondary" size="sm" icon={<Icon.Play size={12}/>} onClick={() => setTimerStarted(true)}>
                  Start timer
                </Button>
              )}
            </div>

            {/* Named for what it does: the link can be for any provider (SYN-030). */}
            {meetingLink(interview.video_link) ? (
              <Button variant="secondary" icon={<Icon.Video size={14}/>} onClick={() => openMeeting(interview.video_link)}>
                {MEETING_LINK_LABEL}
              </Button>
            ) : (
              <Button variant="secondary" icon={<Icon.Video size={14}/>} disabled title="No meeting link was added when this interview was scheduled">
                {NO_MEETING_LINK_LABEL}
              </Button>
            )}
          </>
        )}

        {/* SYN-110: a recruiter cancels or moves an interview that is still scheduled. */}
        {can(user, 'interviews.schedule') && interview.status === 'scheduled' && <AssignInterviewer interview={interview} />}
        {can(user, 'interviews.schedule') && interview.status === 'scheduled' && <InterviewChangeButtons interview={interview} />}

        <Button
          variant="primary"
          icon={<Icon.Check size={14} stroke={3}/>}
          onClick={() => setFeedbackOpen(true)}
          disabled={interview.status !== 'scheduled'}
        >
          {interview.status === 'completed' ? 'Feedback submitted' : interview.status === 'cancelled' ? 'Interview cancelled' : 'Complete feedback'}
        </Button>
        </div>
      </div>

      {/* Timer progress bar */}
      {timerStarted && (
        <div style={{ height: 3, background: "var(--border)", position: "relative" }}>
          <div style={{
            height: "100%",
            width: `${progress * 100}%`,
            background: overTime ? "var(--danger)" : progress > 0.8 ? "var(--warning)" : "var(--success)",
            transition: "width 1s linear, background 0.3s",
          }}/>
        </div>
      )}

      <div className="tsConduct-body">
        {/* Left panel */}
        <div className="tsConduct-left">
          <div className="tsConduct-tabs">
            <button className={`tsTab ${tab === "resume" ? "tsTab-active" : ""}`} onClick={() => setTab("resume")}>
              <Icon.FileText size={13}/> Resume
            </button>
            <button className={`tsTab ${tab === "jd" ? "tsTab-active" : ""}`} onClick={() => setTab("jd")}>
              <Icon.Briefcase size={13}/> Job description
            </button>
            <button className={`tsTab ${tab === "ai" ? "tsTab-active" : ""}`} onClick={() => setTab("ai")}>
              <Icon.Sparkles size={13}/> AI questions
            </button>
            <button className={`tsTab ${tab === "prev" ? "tsTab-active" : ""}`} onClick={() => setTab("prev")}>
              Submitted feedback
            </button>
          </div>
          <div className="tsConduct-tabBody">
            {tab === "resume" && <ResumeTab candidate={candidate} score={c.score}/>}
            {/* Keyed on the file, as the card of the job page: a file that was replaced is fetched again, with its own type. */}
            {tab === "jd" && <JobDescTab key={`${job?.jd_url}|${job?.updated_at}`} job={job}/>}
            {tab === "ai" && <AIQuestionsTab candidateId={c.id} candidateName={c.name}/>}
            {tab === "prev" && <PrevFeedbackTab feedback={existingFeedback ?? null}/>}
          </div>
        </div>

        {/* Right panel: Notes + Scoring */}
        <div className="tsConduct-right">
          {/* What the recruiter wrote for whoever runs this interview. It was saved
              and shown nowhere (SYN-071). Text as typed: line breaks kept, nothing run as HTML. */}
          {interview.meeting_notes?.trim() && (
            <div role="note" aria-labelledby="recruiter-notes-title" tabIndex={0} style={{ flexShrink: 0, maxHeight: 160, overflowY: "auto", padding: "12px 22px", borderBottom: "1px solid var(--border)", background: "var(--surface-2)" }}>
              <div id="recruiter-notes-title" className="tiny" style={{ color: "var(--muted)", marginBottom: 4 }}>Notes from the recruiter</div>
              <div style={{ fontSize: 13.5, lineHeight: 1.55, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{interview.meeting_notes.trim()}</div>
            </div>
          )}
          <div className="tsNotes">
            <div className="tsNotes-head">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span id="interview-notes-title" className="h3" style={{ fontWeight: 500 }}>Interview notes</span>
              </div>
            </div>
            <div className="tsNotes-toolbar">
              {/* The notes are plain text: the formatting buttons that sat here did nothing (SYN-024). */}
              {/* What is true of the notes: not saved; they go into the feedback form (SYN-080). */}
              <span id="interview-notes-hint" className="small" style={{ flex: 1, color: "var(--muted)" }}>{notesHint(feedbackSubmitted)}</span>
              <span className="tiny" style={{ color: count.over ? "var(--danger)" : "var(--muted)" }}>{count.text}</span>
            </div>
            <div className="tsNotes-body">
              <textarea
                value={shownNotes}
                onChange={e => setNotes(e.target.value)}
                readOnly={feedbackSubmitted}
                aria-labelledby="interview-notes-title"
                aria-describedby="interview-notes-hint"
                style={{ width: "100%", height: "100%", background: "transparent", border: 0, outline: "none", color: "var(--text)", fontFamily: "inherit", fontSize: 14, lineHeight: 1.6, resize: "none" }}
                placeholder={feedbackSubmitted ? "" : "Take notes during interview…"}
              />
            </div>
          </div>

          <div className="tsScoring">
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12 }}>
              <span className="h3" style={{ fontWeight: 500, fontSize: 15 }}>Quick scoring</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              {[
                { id: "tech", label: "Technical knowledge", hint: "Deep dives, fundamentals, edge cases" },
                { id: "comm", label: "Communication", hint: "Clarity, listening, structure" },
                { id: "problem", label: "Problem solving", hint: "Decomposes problems, trade-offs" },
                { id: "culture", label: "Culture & collaboration", hint: "Teamwork, humility, learning" },
              ].map(q => (
                <div key={q.id} className="tsScoring-q">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 2 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 500 }}>{q.label}</span>
                    <span className="mono small" style={{ color: scores[q.id] > 0 ? "var(--primary-3)" : "var(--muted)" }}>
                      {scores[q.id] || "–"}/5
                    </span>
                  </div>
                  <Stars value={scores[q.id]} onChange={v => setScores(s => ({ ...s, [q.id]: v }))}/>
                  <div className="small" style={{ color: "var(--muted)", marginTop: 2, fontSize: 11 }}>{q.hint}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {feedbackOpen && (
        <FeedbackForm
          c={c}
          interviewId={actualId}
          initialScores={scores}
          notes={notes}
          onClose={() => setFeedbackOpen(false)}
        />
      )}
    </div>
  );
}

// ----- Resume Tab -----
function ResumeTab({ candidate, score }: { candidate: any; score: number }) {
  // The file itself, and its address: a PDF frame and the download link take the
  // address, the pages of a Word file are drawn from the file (SYN-159).
  const [blob, setBlob] = useS_ic<Blob | null>(null);
  const [blobUrl, setBlobUrl] = useS_ic<string | null>(null);
  const [loadError, setLoadError] = useS_ic(false);
  const [loading, setLoading] = useS_ic(false);
  const [downloadError, setDownloadError] = useS_ic(false);
  const [wordFailed, setWordFailed] = useS_ic(false);
  const file = resumeFile(candidate, candidate?.name ?? 'Candidate');
  const isPdf = !!file?.viewable;

  useE_ic(() => {
    if (!candidate?.id || !file || blobUrl) return;
    setLoading(true);
    // apiFetchBlob refreshes on 401; raw fetch did not, so this broke
      // silently once the 15-minute access token expired.
      apiFetchBlob(`/api/candidates/${candidate.id}/resume`)
        .then(got => { setBlob(got); setBlobUrl(URL.createObjectURL(got)); })
        .catch(() => setLoadError(true))
        .finally(() => setLoading(false));
  }, [candidate?.id]);

  useE_ic(() => () => { if (blobUrl) URL.revokeObjectURL(blobUrl); }, [blobUrl]);

  if (!candidate) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 200, color: "var(--muted)", gap: 8 }}>
      <Icon.Refresh size={16} style={{ animation: "spin 1s linear infinite" }}/> Loading resume…
    </div>
  );

  if (loading) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 300, color: "var(--muted)", gap: 8 }}>
      <Icon.Refresh size={16} style={{ animation: "spin 1s linear infinite" }}/> Loading the resume…
    </div>
  );

  // The file itself: a PDF in the browser's viewer, a Word file as its pages.
  if (blobUrl && !loadError && (isPdf || !wordFailed)) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <ScorePill score={score}/>
          <span className="small" style={{ color: "var(--muted)" }}>Match score</span>
          <span style={{ flex: 1 }}/>
          <a href={blobUrl} download={file.filename}>
            <Button variant="ghost" size="sm" icon={<Icon.Download size={12}/>}>Download</Button>
          </a>
        </div>
        {isPdf
          ? <iframe src={pdfFrameUrl(blobUrl)} style={{ flex: 1, minHeight: 560, border: "1px solid var(--border)", borderRadius: 8, background: "#fff" }} title="Resume"/>
          : <DocxPreview file={blob} title="Resume" onFail={() => setWordFailed(true)}
              style={{ flex: 1, minHeight: 560, height: "auto", border: "1px solid var(--border)", borderRadius: 8 }}/>}
      </div>
    );
  }

  // Fallback: the parsed data (the file did not load, or a Word file could not be drawn)
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
        <ScorePill score={score}/>
        <span className="small" style={{ color: "var(--muted)" }}>Match score</span>
      </div>
      {/* A Word file that is not shown as pages: say so when it could not be drawn, and offer the file (SYN-061). */}
      {file?.ext === 'docx' && (
        <div className="small" style={{ color: "var(--muted)", marginBottom: 12, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          {wordFailed && <span>{WORD_PREVIEW_NOTE}</span>}
          <Button variant="secondary" size="sm" icon={<Icon.Download size={12}/>} onClick={() => { setDownloadError(false); downloadResume(candidate.id, file.filename).catch(() => setDownloadError(true)); }}>Download .docx</Button>
        </div>
      )}
      {downloadError && (
        <div className="small" role="alert" style={{ color: "var(--danger)", marginBottom: 12 }}>Could not download the resume file. Try again.</div>
      )}
      {loadError && (
        <div className="small" style={{ color: "var(--danger)", marginBottom: 12 }}>Could not load the resume file. Showing the parsed resume instead.</div>
      )}
      <div className="tsResume"><div className="tsResume-doc">
        <div className="tsResume-name">{candidate.name}</div>
        {(candidate.email || candidate.location) && (
          <div className="small" style={{ color: "var(--muted)", marginBottom: 14 }}>
            {[candidate.email, candidate.location].filter(Boolean).join(' · ')}
          </div>
        )}
        {candidate.technical_skills?.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div className="tiny" style={{ marginBottom: 8 }}>Skills</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {uniqueTexts(candidate.technical_skills).map((s: string) => (
                <span key={s} className="tsBadge tsBadge-default" style={{ fontSize: 11 }}>{s}</span>
              ))}
            </div>
          </div>
        )}
        {(candidate.professional_experience as any[])?.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div className="tiny" style={{ marginBottom: 8 }}>Experience</div>
            {(candidate.professional_experience as any[]).map((e: any, i: number) => (
              <div key={i} style={{ marginBottom: 12, paddingBottom: 12, borderBottom: i < candidate.professional_experience.length - 1 ? "1px solid var(--border)" : "none" }}>
                <div style={{ fontWeight: 600, fontSize: 13 }}>{e.title ?? e.role}</div>
                {e.company && <div style={{ fontSize: 12.5, color: "var(--text-2)" }}>{e.company}</div>}
                {(e.from || e.to) && <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([e.from, e.to ?? 'Present'], " – ")}</div>}
              </div>
            ))}
          </div>
        )}
        {(candidate.education_details as any[])?.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div className="tiny" style={{ marginBottom: 8 }}>Education</div>
            {(candidate.education_details as unknown[]).map((entry, i) => {
              const ed = educationDisplay(entry);
              return (
                <div key={i} style={{ marginBottom: 10 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{ed.school}</div>
                  <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([ed.qualification, ed.dates])}</div>
                </div>
              );
            })}
          </div>
        )}
        {candidate.achievements?.length > 0 && (
          <div>
            <div className="tiny" style={{ marginBottom: 8 }}>Achievements</div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {candidate.achievements.map((a: string, i: number) => (
                <li key={i} style={{ fontSize: 12.5, color: "var(--text-2)", marginBottom: 4 }}>{a}</li>
              ))}
            </ul>
          </div>
        )}
      </div></div>
    </div>
  );
}

// ----- Job Description Tab -----
function JobDescTab({ job }: { job: any }) {
  const [blob, setBlob] = useS_ic<Blob | null>(null);
  const [blobUrl, setBlobUrl] = useS_ic<string | null>(null);
  const [loadError, setLoadError] = useS_ic(false);
  const [loading, setLoading] = useS_ic(false);
  const [wordFailed, setWordFailed] = useS_ic(false);
  // The type of the file, and its name on disk (SYN-160): a Word file is not a PDF.
  const file = jdFile(job);

  useE_ic(() => {
    if (!job?.id || !file || blobUrl) return;
    let stale = false;
    setLoading(true);
    // apiFetchBlob refreshes on 401; raw fetch did not, so this broke
      // silently once the 15-minute access token expired.
      apiFetchBlob(`/api/jobs/${job.id}/jd`)
        .then(got => { if (!stale) { setBlob(got); setBlobUrl(URL.createObjectURL(got)); } })
        .catch(() => { if (!stale) setLoadError(true); })
        .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [job?.id]);

  useE_ic(() => () => { if (blobUrl) URL.revokeObjectURL(blobUrl); }, [blobUrl]);

  if (!job) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 200, color: "var(--muted)", gap: 8 }}>
      <Icon.Refresh size={16} style={{ animation: "spin 1s linear infinite" }}/> Loading…
    </div>
  );

  if (loading) return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: 300, color: "var(--muted)", gap: 8 }}>
      <Icon.Refresh size={16} style={{ animation: "spin 1s linear infinite" }}/> Loading JD…
    </div>
  );

  // The file itself: a PDF in the browser's viewer, a Word file as its pages.
  if (file && blobUrl && !loadError && (file.ext === 'pdf' || !wordFailed)) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span className="h3" style={{ fontWeight: 600 }}>{job.title}</span>
          <span style={{ flex: 1 }}/>
          <a href={blobUrl} download={file.filename}>
            <Button variant="ghost" size="sm" icon={<Icon.Download size={12}/>}>Download</Button>
          </a>
        </div>
        {file.ext === 'pdf'
          ? <iframe src={pdfFrameUrl(blobUrl)} style={{ flex: 1, minHeight: 560, border: "1px solid var(--border)", borderRadius: 8, background: "#fff" }} title="Job Description"/>
          : <DocxPreview file={blob} title="Job Description" onFail={() => setWordFailed(true)}
              style={{ flex: 1, minHeight: 560, height: "auto", border: "1px solid var(--border)", borderRadius: 8 }}/>}
      </div>
    );
  }

  // Fallback: the text of the job (no file, a file that did not load, or a Word file that could not be drawn)
  const meta = [job.department, job.location, employmentTypeLabel(job.employment_type), job.salary_range].filter(Boolean).join(' · ');
  return (
    <div>
      <div className="h3" style={{ marginBottom: 4, fontWeight: 600 }}>{job.title}</div>
      {meta && <div className="small" style={{ color: "var(--muted)", marginBottom: 18 }}>{meta}</div>}
      {/* A Word file that could not be drawn: say so, and offer the file. The text of the job is under it. */}
      {file && wordFailed && blobUrl && (
        <div className="small" style={{ color: "var(--muted)", marginBottom: 12, display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span>{JD_WORD_NOTE}</span>
          <Button variant="secondary" size="sm" icon={<Icon.Download size={12}/>} onClick={() => saveFile(blobUrl, file.filename)}>Download .docx</Button>
        </div>
      )}
      <div className="tsResume-doc" style={{ background: "var(--surface)", border: "1px solid var(--border)", boxShadow: "none", padding: 22 }}>
        {job.description && (
          <>
            <div className="tiny" style={{ marginBottom: 8 }}>About the role</div>
            <p style={{ fontSize: 13, lineHeight: 1.7, margin: "0 0 18px", color: "var(--text-2)", whiteSpace: "pre-wrap" }}>{job.description}</p>
          </>
        )}
        {job.required_skills?.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div className="tiny" style={{ marginBottom: 8 }}>Required skills</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {uniqueTexts(job.required_skills).map((s: string) => (
                <span key={s} className="tsBadge tsBadge-primary" style={{ fontSize: 11 }}>{s}</span>
              ))}
            </div>
          </div>
        )}
        {job.nice_to_have_skills?.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <div className="tiny" style={{ marginBottom: 8 }}>Nice to have</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {uniqueTexts(job.nice_to_have_skills).map((s: string) => (
                <span key={s} className="tsBadge tsBadge-default" style={{ fontSize: 11 }}>{s}</span>
              ))}
            </div>
          </div>
        )}
        {job.min_years_experience > 0 && (
          <div className="small" style={{ color: "var(--muted)", marginTop: 8 }}>
            Minimum {job.min_years_experience} year{job.min_years_experience !== 1 ? 's' : ''} of experience required
          </div>
        )}
      </div>
    </div>
  );
}

// ----- AI Questions Tab -----
function AIQuestionsTab({ candidateId, candidateName }: { candidateId: string; candidateName: string }) {
  const [open, setOpen] = useS_ic(-1);
  const [asked, setAsked] = useS_ic<Set<number>>(new Set());
  const qc = useQueryClient();
  const cacheKey = ['candidates', candidateId, 'questions'];
  const { data: cached } = useInterviewQuestions(candidateId);
  const { mutate: generate, isPending, error } = useGenerateQuestions(candidateId);
  // A failed generation says what happened; questions already on screen stay (SYN-059).
  const failure = error && !isPending ? aiFailure(error) : null;

  const questions: { q: string; why: string }[] = (cached?.questions as any) ?? [];
  const focusLabel = questionFocusLabel(cached?.focus);

  // With questions on screen the button is "Regenerate": it must not return the cached answer.
  const handleGenerate = () => {
    generate({ regenerate: questions.length > 0 }, {
      onSuccess: (data) => qc.setQueryData(cacheKey, data),
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div className="ai-border" style={{ padding: 14, borderRadius: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: questions.length > 0 ? 0 : 8 }}>
          <AIPill>AI questions</AIPill>
          <span className="small" style={{ color: "var(--muted)", flex: 1 }}>
            {questions.length > 0
              ? `${plural(questions.length, "question")} generated for ${candidateName}${focusLabel ? ` · ${focusLabel}` : ""}`
              : `Generate questions from ${candidateName}'s resume, this role's required skills and the gaps between them`}
          </span>
          <Button
            variant="ai"
            size="sm"
            icon={<Icon.Sparkles size={12}/>}
            loading={isPending}
            onClick={handleGenerate}
          >
            {questions.length > 0 ? 'Regenerate' : 'Generate questions'}
          </Button>
        </div>
      </div>

      {failure && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "4px 2px" }}>
          <div role="alert" className="small" style={{ color: "var(--danger)", flex: 1 }}>
            {questions.length > 0 ? "New questions could not be generated; the ones below are the earlier set. " : "Questions could not be generated. "}
            {failure.message}
          </div>
          {failure.retry && <Button variant="secondary" size="sm" onClick={handleGenerate}>Try again</Button>}
        </div>
      )}

      {questions.length === 0 && !isPending && !failure && (
        <div style={{ padding: "32px 0", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
          <Icon.Sparkles size={28} style={{ display: "block", margin: "0 auto 10px", opacity: 0.4 }}/>
          Click “Generate questions” to get interview questions<br/>from this candidate’s resume and the job’s required skills.
        </div>
      )}

      {isPending && (
        <div style={{ padding: "32px 0", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
          <Icon.Refresh size={20} style={{ display: "block", margin: "0 auto 10px", animation: "spin 1s linear infinite" }}/>
          Generating questions…
        </div>
      )}

      {questions.map((it, i) => (
        <div key={i} className="tsAIQCard" style={{ opacity: asked.has(i) ? 0.5 : 1, transition: "opacity 0.2s" }}>
          <button className="tsAIQCard-head" onClick={() => setOpen(o => o === i ? -1 : i)}>
            <span className="tsAIQ-num mono">{String(i + 1).padStart(2, "0")}</span>
            <div style={{ flex: 1, textAlign: "left" }}>
              <div style={{ fontSize: 13.5, fontWeight: 500, lineHeight: 1.45 }}>{it.q}</div>
              {it.why && <div className="small" style={{ color: "var(--muted)", marginTop: 4 }}>{it.why}</div>}
            </div>
            {asked.has(i) && <span className="tsBadge tsBadge-success" style={{ fontSize: 10, marginRight: 4 }}>Asked</span>}
            <Icon.ChevronDown size={14} style={{ transform: open === i ? "rotate(180deg)" : "", transition: "transform 0.18s", marginTop: 4, flexShrink: 0 }}/>
          </button>
          {open === i && (
            <div className="tsAIQCard-body">
              <div style={{ display: "flex", gap: 6 }}>
                <button className="tsBtn tsBtn-ghost tsBtn-sm" onClick={() => navigator.clipboard.writeText(it.q)}>
                  <Icon.Copy size={11}/> Copy
                </button>
                <button
                  className={`tsBtn tsBtn-sm ${asked.has(i) ? 'tsBtn-ghost' : 'tsBtn-secondary'}`}
                  onClick={() => setAsked(prev => {
                    const next = new Set(prev);
                    next.has(i) ? next.delete(i) : next.add(i);
                    return next;
                  })}
                >
                  {asked.has(i) ? 'Unmark' : 'Mark as asked'}
                </button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ----- Previous Feedback Tab -----
function PrevFeedbackTab({ feedback }: { feedback: any }) {
  if (!feedback) return (
    <div style={{ padding: "32px 0", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>
      <Icon.Bell size={28} style={{ display: "block", margin: "0 auto 10px", opacity: 0.4 }}/>
      No feedback submitted yet for this interview.
    </div>
  );

  const recColors: Record<string, string> = {
    strong_yes: "var(--success)", yes: "var(--success)",
    maybe: "var(--warning)", no: "var(--danger)", strong_no: "var(--danger)",
  };
  const recLabels: Record<string, string> = {
    strong_yes: "Strong Yes", yes: "Yes", maybe: "Maybe", no: "No", strong_no: "Strong No",
  };
  const scores = [
    { label: "Technical", value: feedback.technical_score },
    { label: "Communication", value: feedback.communication_score },
    { label: "Problem solving", value: feedback.problem_solving_score },
    { label: "Culture fit", value: feedback.culture_score },
  ].filter(s => s.value != null);
  const avg = ratingAveragePercent(scores.map(s => s.value));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", gap: 12, padding: 14, background: "var(--surface-2)", borderRadius: 10 }}>
        <div style={{ flex: 1 }}>
          <div className="small" style={{ color: "var(--muted)", marginBottom: 2 }}>Submitted {formatDate(feedback.created_at)}</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 15, color: recColors[feedback.recommendation] ?? "var(--text)" }}>
              {recLabels[feedback.recommendation] ?? feedback.recommendation}
            </span>
            {avg != null && (
              <span className="mono small" style={{ color: "var(--muted)" }}>· {avg}% avg score</span>
            )}
          </div>
        </div>
        <Badge variant={['strong_yes','yes'].includes(feedback.recommendation) ? 'success' : feedback.recommendation === 'maybe' ? 'warning' : 'danger'}>
          {recLabels[feedback.recommendation] ?? feedback.recommendation}
        </Badge>
      </div>

      {/* Score grid */}
      {scores.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          {scores.map(s => (
            <div key={s.label} style={{ padding: 12, background: "var(--surface-2)", borderRadius: 8, border: "1px solid var(--border)" }}>
              <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 6 }}>{s.label}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Stars value={s.value} max={5}/>
                <span className="mono small" style={{ color: "var(--text-2)" }}>{s.value}/5</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {feedback.strengths && (
        <div>
          <div className="tiny" style={{ marginBottom: 6 }}>Key strengths</div>
          <div style={{ fontSize: 13, lineHeight: 1.6, color: "var(--text-2)", padding: "10px 14px", background: "var(--surface-2)", borderRadius: 8, borderLeft: "3px solid var(--success)" }}>
            {feedback.strengths}
          </div>
        </div>
      )}

      {feedback.weaknesses && (
        <div>
          <div className="tiny" style={{ marginBottom: 6 }}>Gaps / concerns</div>
          <div style={{ fontSize: 13, lineHeight: 1.6, color: "var(--text-2)", padding: "10px 14px", background: "var(--surface-2)", borderRadius: 8, borderLeft: "3px solid var(--warning)" }}>
            {feedback.weaknesses}
          </div>
        </div>
      )}

      {feedback.notes && (
        <div>
          <div className="tiny" style={{ marginBottom: 6 }}>Notes</div>
          <div style={{ fontSize: 13, lineHeight: 1.6, color: "var(--text-2)", padding: "10px 14px", background: "var(--surface-2)", borderRadius: 8 }}>
            {feedback.notes}
          </div>
        </div>
      )}
    </div>
  );
}

// ----- Stars -----
// With `onChange` the stars are a rating to set. Without it they show a rating
// that was given: the buttons are disabled, so nothing looks clickable that is
// not (the submitted feedback had 20 buttons that did nothing, SYN-024).
const Stars = ({ value, onChange, max = 5 }: { value: number; onChange?: (v: number) => void; max?: number }) => (
  <div className="tsStars" role={onChange ? undefined : "img"} aria-label={onChange ? undefined : `${value ?? 0} of ${max}`}>
    {Array.from({ length: max }, (_, i) => (
      <button key={i} type="button" className={i < value ? "active" : ""} disabled={!onChange} aria-label={`${i + 1} of ${max}`} onClick={() => onChange?.(i + 1)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill={i < value ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.5">
          <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/>
        </svg>
      </button>
    ))}
  </div>
);

// ===== Feedback Form Modal =====
function FeedbackForm({ c, interviewId, initialScores, notes: initialNotes, onClose }: any) {
  const toast = useToast();
  const { mutate: submitFeedback, isPending } = useSubmitFeedback(interviewId ?? '');
  const [scores, setScores] = useS_ic(initialScores);
  const [rec, setRec] = useS_ic<string | null>(null);
  const [strengths, setStrengths] = useS_ic("");
  const [gaps, setGaps] = useS_ic("");
  const [impact, setImpact] = useS_ic(initialNotes ?? "");

  const recOptions = [
    { id: "strong_yes", label: "Strong Yes", desc: "Definitely hire" },
    { id: "yes", label: "Yes", desc: "Move forward" },
    { id: "maybe", label: "Maybe", desc: "Mixed signals" },
    { id: "no", label: "No", desc: "Not a fit" },
    { id: "strong_no", label: "Strong No", desc: "Do not hire" },
  ];

  // The four categories the API takes, each 1–5 and all required (submitFeedbackSchema).
  const categories = [
    { id: "tech", label: "Technical knowledge" },
    { id: "comm", label: "Communication" },
    { id: "problem", label: "Problem solving" },
    { id: "culture", label: "Culture & collaboration" },
  ];
  const unrated = categories.filter(q => !scores[q.id]);
  // One limit for each text, the API's (SYN-119). Over it nothing is cut: the field says so and Submit is off.
  const texts = [
    { label: "Key strengths", value: strengths },
    { label: "Skills or experience gaps", value: gaps },
    { label: "Notes / quantified impact", value: impact },
  ];
  const tooLong = texts.filter((t) => feedbackTextProblem(t.value));
  // Only what has been rated: an unrated category is not a zero (SYN-023).
  const totalScore = ratingAveragePercent(categories.map(q => scores[q.id]));

  return (
    <Modal open={true} onClose={onClose} width={680}
      title="Complete interview feedback"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={isPending}>Cancel</Button>
          <Button
            variant="primary"
            icon={<Icon.Send size={13}/>}
            disabled={!rec || unrated.length > 0 || tooLong.length > 0}
            loading={isPending}
            onClick={() => {
              submitFeedback({
                technical_score: scores.tech,
                communication_score: scores.comm,
                problem_solving_score: scores.problem,
                culture_score: scores.culture,
                strengths: strengths || undefined,
                weaknesses: gaps || undefined,
                notes: impact || undefined,
                recommendation: rec,
              }, {
                onSuccess: () => {
                  toast({ message: "Feedback submitted successfully." });
                  onClose();
                },
                onError: (err) => {
                  // 409: already sent from another tab or an older page — trying again cannot help (SYN-090).
                  if (err instanceof ApiError && err.status === 409) {
                    toast({ message: err.message, variant: "error" });
                    onClose();
                    return;
                  }
                  toast({ message: "Failed to submit feedback. Please try again.", variant: "error" });
                },
              });
            }}
          >
            Submit feedback
          </Button>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
        {/* Header */}
        <div style={{ padding: 14, background: "var(--surface-2)", borderRadius: 10, display: "flex", alignItems: "center", gap: 12 }}>
          <Avatar name={c.name} size={36}/>
          <div style={{ flex: 1 }}>
            <div className="small" style={{ color: "var(--muted)" }}>Completing feedback for</div>
            <div style={{ fontWeight: 600 }}>{c.name}</div>
          </div>
          {totalScore !== null && (
            <div style={{ textAlign: "right" }}>
              <div className="mono" style={{ fontSize: 20, fontWeight: 700, color: totalScore >= 70 ? "var(--success)" : totalScore >= 50 ? "var(--warning)" : "var(--danger)" }}>
                {totalScore}%
              </div>
              <div className="tiny" style={{ color: "var(--muted)" }}>
                {unrated.length > 0 ? `avg of ${categories.length - unrated.length} rated` : "avg score"}
              </div>
            </div>
          )}
        </div>

        {/* Star ratings */}
        <div>
          <div className="h4" style={{ marginBottom: 12, fontWeight: 500, fontSize: 13 }}>Ratings</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            {categories.map(q => (
              <div key={q.id} style={{ padding: 12, background: "var(--surface-2)", borderRadius: 8, border: "1px solid var(--border)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 500 }}>{q.label}</span>
                  <span className="mono small" style={{ color: scores[q.id] > 0 ? "var(--primary-3)" : "var(--muted)" }}>{scores[q.id] || "–"}/5</span>
                </div>
                <Stars value={scores[q.id]} onChange={v => setScores((s: any) => ({ ...s, [q.id]: v }))}/>
              </div>
            ))}
          </div>
        </div>

        <Textarea label="Key strengths" value={strengths} onChange={e => setStrengths(e.target.value)} limit={FEEDBACK_TEXT_MAX} error={feedbackTextProblem(strengths)} rows={3}
          placeholder="Strong system-design thinking, clear communication, deep domain knowledge…"/>

        <Textarea label="Skills or experience gaps" value={gaps} onChange={e => setGaps(e.target.value)} limit={FEEDBACK_TEXT_MAX} error={feedbackTextProblem(gaps)} rows={3}
          placeholder="Be specific about gaps surfaced during the round."/>

        <Textarea label="Notes / quantified impact" value={impact} onChange={e => setImpact(e.target.value)} limit={FEEDBACK_TEXT_MAX} error={feedbackTextProblem(impact)} rows={2}
          hint="E.g. 'Led team of 5', 'Scaled system 10×'."/>

        {/* Recommendation */}
        <div>
          <div style={{ marginBottom: 10, fontWeight: 500, fontSize: 13 }}>
            Overall recommendation <span style={{ color: "var(--danger)" }}>*</span>
          </div>
          <div className="tsRec">
            {recOptions.map(o => (
              <button
                key={o.id}
                className={`tsRec-opt ${rec === o.id ? `tsRec-opt-active ${o.id}` : ""}`}
                onClick={() => setRec(o.id)}
              >
                {o.label}
                <div className="tsRec-opt-desc">{o.desc}</div>
              </button>
            ))}
          </div>
          {/* Say what is missing: the API refuses feedback without all four ratings,
              and the form used to answer only "Failed to submit feedback". */}
          {(unrated.length > 0 || !rec || tooLong.length > 0) && (
            <div className="small" style={{ color: "var(--muted)", marginTop: 6 }}>
              To submit: {[
                unrated.length > 0 && `rate ${unrated.map(q => q.label).join(", ")}`,
                !rec && "select a recommendation",
                tooLong.length > 0 && `shorten ${tooLong.map((t) => t.label).join(", ")}`,
              ].filter(Boolean).join("; ")}.
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

export { InterviewConduct, FeedbackForm, Stars };
export default InterviewConduct;
