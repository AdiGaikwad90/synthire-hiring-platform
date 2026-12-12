"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Card, Button, Badge, Avatar } from "@/components/ui";
import { useAllInterviews } from "@/hooks/queries/useInterviews";
import { useAuth } from "@/context/AuthContext";
import { formatDate, formatDateLong, formatDateTime, formatTime, greeting, isLocalToday, joinPresent, plural } from "@/lib/utils";
import { useNow } from "@/hooks/useNow";
import { interviewStatusLabel } from "@/lib/job-labels";
import { meetingLink, openMeeting, MEETING_LINK_LABEL } from "@/lib/meeting-link";
import { ListLoadError } from "@/components/shared/ListLoadError";

// Interviewer Portal (minimalist)
const { useState: useS_iv } = React;

function Interviewer() {
  const router = useRouter();
  const { user } = useAuth();
  const [tab, setTab] = useS_iv("today");
  const firstName = user?.name?.trim().split(' ')[0] || 'there';
  // The viewer's clock, after mount (SYN-062): the greeting, the date and "today" are theirs, not UTC (SYN-065).
  const now = useNow();

  const { data: interviewsData, isError, refetch } = useAllInterviews();
  const allInterviews = interviewsData?.items ?? [];
  const todayInterviews = now ? allInterviews.filter(iv => isLocalToday(iv.scheduled_at, now)) : [];
  const upcoming = allInterviews.filter(iv => iv.scheduled_at > new Date().toISOString() && iv.status === 'scheduled');
  const pendingFeedback = allInterviews.filter(iv => iv.status === 'scheduled' && iv.scheduled_at < new Date().toISOString());
  const past = allInterviews.filter(iv => iv.status === 'completed');

  const stats = [
    { label: "Today", val: todayInterviews.length, sub: todayInterviews.length === 1 ? "interview" : "interviews" },
    { label: "Upcoming", val: upcoming.length, sub: upcoming.length === 1 ? "interview" : "interviews" },
    { label: "Completed", val: past.length, sub: "all time" },
    { label: "Pending", val: pendingFeedback.length, sub: "awaiting feedback" },
  ];

  // No counts until the list is in: "0 interviews today" beside a failed load would be false.
  if (!interviewsData || !now) return (
    <div className="tsIvr">
      <div className="tsIvr-head"><div><div className="h1">Your interviews</div></div></div>
      {isError
        ? <ListLoadError what="your interviews" onRetry={() => refetch()}/>
        : <div style={{ padding: 32, color: "var(--muted)" }}>Loading interviews...</div>}
    </div>
  );

  return (
    <div className="tsIvr">
      <div className="tsIvr-head">
        <div>
          <div className="h1">Your interviews</div>
          <div className="small" style={{ color: "var(--muted)" }}>{greeting(now)}, {firstName}. You have <b style={{ color: "var(--text)" }}>{plural(todayInterviews.length, "interview")}</b> today and <b style={{ color: "var(--text)" }}>{pendingFeedback.length}</b> awaiting feedback.</div>
        </div>
        <div className="tsIvr-cal">
          <Icon.Calendar size={14}/>
          <span>{formatDateLong(now)}</span>
        </div>
      </div>

      <div className="tsIvr-stats">
        {stats.map((s, i) => (
          <div key={s.label} className="tsIvr-stat">
            <div className="mono" style={{ fontSize: 32, fontWeight: 600, letterSpacing: "-0.02em" }}>{s.val}</div>
            <div className="small" style={{ color: "var(--muted)" }}>{s.label} <span style={{ opacity: 0.6 }}>· {s.sub}</span></div>
          </div>
        ))}
      </div>

      <div className="tsIvr-tabs">
        <div className="tsTabs">
          <button className={`tsTab ${tab === "today" ? "tsTab-active" : ""}`} onClick={() => setTab("today")}>Today <span className="tsTab-count">{todayInterviews.length}</span></button>
          <button className={`tsTab ${tab === "upcoming" ? "tsTab-active" : ""}`} onClick={() => setTab("upcoming")}>Upcoming <span className="tsTab-count">{upcoming.length}</span></button>
          <button className={`tsTab ${tab === "pending" ? "tsTab-active" : ""}`} onClick={() => setTab("pending")}>Pending feedback <span className="tsTab-count">{pendingFeedback.length}</span></button>
          <button className={`tsTab ${tab === "past" ? "tsTab-active" : ""}`} onClick={() => setTab("past")}>Past</button>
        </div>
      </div>

      {/* A failed refresh keeps the last list on screen, under the error. */}
      {isError && <ListLoadError what="your interviews" onRetry={() => refetch()}/>}

      {tab === "today" && (
        <div className="tsIvr-list">
          {!isError && todayInterviews.length === 0 && (
            <div style={{padding:32,textAlign:'center',color:'var(--muted)',fontSize:14}}>No interviews today.</div>
          )}
          {todayInterviews.map((iv, i) => (
            <Card key={iv.id} className="tsIvr-card tsIvr-cardLarge" style={{ animationDelay: `${i * 60}ms` }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: 14 }}>
                <Avatar name={iv.candidate_name ?? iv.candidate_id} size={56}/>
                <div style={{ flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
                    <span className="h3" style={{ fontWeight: 500 }}>{iv.candidate_name ?? 'Unknown'}</span>
                    <Badge variant="warning"><Icon.Clock size={11}/> {formatTime(iv.scheduled_at)}</Badge>
                  </div>
                  <div className="small" style={{ color: "var(--muted)", marginBottom: 12 }}>{joinPresent([iv.job_title, interviewStatusLabel(iv.status)])}</div>
                  <div className="tsIvr-meta">
                    {/* The time is in the badge above; here the day. */}
                    <span><Icon.Calendar size={12}/> {formatDate(iv.scheduled_at)}</span>
                    <span><Icon.Clock size={12}/> {iv.duration_minutes} min</span>
                  </div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 160 }}>
                  {meetingLink(iv.video_link) && <Button variant="primary" icon={<Icon.Video size={14}/>} onClick={() => openMeeting(iv.video_link)}>{MEETING_LINK_LABEL}</Button>}
                  <Button variant="secondary" icon={<Icon.FileText size={14}/>} onClick={() => router.push(`/interviews/${iv.id}`)}>Prep & conduct</Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
      {tab === "upcoming" && (
        <div className="tsIvr-list">
          {!isError && upcoming.length === 0 && (
            <div style={{padding:32,textAlign:'center',color:'var(--muted)',fontSize:14}}>No upcoming interviews.</div>
          )}
          {upcoming.map(iv => (
            <Card key={iv.id} className="tsIvr-card">
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <Avatar name={iv.candidate_name ?? iv.candidate_id} size={44}/>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 15, fontWeight: 500, marginBottom: 2 }}>{iv.candidate_name ?? 'Unknown'}</div>
                  <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([iv.job_title, interviewStatusLabel(iv.status)])}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div className="mono" style={{ fontSize: 13 }}>{formatDateTime(iv.scheduled_at)}</div>
                  <div className="small" style={{ color: "var(--muted)" }}>{iv.duration_minutes} min</div>
                </div>
                <Button variant="secondary" icon={<Icon.Eye size={13}/>} onClick={() => router.push(`/interviews/${iv.id}`)}>View</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {tab === "pending" && (
        <div className="tsIvr-list">
          {!isError && pendingFeedback.length === 0 && (
            <div style={{padding:32,textAlign:'center',color:'var(--muted)',fontSize:14}}>No pending feedback — you are all caught up.</div>
          )}
          {pendingFeedback.map(iv => (
            <Card key={iv.id} className="tsIvr-card">
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <Avatar name={iv.candidate_name ?? iv.candidate_id} size={44}/>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 15, fontWeight: 500, marginBottom: 2 }}>{iv.candidate_name ?? 'Unknown'}</div>
                  <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([iv.job_title, formatDate(iv.scheduled_at), formatTime(iv.scheduled_at), "awaiting feedback"])}</div>
                </div>
                <Badge variant="warning"><Icon.Clock size={11}/> Awaiting feedback</Badge>
                <Button variant="primary" icon={<Icon.Pencil size={13}/>} onClick={() => router.push(`/interviews/${iv.id}`)}>Complete feedback</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {tab === "past" && (
        <div className="tsIvr-list">
          {!isError && past.length === 0 && (
            <div style={{padding:32,textAlign:'center',color:'var(--muted)',fontSize:14}}>No past interviews yet.</div>
          )}
          {past.map(iv => (
            <Card key={iv.id} className="tsIvr-card">
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <Avatar name={iv.candidate_name ?? iv.candidate_id} size={44}/>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 15, fontWeight: 500, marginBottom: 2 }}>{iv.candidate_name ?? 'Unknown'}</div>
                  {/* A past interview can be from another year: the date carries it. */}
                  <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([iv.job_title, formatDate(iv.scheduled_at), formatTime(iv.scheduled_at)])}</div>
                </div>
                <Badge variant="success"><Icon.Check size={11} stroke={3}/> Completed</Badge>
                <Button variant="ghost" onClick={() => router.push(`/interviews/${iv.id}`)}>View feedback</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
};



export { Interviewer as InterviewerHome };
export default Interviewer;
