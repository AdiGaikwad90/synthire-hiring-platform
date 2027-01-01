"use client";
import * as React from "react";
import { Icon } from "@/lib/icons";
import { Modal, Button, Badge, Input, Textarea, useToast, Select } from "@/components/ui";
import { useInterviewTypes } from "@/hooks/queries/useSettings";
import { useScheduleInterview } from "@/hooks/queries/useInterviews";
import { useTeam } from "@/hooks/queries/useTeam";
import { useJob } from "@/hooks/queries/useJobs";
import { apiErrorMessage } from "@/lib/api";
import { monthName } from "@/lib/utils";
import { roundPickerState } from "@/lib/rounds";
import Link from "next/link";
import { browserTimeZone, formatInZone, missingPick, pickedInstant, preferredZone, sameZone, timeZoneOptions, wallTimeIn } from "@/lib/timezones";
import { candidateDisplay, UNKNOWN_CANDIDATE } from "@/lib/candidate-display";
import { INVITATION_MESSAGE_MAX, standardInvitationMessage } from "@/lib/invitation";

interface ScheduleModalProps {
  c?: { name: string; email: string | null; id?: string; job_id?: string };
  candidateId?: string;
  jobId?: string;
  onClose: () => void;
}

export function ScheduleModal({ c, candidateId, jobId, onClose }: ScheduleModalProps) {
  const toast = useToast();
  const roundsQuery = useInterviewTypes();
  const interviewTypes = roundsQuery.data ?? [];
  const rounds = roundPickerState({ isPending: roundsQuery.isPending, isError: roundsQuery.isError, rounds: roundsQuery.data });
  const { mutate: scheduleInterview, isPending: scheduling } = useScheduleInterview();
  // Set in the click itself: isPending arrives a render later, after a second click (SYN-111).
  const sending = React.useRef(false);

  const actualCandidateId = candidateId ?? c?.id ?? '';
  const actualJobId = jobId ?? c?.job_id ?? '';
  const { data: job } = useJob(actualJobId);
  const jobTitle = job?.title ?? '';

  // A resume that gave no name is stored under a placeholder — never print it.
  const knownName = candidateDisplay(c).name;
  const displayName = knownName === UNKNOWN_CANDIDATE ? 'the candidate' : knownName;

  // Default to the viewer's own zone — it used to be hard-coded to Pacific.
  // preferredZone: Chrome reports India as "Asia/Calcutta"; match the listed "Asia/Kolkata".
  const viewerZone = React.useMemo(() => preferredZone(browserTimeZone()), []);
  // No day and no hour are chosen when the form opens: a filled-in 2 PM let one
  // untouched click book an interview and email the candidate (SYN-109).
  const openedOn = React.useMemo(() => wallTimeIn(new Date(), viewerZone), [viewerZone]);
  const [round, setRound] = React.useState('');
  const [interviewerEmail, setInterviewerEmail] = React.useState('');
  const [calYear, setCalYear] = React.useState(openedOn.year);
  const [calMonth, setCalMonth] = React.useState(openedOn.month); // 1-based
  const [date, setDate] = React.useState<number | null>(null);
  const [hour, setHour] = React.useState<number | null>(null);
  const [minute, setMinute] = React.useState(0);
  const [tz, setTz] = React.useState(viewerZone);
  const [link, setLink] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [showPreview, setShowPreview] = React.useState(false);
  const [candidateEmail, setCandidateEmail] = React.useState(c?.email ?? '');
  // SYN-009: wording only, and what this box holds is what is sent. It used to
  // be a whole email rebuilt on every field change (wiping edits) and never sent.
  const [message, setMessage] = React.useState(() => standardInvitationMessage(c?.name));
  const [previewTab, setPreviewTab] = React.useState<'candidate' | 'interviewer'>('candidate');
  // Known only once the team is loaded; until then nothing claims an invitation will be sent.
  const { data: team } = useTeam();
  const interviewerAddress = interviewerEmail.trim().toLowerCase();
  const invitesInterviewer = !!team && interviewerAddress.includes('@') && !team.members.some(m => m.email === interviewerAddress);

  const selRound = interviewTypes.find(r => r.id === round);
  const daysInMonth = new Date(calYear, calMonth, 0).getDate();
  const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);
  const firstDow = new Date(calYear, calMonth - 1, 1).getDay();

  // SYN-002: the picked wall time is read IN THE PICKED ZONE. It used to be
  // `new Date(y, m, d, h, mi)`, i.e. the browser's zone, with the picker ignored.
  const instant = React.useMemo(
    () => pickedInstant({ year: calYear, month: calMonth, day: date, hour, minute }, tz),
    [calYear, calMonth, date, hour, minute, tz],
  );
  // SYN-027: no past days, and no time today that has already gone by — judged
  // in the picked zone, where "today" may differ from the viewer's.
  const todayInZone = wallTimeIn(new Date(), tz);
  const monthIndex = (y: number, m: number) => y * 12 + m;
  const viewingPastMonth = monthIndex(calYear, calMonth) < monthIndex(todayInZone.year, todayInZone.month);
  const viewingCurrentMonth = monthIndex(calYear, calMonth) === monthIndex(todayInZone.year, todayInZone.month);
  const disabledDays = new Set<number>(
    viewingPastMonth ? days : viewingCurrentMonth ? days.filter((d) => d < todayInZone.day) : [],
  );
  // No instant until a day and an hour are picked (SYN-109).
  const isPast = !!instant && instant.getTime() <= Date.now();
  // Why "Schedule" is off, in words: shown under the time boxes and beside the
  // button, which is out of view of step 3 from step 4 on (SYN-164).
  const pastText = `That time has already passed${!sameZone(tz, viewerZone) ? ` in ${tz}` : ''}. Pick a later day or time.`;
  const blocker = !instant ? (missingPick(date, hour) ?? 'Pick a day and an hour.') : isPast ? pastText : null;
  const zoneOptions = React.useMemo(() => timeZoneOptions(viewerZone), [viewerZone]);

  return (
    <Modal
      open
      onClose={onClose}
      side
      width={460}
      title="Schedule interview"
      subtitle={<>Round, interviewers, and time for <b style={{ color: "var(--text)" }}>{displayName}</b></>}
      footer={
        <>
          {blocker && (
            <span
              id="schedule-blocker"
              className="small"
              // Two lines are 34 px, the height of the buttons: the footer keeps its height when the text wraps.
              style={{ flex: 1, minWidth: 0, alignSelf: "center", lineHeight: "17px", color: isPast ? "var(--danger)" : "var(--muted)" }}
            >
              {blocker}
            </span>
          )}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            icon={<Icon.Send size={13} />}
            disabled={!instant || isPast || scheduling}
            aria-describedby={blocker ? "schedule-blocker" : undefined}
            onClick={() => {
              // Re-check at click time: the form may have sat open past the slot.
              if (!instant || instant.getTime() <= Date.now()) {
                toast({ message: 'That time has already passed — pick a later one.', variant: 'error' });
                return;
              }
              if (sending.current) return;
              sending.current = true;
              scheduleInterview({
                candidate_id: actualCandidateId,
                job_id: actualJobId,
                interviewer_email: interviewerEmail || undefined,
                interview_type_id: round || undefined,
                scheduled_at: instant.toISOString(),
                timezone: tz,
                duration_minutes: selRound?.duration_minutes ?? 60,
                video_link: link || undefined,
                meeting_notes: notes || undefined,
                candidate_email_override: candidateEmail.trim() || undefined,
                candidate_message: message.trim() || undefined,
              }, {
                onSuccess: () => {
                  toast({ message: `Interview scheduled with ${displayName}.` });
                  onClose();
                },
                onError: (err) => {
                  sending.current = false;
                  toast({ message: apiErrorMessage(err, 'Failed to schedule interview'), variant: 'error' });
                },
              });
            }}
          >
            Schedule
          </Button>
        </>
      }
    >
      <div className="tsSched">
        <div className="tsSched-step">
          <div className="tsSched-stepHead">
            <span className="tsSched-stepNum">1</span>
            <span>Which round?</span>
          </div>
          {/* The step always says where it stands: no rounds set up used to be an empty space (SYN-028).
              A round is optional — the interview is scheduled without one, for 60 minutes. */}
          {rounds === "loading" && (
            <div className="small" style={{ color: "var(--muted)" }}>Loading your interview rounds…</div>
          )}
          {rounds === "error" && (
            <div className="small" role="alert" style={{ color: "var(--text-2)" }}>
              Your interview rounds could not be loaded. You can schedule without a round (60 minutes), or{" "}
              <button className="tsLink" onClick={() => roundsQuery.refetch()}>try again</button>.
            </div>
          )}
          {rounds === "empty" && (
            <div className="small" style={{ color: "var(--text-2)", lineHeight: 1.6 }}>
              No interview rounds are set up yet. This interview will be scheduled without a round, for 60 minutes.
              {" "}To add rounds, go to{" "}
              {/* /settings opens on Interview rounds. In a new tab, so that what is typed here stays;
                  the rounds are loaded again when this tab is looked at again. */}
              <Link href="/settings" target="_blank" rel="noopener" className="tsLink">Settings → Interview rounds</Link> (opens in a new tab).
            </div>
          )}
          <div className="tsSched-rounds">
            {/* A round is optional: a second click on the picked one takes it back. Numbered by place in
                the list — the stored position can repeat or skip after a round is removed. */}
            {interviewTypes.map((r, i) => (
              <button key={r.id} className={`tsSched-round ${round === r.id ? "active" : ""}`} aria-pressed={round === r.id}
                onClick={() => setRound(round === r.id ? '' : r.id)}>
                <div className="tsSched-roundIcon">{i + 1}</div>
                <div style={{ flex: 1, textAlign: "left" }}>
                  <div style={{ fontWeight: 500, fontSize: 13 }}>{r.name}</div>
                  <div className="small" style={{ color: "var(--muted)" }}>{r.duration_minutes} min</div>
                </div>
                {r.required ? <Badge variant="primary">Required</Badge> : <Badge variant="neutral">Optional</Badge>}
              </button>
            ))}
          </div>
          {rounds === "ready" && !selRound && (
            <div className="small" style={{ marginTop: 10, color: "var(--muted)" }}>Optional — with no round picked, the interview is scheduled for 60 minutes.</div>
          )}
          {selRound && (
            <div className="small" style={{ marginTop: 10, color: "var(--text-2)", padding: "8px 12px", background: "var(--surface-2)", borderRadius: 8, borderLeft: "2px solid var(--primary)" }}>
              {selRound.description}
            </div>
          )}
        </div>

        <div className="tsSched-step">
          <div className="tsSched-stepHead">
            <span className="tsSched-stepNum">2</span>
            <span>Who will interview?</span>
            {interviewerEmail && <Badge variant="primary">1 selected</Badge>}
          </div>
          <Input
            label="Interviewer email"
            value={interviewerEmail}
            onChange={(e) => setInterviewerEmail(e.target.value)}
            placeholder="e.g. john.smith@company.com"
          />
          <div className="small" style={{ color: "var(--muted)", marginTop: 4 }}>
            {invitesInterviewer
              ? <>Not on your team yet. They get an invitation to join, and this interview is theirs once they accept.</>
              : <>A team member gets the interview by email. Anyone else is invited to join your team.</>}
          </div>
        </div>

        <div className="tsSched-step">
          <div className="tsSched-stepHead">
            <span className="tsSched-stepNum">3</span>
            <span>Date & time</span>
          </div>

          <div className="tsCal">
            <div className="tsCal-head">
              <button className="tsIconBtn" aria-label="Previous month" disabled={viewingPastMonth || viewingCurrentMonth} onClick={() => {
                if (calMonth === 1) { setCalYear(y => y - 1); setCalMonth(12); } else { setCalMonth(m => m - 1); }
                setDate(null);
              }}><Icon.ChevronLeft size={14} /></button>
              <div style={{ fontSize: 13, fontWeight: 500 }}>
                {monthName(calMonth)} {calYear}
              </div>
              <button className="tsIconBtn" aria-label="Next month" onClick={() => {
                if (calMonth === 12) { setCalYear(y => y + 1); setCalMonth(1); } else { setCalMonth(m => m + 1); }
                setDate(null);
              }}><Icon.ChevronRight size={14} /></button>
            </div>
            <div className="tsCal-dow">
              {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <div key={i}>{d}</div>)}
            </div>
            <div className="tsCal-grid">
              {[...Array(firstDow).fill(null), ...days].map((d, i) =>
                d == null ? (
                  <div key={i} />
                ) : (
                  <button
                    key={i}
                    className={`tsCal-day ${date === d ? "active" : ""} ${disabledDays.has(d as number) ? "disabled" : "available"}`}
                    disabled={disabledDays.has(d as number)}
                    onClick={() => setDate(d as number)}
                  >
                    {d}
                  </button>
                )
              )}
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.4fr", gap: 8, marginTop: 12 }}>
            <Select
              value={hour == null ? '' : String(hour)}
              onChange={e => setHour(+e.target.value)}
              placeholder="Pick hour"
              aria-label="Hour"
              options={Array.from({ length: 10 }, (_, i) => i + 9).map(h => ({
                value: String(h),
                label: `${h % 12 || 12}${h >= 12 ? ' PM' : ' AM'}`,
              }))}
            />
            <Select
              value={String(minute)}
              onChange={e => setMinute(+e.target.value)}
              aria-label="Minute"
              options={[0, 15, 30, 45].map(m => ({
                value: String(m),
                label: `:${String(m).padStart(2, '0')}`,
              }))}
            />
            <Select
              value={tz}
              onChange={e => setTz(e.target.value)}
              aria-label="Time zone"
              options={zoneOptions}
            />
          </div>
          {!instant ? (
            <div className="small" style={{ color: "var(--muted)", marginTop: 8 }}>
              {blocker}
            </div>
          ) : isPast ? (
            <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 8 }}>
              {pastText}
            </div>
          ) : (
            <div className="small" style={{ color: "var(--muted)", marginTop: 8, display: "grid", gap: 2 }}>
              <span>Interview: <b style={{ color: "var(--text-2)" }}>{formatInZone(instant, tz)}</b></span>
              {!sameZone(tz, viewerZone) && <span>Your time: {formatInZone(instant, viewerZone)}</span>}
            </div>
          )}
        </div>

        <div className="tsSched-step">
          <div className="tsSched-stepHead">
            <span className="tsSched-stepNum">4</span>
            <span>Meeting details</span>
          </div>
          <Input
            label="Video link"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            icon={<Icon.LinkIcon size={14} />}
            hint="An https:// link from Zoom, Google Meet or any video platform"
          />
          <div style={{ height: 12 }} />
          <Textarea
            label="Notes for interviewer"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="E.g., Focus on system design at scale. Ask about her gRPC migration."
            maxLength={500}
            hint="Shown to the interviewer on their interview page, and in their email when one is sent. The candidate never sees it."
          />
        </div>

        <button className="tsSched-preview" onClick={() => setShowPreview((p) => !p)}>
          <Icon.Mail size={14} />
          <span>Review interview invitation email</span>
          <Icon.ChevronDown
            size={14}
            style={{ transform: showPreview ? "rotate(180deg)" : "", transition: "transform 0.18s", marginLeft: "auto" }}
          />
        </button>
        {showPreview && (
          <div className="tsEmailPreview">
            {/* Tabs */}
            <div style={{ display: "flex", gap: 4, marginBottom: 12 }}>
              <button
                className={`tsTab ${previewTab === 'candidate' ? 'active' : ''}`}
                onClick={() => setPreviewTab('candidate')}
              >
                Candidate
              </button>
              <button
                className={`tsTab ${previewTab === 'interviewer' ? 'active' : ''}`}
                onClick={() => setPreviewTab('interviewer')}
              >
                Interviewer
              </button>
            </div>

            {previewTab === 'candidate' && (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                  <span className="small" style={{ color: "var(--text)", fontWeight: 600, whiteSpace: "nowrap" }}>To:</span>
                  <Input
                    value={candidateEmail}
                    onChange={(e) => setCandidateEmail(e.target.value)}
                    placeholder="candidate@email.com"
                    aria-label="Candidate email"
                  />
                </div>
                {/* An empty box does not mean "no email": the API falls back to the address on file. */}
                {!candidateEmail.trim() && (
                  <div className="small" role="status" style={{ color: "var(--warning)", marginBottom: 8 }}>
                    {c?.email
                      ? `Left empty — the invitation goes to ${c.email}, the address from the resume.`
                      : 'No email address — the candidate will not be emailed.'}
                  </div>
                )}
                <div className="small" style={{ color: "var(--muted)", marginBottom: 12 }}>
                  <b style={{ color: "var(--text)" }}>Subject:</b> Interview Confirmed — {jobTitle || '…'}
                </div>
                <Textarea
                  label="Message"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={8}
                  maxLength={INVITATION_MESSAGE_MAX}
                  hint="Leave empty to send the standard message."
                />
                <div className="small" style={{ color: "var(--muted)", margin: "12px 0 6px" }}>
                  Added below your message:
                </div>
                <dl className="small" style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px", margin: 0, color: "var(--text-2)" }}>
                  <dt style={{ color: "var(--muted)" }}>Role</dt>
                  <dd style={{ margin: 0 }}>{jobTitle || '—'}</dd>
                  <dt style={{ color: "var(--muted)" }}>Date &amp; time</dt>
                  <dd style={{ margin: 0 }}>{instant ? formatInZone(instant, tz) : '—'}</dd>
                  <dt style={{ color: "var(--muted)" }}>Duration</dt>
                  <dd style={{ margin: 0 }}>{selRound?.duration_minutes ?? 60} minutes</dd>
                  {link.trim() && (
                    <>
                      <dt style={{ color: "var(--muted)" }}>Video link</dt>
                      <dd style={{ margin: 0, overflowWrap: "anywhere" }}>{link.trim()}</dd>
                    </>
                  )}
                </dl>
                <div className="small" style={{ color: "var(--muted)", marginTop: 12 }}>
                  Your company name is added too. The reminder sent a day before uses standard wording.
                </div>
              </>
            )}

            {previewTab === 'interviewer' && (
              <>
                <div className="small" style={{ color: "var(--muted)", marginBottom: 8 }}>
                  <b style={{ color: "var(--text)" }}>To:</b>{" "}
                  <span style={{ color: interviewerEmail ? "var(--text-2)" : "var(--muted)" }}>
                    {interviewerEmail || '(not set)'}
                  </span>
                </div>
                {/* Shows the email that will be sent: a non-member gets the invitation (it carries the interview's facts and the notes), not the interview email. */}
                {invitesInterviewer ? (
                  <div className="small" style={{ color: "var(--muted)", lineHeight: 1.6 }}>
                    <b style={{ color: "var(--text)" }}>Subject:</b> an invitation to join your team on Synthire.
                    <br/>This address is not on your team yet, so it gets an invitation to join, with the details of the interview and your notes. The interview appears in their list once they accept.
                  </div>
                ) : (
                  <>
                    <div className="small" style={{ color: "var(--muted)", marginBottom: 12 }}>
                      <b style={{ color: "var(--text)" }}>Subject:</b> Interview Scheduled: {displayName} for {jobTitle || '…'}
                    </div>
                    <div className="small" style={{ color: "var(--muted)", lineHeight: 1.6 }}>
                      They get a link to the interview, with the candidate’s profile, and submit their feedback there. They sign in with their own account.
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
