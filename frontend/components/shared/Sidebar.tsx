"use client";
import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Logo } from "./Logo";
import { useJobs } from "@/hooks/queries/useJobs";
import { useCandidates } from "@/hooks/queries/useCandidates";
import { useInterviews } from "@/hooks/queries/useInterviews";
import { useAiUsage } from "@/hooks/queries/useAnalytics";
import { aiBudgetMeter } from "@/lib/insights";
import { formatTime } from "@/lib/utils";
import { useAuth } from "@/context/AuthContext";

export const NAV_ITEMS = [
  { href: "/dashboard",  label: "Dashboard",  icon: <Icon.Home size={17} /> },
  { href: "/jobs",       label: "Jobs",       icon: <Icon.Briefcase size={17} /> },
  { href: "/candidates", label: "Candidates", icon: <Icon.Users size={17} /> },
  { href: "/pipeline",   label: "Pipeline",   icon: <Icon.Kanban size={17} /> },
  { href: "/interviews", label: "Interviews", icon: <Icon.Calendar size={17} /> },
  { href: "/analytics",  label: "Analytics",  icon: <Icon.Chart size={17} /> },
  { href: "/settings",   label: "Settings",   icon: <Icon.Settings size={17} /> },
];

interface SidebarProps {
  collapsed?: boolean;
  onToggle?: () => void;
}

export function Sidebar({ collapsed, onToggle }: SidebarProps) {
  const pathname = usePathname();
  const isActive = (href: string) => pathname === href || pathname?.startsWith(href + "/");

  const { data: jobsData } = useJobs();
  const { data: candidatesData } = useCandidates({});
  const { data: interviewsData } = useInterviews();
  // Recruiter and admin only at the API; an interviewer also gets this sidebar on /interviews.
  // Asked only once the session is confirmed: the cached user can be out of date.
  const { user, isLoading: authLoading } = useAuth();
  const { data: aiUsage, isError: aiUsageFailed } = useAiUsage(!authLoading && !!user && user.role !== "interviewer");
  const meter = aiUsageFailed ? null : aiBudgetMeter(aiUsage);

  const counts: Record<string, number | undefined> = {
    "/jobs": jobsData?.pagination?.total,
    "/candidates": candidatesData?.pagination?.total,
    "/interviews": interviewsData?.pagination?.total,
  };

  return (
    <aside className={`tsSidebar ${collapsed ? "tsSidebar-collapsed" : ""}`}>
      <div className="tsSidebar-top">
        <Logo collapsed={collapsed} />
        <button
          className="tsIconBtn tsSidebar-collapse"
          onClick={onToggle}
          aria-label="Collapse sidebar"
        >
          <Icon.PanelLeft size={16} />
        </button>
      </div>

      <nav className="tsSidebar-nav">
        {!collapsed && (
          <div className="tiny" style={{ padding: "8px 12px 4px", color: "var(--faint)" }}>
            Workspace
          </div>
        )}
        {NAV_ITEMS.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={`tsNavItem ${isActive(item.href) ? "tsNavItem-active" : ""}`}
            title={collapsed ? item.label : ""}
          >
            <span className="tsNavItem-icon">{item.icon}</span>
            {!collapsed && (
              <>
                <span className="tsNavItem-label">{item.label}</span>
                {counts[item.href] != null && counts[item.href]! > 0 && (
                  <span className="tsNavItem-count">{counts[item.href]}</span>
                )}
              </>
            )}
          </Link>
        ))}
      </nav>

      <div className="tsSidebar-foot">
        {/* Today's real AI usage; no meter while it is unknown, failed, or not limited (SYN-014). */}
        {!collapsed && meter && (
          <div className="tsUpgrade" title={`Your company's AI allowance for today: reading and scoring resumes, and interview questions. It starts again at ${formatTime(aiUsage?.resets_at)}.`}>
            <div className="tsUpgrade-head">
              <Icon.Sparkles size={14} /> <span>AI budget today</span>
            </div>
            <div className="tsUpgrade-bar" role="progressbar" aria-label="AI budget used today" aria-valuemin={0} aria-valuemax={100} aria-valuenow={meter.percent}>
              <div className="tsUpgrade-fill" style={{ width: `${meter.percent}%` }} />
            </div>
            <div className="tsUpgrade-meta">
              {meter.exhausted
                // The bar is this company's. When the shared cap is what stops a resume, the bar alone would not explain it.
                ? <>{meter.limitedBy === "service" ? "The service's daily limit is reached" : "Used up"} · new resumes wait until <span className="mono">{formatTime(aiUsage?.resets_at)}</span></>
                : <><span className="mono">{meter.percent}%</span> <span style={{ color: "var(--muted)" }}>used</span></>}
            </div>
          </div>
        )}
        <button className={`tsNavItem ${collapsed ? "" : "tsNavItem-thin"}`}>
          <span className="tsNavItem-icon">
            <Icon.Help size={17} />
          </span>
          {!collapsed && <span className="tsNavItem-label">Help & docs</span>}
        </button>
      </div>
    </aside>
  );
}
