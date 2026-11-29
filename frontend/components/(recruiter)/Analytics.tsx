"use client";
import { Icon } from "@/lib/icons";
import { Card } from "@/components/ui";
import { useFunnel, useTimeToHire, useAnalyticsSummary } from "@/hooks/queries/useAnalytics";
import { FunnelChart, LineChart } from "./Dashboard";
import { avgDaysToHire, stageBreakdown, latestTrendPoint } from "@/lib/insights";

function Analytics() {
  const { data: funnelData } = useFunnel();
  const { data: trendData } = useTimeToHire();
  const { data: summary } = useAnalyticsSummary();

  const totalCandidates = summary?.total_candidates ?? 0;
  const totalInterviews = summary?.total_interviews ?? 0;
  const totalHired = summary?.total_hired ?? 0;
  const avgDays = avgDaysToHire(summary);

  const kpis = [
    {
      label: "Total candidates",
      val: totalCandidates > 0 ? totalCandidates : '—',
      icon: <Icon.Users size={15}/>,
      sub: "across all jobs",
    },
    {
      label: "Interviews scheduled",
      val: totalInterviews > 0 ? totalInterviews : '—',
      icon: <Icon.Calendar size={15}/>,
      sub: totalInterviews > 0 ? `${totalInterviews} total` : "no interviews yet",
    },
    {
      // The count of candidates in the Hired stage. It was called "Offers made";
      // the product keeps no record of an offer (SYN-075).
      label: "Hired",
      val: totalHired > 0 ? totalHired : '—',
      icon: <Icon.Award size={15}/>,
      sub: totalHired > 0 ? "candidates hired" : "no hires yet",
    },
    {
      label: "Time-to-hire",
      val: avgDays !== null ? `${avgDays} ${avgDays === 1 ? 'day' : 'days'}` : '—',
      icon: <Icon.Clock size={15}/>,
      sub: avgDays !== null ? "avg. days to hire" : "no completed hires yet",
    },
  ];

  const stageRows = stageBreakdown(funnelData);

  // Oldest month first, as the API sends them (SYN-075).
  const trendPoints = (trendData ?? []).map(t => ({ month: t.month, days: t.avg_days }));
  const latestMonth = latestTrendPoint(trendData);

  return (
    <div className="tsPage">
      <div className="tsPage-head">
        <div className="tsPage-headMain">
          <div className="h1">Analytics</div>
          {/* No analytics query takes a date range: the KPIs and the funnel are all
              time, and the trend card states its own period. The 7D / 30D / 90D /
              YTD tabs that sat here changed nothing (SYN-021). */}
          <div className="small" style={{ color: "var(--muted)" }}>Hiring performance across all roles · All time</div>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="tsGrid tsGrid-4" style={{ marginBottom: 20 }}>
        {kpis.map(k => (
          <Card key={k.label} padded={false}>
            <div style={{ padding: 18 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
                <div className="tsStatCard-icon">{k.icon}</div>
              </div>
              <div className="mono" style={{ fontSize: 28, fontWeight: 600, letterSpacing: "-0.02em", lineHeight: 1 }}>{k.val}</div>
              <div style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-2)", marginTop: 8 }}>{k.label}</div>
              <div className="small" style={{ color: "var(--muted)", marginTop: 2 }}>{k.sub}</div>
            </div>
          </Card>
        ))}
      </div>

      {/* Charts Grid */}
      <div className="tsAnGrid">
        <Card padded={false}>
          <div className="tsCardHead">
            <div>
              <div className="h3">Candidates by stage</div>
              <div className="small" style={{ color: "var(--muted)" }}>Where each candidate is now · share of all candidates</div>
            </div>
          </div>
          <div style={{ padding: "0 24px 24px" }}>
            <FunnelChart data={stageRows}/>
          </div>
        </Card>

        <Card padded={false}>
          <div className="tsCardHead">
            <div>
              <div className="h3">Time-to-hire trend</div>
              <div className="small" style={{ color: "var(--muted)" }}>Monthly average · the 12 most recent months with a hire</div>
            </div>
            {latestMonth && (
              <div style={{ textAlign: "right", flexShrink: 0 }}>
                <div className="mono" style={{ fontSize: 22, fontWeight: 600 }}>
                  {latestMonth.days}<span style={{ fontSize: 13, color: "var(--muted)", marginLeft: 4 }}>{latestMonth.days === 1 ? "day" : "days"}</span>
                </div>
                <div className="small" style={{ color: "var(--muted)" }}>{latestMonth.month} · newest month</div>
              </div>
            )}
          </div>
          <div style={{ padding: "0 24px 24px" }}>
            {trendPoints.length > 0
              ? <LineChart data={trendPoints}/>
              : <div style={{ padding: "32px 0", textAlign: "center", color: "var(--muted)", fontSize: 13 }}>No trend data yet.</div>
            }
          </div>
        </Card>

        <Card padded={false}>
          <div className="tsCardHead">
            <div>
              <div className="h3">Source effectiveness</div>
              <div className="small" style={{ color: "var(--muted)" }}>By candidate source</div>
            </div>
          </div>
          <div style={{ padding: "32px 24px", display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: "var(--surface-3)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)" }}>
              <Icon.PieChart size={18}/>
            </div>
            <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text-2)" }}>Source tracking coming soon</div>
            <div className="small" style={{ color: "var(--muted)" }}>We’ll track which channels bring your best candidates.</div>
          </div>
        </Card>

        <Card padded={false}>
          <div className="tsCardHead">
            <div>
              <div className="h3">Round pass rate</div>
              <div className="small" style={{ color: "var(--muted)" }}>% of candidates advancing</div>
            </div>
          </div>
          <div style={{ padding: "32px 24px", display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}>
            <div style={{ width: 36, height: 36, borderRadius: 10, background: "var(--surface-3)", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)" }}>
              <Icon.Target size={18}/>
            </div>
            <div style={{ fontSize: 13, fontWeight: 500, color: "var(--text-2)" }}>No round data yet</div>
            <div className="small" style={{ color: "var(--muted)" }}>Schedule interviews and submit feedback to see pass rates.</div>
          </div>
        </Card>
      </div>
    </div>
  );
}

export { Analytics };
export default Analytics;
