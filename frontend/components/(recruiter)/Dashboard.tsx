"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Card, Button, Badge, Avatar, AIPill, ScorePill } from "@/components/ui";
import { useFunnel, useTimeToHire, useAnalyticsSummary, useActivity } from "@/hooks/queries/useAnalytics";
import { useInterviews } from "@/hooks/queries/useInterviews";
import { useCandidates } from "@/hooks/queries/useCandidates";
import { candidateDisplay } from "@/lib/candidate-display";
import { ResumeBatchModal } from "./ResumeBatchModal";
import { formatDateLong, formatDateTime, formatRelative, formatTime, joinPresent, localDayKey, localDayRange, plural } from "@/lib/utils";
import { useNow } from "@/hooks/useNow";
import { useAuth } from "@/context/AuthContext";
import { STRONG_SCORE, strongUnreviewedInsight, avgDaysToHire, stageBreakdown, monthLabel, type StageRow } from "@/lib/insights";
import { activityEvent, stageLabel } from "@/lib/stages";
import { interviewStatusLabel } from "@/lib/job-labels";

// Dashboard screen
function Dashboard() {
  const router = useRouter();
  const [showUpload, setShowUpload] = React.useState(false);
  // The browser's date, after mount: the server's is UTC, and near midnight they differed (SYN-062).
  const now = useNow();
  const today = now ? formatDateLong(now) : "";

  const { data: summaryData } = useAnalyticsSummary();
  const { data: funnelData } = useFunnel();
  const { data: trendData } = useTimeToHire();
  const { data: activityData } = useActivity();
  // "Today" is the viewer's day; the API filters by the two instants (SYN-010).
  // Keyed on the date shown in the header, so a tab left open past midnight moves on with it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const day = React.useMemo(() => localDayRange(), [today]);
  const { data: interviewsData } = useInterviews({ ...day, limit: "100" });
  const { data: candidatesData } = useCandidates();
  const { user } = useAuth();

  // Every figure is the API's, with the meaning its label states; "—" until it
  // is in. There is no history to compare with, so no trend and no sparkline.
  const firstName = user?.name?.trim().split(/\s+/)[0];
  const interviewsToday = interviewsData?.pagination?.total;
  const newCandidates = funnelData ? (funnelData.find(f => f.status === "new")?.count ?? 0) : undefined;

  // The funnel and time-to-hire are all-time figures; nothing here is per period (SYN-012).
  const funnelTotal = funnelData?.reduce((sum, f) => sum + f.count, 0);
  const daysToHire = avgDaysToHire(summaryData);
  const todaysInterviews = [...(interviewsData?.items ?? [])].sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));

  const stats = [
    { label: "Active jobs", value: summaryData?.active_jobs ?? '—', icon: <Icon.Briefcase size={16}/>, sub: "open now" },
    { label: "New candidates", value: newCandidates ?? '—', icon: <Icon.Users size={16}/>, sub: "in the New stage" },
    { label: "Interviews today", value: interviewsToday ?? '—', icon: <Icon.Calendar size={16}/>, sub: "scheduled for today" },
    { label: "Hired", value: summaryData?.total_hired ?? '—', icon: <Icon.Award size={16}/>, sub: "all time" },
  ];

  return (
    <div className="tsPage">
      <div className="tsPage-head">
        <div className="tsPage-headMain">
          {/* No "back": nothing records an earlier visit, and a new account lands here first (SYN-103). */}
          <div className="h1">{firstName ? `Welcome, ${firstName}` : "Welcome"}</div>
          <div className="small" style={{ color: "var(--muted)" }}>
            {today}
            {today && interviewsToday !== undefined && newCandidates !== undefined && (
              // The company's interviews today, not the viewer's own — so the sentence does not address the viewer (SYN-085).
              <> · <b style={{ color: "var(--text)" }}>{plural(interviewsToday, "interview")}</b> today and <b style={{ color: "var(--text)" }}>{plural(newCandidates, "new candidate")}</b> to review.</>
            )}
          </div>
        </div>
        <div className="tsPage-actions">
          <Button variant="secondary" icon={<Icon.Upload size={15}/>} onClick={() => setShowUpload(true)}>Upload resumes</Button>
          <Button variant="primary" icon={<Icon.Plus size={15}/>} onClick={() => router.push("/jobs/new")}>Create job</Button>
        </div>
      </div>

      {/* Stats */}
      <div className="tsGrid tsGrid-4" style={{ marginBottom: 20 }}>
        {stats.map(s => <StatCard key={s.label} {...s}/>)}
      </div>

      {/* Two-column grid */}
      <div className="tsDashGrid">
        {/* Left col */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          {/* AI Insights */}
          <AIInsightsCard/>

          {/* Candidates by stage */}
          <Card padded={false}>
            <div className="tsCardHead">
              <div>
                <div className="h3">Candidates by stage</div>
                <div className="small">Where each candidate is now{funnelTotal !== undefined && ` · share of all ${plural(funnelTotal, "candidate")}`}</div>
              </div>
            </div>
            <div style={{ padding: "0 24px 24px" }}>
              {/* Nothing while loading: "No candidates yet" is a statement, and must be true. */}
              {funnelData && <FunnelChart data={stageBreakdown(funnelData)}/>}
            </div>
          </Card>

          {/* Recent activity */}
          <Card padded={false}>
            <div className="tsCardHead">
              <div className="h3">Recent activity</div>
            </div>
            <div className="tsTimeline">
              {/* Each row is one action from the audit log; activityEvent() words it (SYN-056). */}
              {(activityData ?? []).map(a => {
                const event = activityEvent({ ...a, candidateName: a.candidateName === null ? null : candidateDisplay({ name: a.candidateName }).name });
                return <ActivityRow key={a.id} a={{ ...event, target: a.jobTitle, time: a.createdAt }}/>;
              })}
              {activityData && activityData.length === 0 && (
                <div className="small" style={{ color: "var(--muted)", padding: "8px 24px 20px" }}>No activity yet.</div>
              )}
            </div>
          </Card>
        </div>

        {/* Right col */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          {/* Time-to-hire */}
          <Card padded={false}>
            <div className="tsCardHead">
              <div>
                <div className="h3">Time-to-hire</div>
                <div className="small">Average days from resume upload to hire, all time</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <span className="mono" style={{ fontSize: 22, fontWeight: 600 }}>{daysToHire ?? "—"}</span>
                {daysToHire !== null && <span style={{ color: "var(--muted)", fontSize: 12, marginLeft: 4 }}>{daysToHire === 1 ? "day" : "days"}</span>}
              </div>
            </div>
            <div style={{ padding: "0 24px 24px" }}>
              {trendData && <LineChart data={trendData.map(t => ({ month: t.month, days: t.avg_days }))}/>}
            </div>
          </Card>

          {/* Today's interviews */}
          <Card padded={false}>
            <div className="tsCardHead">
              <div className="h3">Today’s interviews</div>
              {interviewsToday !== undefined && interviewsToday > 0 && <Badge variant="warning">{interviewsToday} today</Badge>}
            </div>
            <div style={{ padding: "0 24px 20px", display: "flex", flexDirection: "column", gap: 10 }}>
              {interviewsData && todaysInterviews.length === 0 && (
                <div className="small" style={{ color: "var(--muted)", padding: "8px 0" }}>No interviews today.</div>
              )}
              {todaysInterviews.slice(0, 5).map(iv => (
                <div key={iv.id} className="tsCandRow" style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }} onClick={() => router.push(`/interviews/${iv.id}`)}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500 }}>{formatTime(iv.scheduled_at)} · {candidateDisplay({ name: iv.candidate_name }).name}</div>
                    <div style={{ fontSize: 12, color: "var(--muted)" }}>{joinPresent([iv.job_title, interviewStatusLabel(iv.status)])}</div>
                  </div>
                </div>
              ))}
              {todaysInterviews.length > 5 && (
                <button className="tsLink small" style={{ alignSelf: "flex-start" }} onClick={() => router.push(`/interviews?from=${localDayKey()}&to=${localDayKey()}`)}>and {(interviewsToday ?? todaysInterviews.length) - 5} more →</button>
              )}
            </div>
          </Card>

          {/* Top candidates */}
          <Card padded={false}>
            <div className="tsCardHead">
              {/* The highest scores of every candidate, whenever they were added: the list has no "this week" (SYN-085). */}
              <div>
                <div className="h3">Top candidates</div>
                <div className="small">Highest scores, all time</div>
              </div>
              <button className="tsBtn tsBtn-ghost tsBtn-sm" onClick={() => router.push("/candidates")}>See all <Icon.ArrowRight size={13}/></button>
            </div>
            <div style={{ padding: "0 24px 20px", display: "flex", flexDirection: "column", gap: 4 }}>
              {/* "Top" means scored: a resume still in the queue has nothing to rank. */}
              {(candidatesData?.items ?? []).map(c => ({ ...c, shown: candidateDisplay(c) })).filter(c => c.shown.score != null).slice(0, 5).map(c => (
                <div key={c.id} className="tsCandRow" onClick={() => router.push(`/candidates/${c.id}`)}>
                  <Avatar name={c.shown.name} size={28}/>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 13.5 }}>{c.shown.name}</div>
                    <div className="small" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{joinPresent([c.job_title, stageLabel(c.status)])}</div>
                  </div>
                  <ScorePill score={c.shown.score}/>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
      {showUpload && <ResumeBatchModal onClose={() => setShowUpload(false)}/>}
    </div>
  );
};
const StatCard = ({ label, value, icon, sub }: { label: string; value: React.ReactNode; icon: React.ReactNode; sub: string }) => (
  <div className="tsStatCard">
    <div className="tsStatCard-head">
      <div className="tsStatCard-icon">{icon}</div>
    </div>
    <div className="tsStatCard-value">{value}</div>
    <div className="tsStatCard-foot">
      <div>
        <div className="tsStatCard-label">{label}</div>
        <div className="small" style={{ color: "var(--muted)" }}>{sub}</div>
      </div>
    </div>
  </div>
);

// ----- AI Insights card -----
// One statement the data supports: strong scores still waiting in New. Not
// shown when there is none, or while it is unknown — the card used to name
// three invented people for every account (SYN-011).
const AIInsightsCard = () => {
  const router = useRouter();
  const { data, isError } = useCandidates({ status: "new", min_score: String(STRONG_SCORE), limit: "3" });
  // A failed refresh keeps the old data in the cache; a count that may be stale is not shown.
  const insight = isError ? null : strongUnreviewedInsight(data?.pagination?.total, data?.items ?? []);
  if (!insight) return null;
  return (
  <div className="tsCard ai-border" style={{ position: "relative", overflow: "hidden" }}>
    <div style={{ position: "absolute", inset: 0, background: "radial-gradient(400px 200px at 0% 0%, rgba(168,85,247,0.18), transparent 60%), radial-gradient(400px 200px at 100% 100%, rgba(59,130,246,0.12), transparent 60%)", pointerEvents: "none" }}/>
    <div style={{ padding: 24, position: "relative" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 14 }}>
        <AIPill>AI Insights</AIPill>
      </div>
      <div style={{ fontSize: 17, fontWeight: 500, marginBottom: 4 }}>
        <span className="ai-text">{insight.count}</span> {insight.rest}
      </div>
      {insight.detail && (
        <div className="small" style={{ color: "var(--text-2)", maxWidth: 520 }}>{insight.detail}</div>
      )}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 18 }}>
        <Button variant="ai" icon={<Icon.Sparkles size={14}/>} onClick={() => router.push("/candidates")}>Review candidates</Button>
      </div>
    </div>
  </div>
); };

// ----- Funnel chart -----
// Where candidates are now: one bar per stage, in pipeline order, with its share
// of all candidates. `data` is `stageBreakdown()`'s rows. It is not a funnel of
// conversions — nothing records the stages a candidate passed through (SYN-075).
const FunnelChart = ({ data, empty = "No candidates yet" }: { data: StageRow[]; empty?: string }) => {
  if (!data || data.length === 0) return <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>{empty}</div>;
  return (
    <div className="tsFunnel">
      {data.map((d) => (
        <div key={d.status}>
        <div className="tsFunnel-row">
          <div className="tsFunnel-label">
            <span>{d.label}</span>
            <span className="mono small" style={{ color: "var(--muted)" }}>{d.count.toLocaleString()}</span>
          </div>
          <div className="tsFunnel-bar">
            <div className="tsFunnel-fill" style={{ width: `${d.width}%`, background: "linear-gradient(90deg, color-mix(in srgb, var(--primary) 67%, transparent), var(--primary))" }}/>
          </div>
          {/* Beside the bar, not on it: a figure on the track is unreadable where the fill ends under it. */}
          <span className="tsFunnel-pct mono">{d.share}</span>
        </div>
        {d.note && <div className="small" style={{ color: "var(--muted)", marginTop: 3 }}>{d.note}</div>}
        </div>
      ))}
    </div>
  );
};

// ----- Line chart -----
const LineChart = ({ data, color = "#6366F1" }: any) => {
  if (!data || data.length === 0) return <div style={{ padding: '32px 0', textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>No trend data yet</div>;
  const w = 480, h = 140;
  // `data` runs oldest to newest; the marker below is on the newest month. One
  // month of hires is one point in the middle, not "no data" (SYN-075).
  // 30px of room on each side keeps the first and the last label inside the chart.
  const xs = data.map((_, i) => data.length === 1 ? w / 2 : (i / (data.length - 1)) * (w - 60) + 30);
  // More than six months: name every second one, counting back from the newest, so labels do not run into each other.
  const labelled = (i: number) => data.length <= 6 || (data.length - 1 - i) % 2 === 0;
  const max = Math.max(...data.map(d => d.days)) + 4;
  const min = Math.min(...data.map(d => d.days)) - 4;
  const ys = data.map(d => h - 30 - ((d.days - min) / (max - min)) * (h - 50));
  const pts = data.map((d, i) => `${xs[i]},${ys[i]}`).join(" ");
  const area = `${xs[0]},${h - 22} ${pts} ${xs[xs.length-1]},${h - 22}`;
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} className="tsLine" preserveAspectRatio="none" role="img"
      aria-label={`Average days to hire by month: ${data.map(d => `${monthLabel(d.month)} ${d.days}`).join(", ")}`}>
      <defs>
        <linearGradient id="lineFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28"/>
          <stop offset="100%" stopColor={color} stopOpacity="0"/>
        </linearGradient>
      </defs>
      {/* Grid */}
      {[0, 1, 2, 3].map(i => (
        <line key={i} x1="20" x2={w - 10} y1={(h - 30) - i * 25} y2={(h - 30) - i * 25} stroke="var(--border)" strokeDasharray="3 3" opacity="0.5"/>
      ))}
      <polygon points={area} fill="url(#lineFill)"/>
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
      {data.map((d, i) => (
        <g key={i}>
          <circle cx={xs[i]} cy={ys[i]} r="4" fill="var(--bg-2)" stroke={color} strokeWidth="2"/>
          {labelled(i) && <text x={xs[i]} y={h - 8} textAnchor="middle" fill="var(--muted)" fontSize="10.5" fontFamily="var(--font-mono)">{monthLabel(d.month)}</text>}
        </g>
      ))}
      <circle cx={xs[xs.length-1]} cy={ys[ys.length-1]} r="6" fill={color} opacity="0.3">
        <animate attributeName="r" values="6;10;6" dur="2s" repeatCount="indefinite"/>
        <animate attributeName="opacity" values="0.3;0;0.3" dur="2s" repeatCount="indefinite"/>
      </circle>
      <circle cx={xs[xs.length-1]} cy={ys[ys.length-1]} r="4" fill={color}/>
    </svg>
  );
};

// ----- Activity row -----
const ActivityRow = ({ a }: any) => {
  const icon = a.type === "ai" ? <Icon.Sparkles size={12}/>
    : a.type === "screen" ? <Icon.Filter size={12}/>
    : a.type === "interview" ? <Icon.Video size={12}/>
    : a.type === "move" ? <Icon.ArrowRight size={12}/>
    : a.type === "offer" ? <Icon.Award size={12}/>
    : <Icon.X size={12}/>;
  const tone = a.type === "ai" ? "ai" : a.type === "offer" ? "success" : a.type === "reject" ? "danger" : "neutral";
  return (
    <div className="tsTimeline-row">
      <div className={`tsTimeline-dot tsTimeline-dot-${tone}`}>{icon}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13 }}>
          <b>{a.who}</b> <span style={{ color: "var(--text-2)" }}>{a.action}</span> {a.target && <Badge variant={tone === "ai" ? "ai" : "primary"}>{a.target}</Badge>}
        </div>
        {/* `time` is an instant; the feed shows how long ago, the tooltip the exact time. No time, no line. */}
        {a.time && <div className="small" style={{ color: "var(--muted)", marginTop: 1 }} title={formatDateTime(a.time)}>{formatRelative(a.time)}</div>}
      </div>
    </div>
  );
};




export { Dashboard, StatCard, AIInsightsCard, FunnelChart, LineChart, ActivityRow };
export default Dashboard;
