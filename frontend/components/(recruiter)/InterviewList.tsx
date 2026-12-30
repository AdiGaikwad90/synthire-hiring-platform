"use client";
import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Badge, Button, Card, Input } from "@/components/ui";
import { AssignInterviewer } from "@/components/shared/AssignInterviewer";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { useAllInterviews } from "@/hooks/queries/useInterviews";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { useNow } from "@/hooks/useNow";
import { interviewerLabel } from "@/lib/interviewer";
import { interviewStatusLabel } from "@/lib/job-labels";
import { formatDate, formatTime, joinPresent, localDaysRange, plural } from "@/lib/utils";

/**
 * /interviews for a recruiter or an admin (SYN-055): every interview in the
 * company, newest first, with its candidate, job, interviewer and status, and
 * filtered by the days picked (both included). The interviewer's own screen,
 * `InterviewerHome`, used to be shown here: "Your interviews", and no
 * interviewer column.
 */
export function InterviewList() {
  const router = useRouter();
  const { user } = useAuth();
  const now = useNow();
  // The days can come from the address: the dashboard links to today's (SYN-102).
  // One that is not a real day is dropped, so the fields and "Clear dates" agree.
  const params = useSearchParams();
  const urlDay = (k: string) => { const v = params.get(k) ?? ""; return localDaysRange(v, "").from ? v : ""; };
  const [fromDay, setFromDay] = React.useState(() => urlDay("from"));
  const [toDay, setToDay] = React.useState(() => urlDay("to"));
  const range = localDaysRange(fromDay, toDay);
  // A first day after the last asks for nothing: the API would refuse it.
  const interviews = useAllInterviews(range ?? {}, { enabled: range !== null });
  const items = range ? interviews.data?.items ?? [] : [];
  const filtered = Boolean(fromDay || toDay);

  return (
    <div className="tsPage">
      <div className="tsPage-head">
        <div className="tsPage-headMain">
          <div className="h1">Interviews</div>
          <div className="small" style={{ color: "var(--muted)" }}>Every interview in your company, newest first.</div>
        </div>
      </div>

      <Card padded={false}>
        <div className="tsCardHead" style={{ flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
          <Input type="date" label="From" value={fromDay} max={toDay || undefined} onChange={(e) => setFromDay(e.target.value)} />
          <Input type="date" label="To" value={toDay} min={fromDay || undefined} onChange={(e) => setToDay(e.target.value)} />
          {filtered && <Button variant="ghost" size="sm" onClick={() => { setFromDay(""); setToDay(""); }}>Clear dates</Button>}
          {range && interviews.data && <span className="small" style={{ color: "var(--muted)", marginLeft: "auto" }}>{plural(items.length, "interview")}</span>}
        </div>

        <div style={{ padding: "0 24px 12px" }}>
          {!range && <div role="alert" className="small" style={{ color: "var(--danger)", padding: "12px 0" }}>The first day is after the last day.</div>}
          {range && interviews.isPending && <div className="small" style={{ color: "var(--muted)", padding: "12px 0" }}>Loading interviews…</div>}
          {range && interviews.isError && <ListLoadError what="the interviews" onRetry={() => interviews.refetch()} />}
          {range && interviews.data && items.length === 0 && (
            <div className="small" style={{ color: "var(--muted)", padding: "12px 0", borderTop: "1px solid var(--border-soft)" }}>
              {filtered ? "No interviews on these days." : "No interviews yet. Schedule one from a candidate's page."}
            </div>
          )}
          {items.map((iv) => {
            const awaiting = now && iv.status === "scheduled" && Date.parse(iv.scheduled_at) < now.getTime();
            return (
              <div key={iv.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border-soft)", flexWrap: "wrap" }}>
                {/* With the year: the list has no end date. */}
                <span className="small mono" style={{ color: "var(--muted)", whiteSpace: "nowrap", minWidth: 180 }}>{joinPresent([formatDate(iv.scheduled_at), formatTime(iv.scheduled_at)])}</span>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <div style={{ fontWeight: 500, fontSize: 13.5 }}>{iv.candidate_name ?? "Unknown"}</div>
                  <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([iv.job_title, `Interviewer: ${interviewerLabel(iv, user?.id)}`])}</div>
                </div>
                <Badge variant={iv.status === "completed" ? "success" : awaiting ? "warning" : "neutral"}>
                  {joinPresent([interviewStatusLabel(iv.status), awaiting ? "awaiting feedback" : ""])}
                </Badge>
                {can(user, "interviews.schedule") && iv.status === "scheduled" && <AssignInterviewer interview={iv} size="sm" label={iv.candidate_name ?? undefined} />}
                <Button variant="secondary" size="sm" onClick={() => router.push(`/interviews/${iv.id}`)}>View</Button>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
