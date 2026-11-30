"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Avatar } from "@/components/ui";
import { NAV_ITEMS } from "./Sidebar";
import { useJobs } from "@/hooks/queries/useJobs";
import { useCandidateSearch, CANDIDATE_SEARCH_LIMIT } from "@/hooks/queries/useCandidates";
import { candidateDisplay } from "@/lib/candidate-display";
import { matchJobs, searchTerm } from "@/lib/search";
import { stageLabel } from "@/lib/stages";
import { joinPresent } from "@/lib/utils";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

interface PaletteItem {
  id: string;
  label: string;
  type: "Nav" | "Action" | "Candidate" | "Job";
  subtitle?: string;
  icon: React.ReactNode;
  href: string;
}

/** Jobs shown for a search; the rest are counted in the "keep typing" line. */
const JOBS_SHOWN = 5;
/** Wait this long after the last key before asking the API. */
const SEARCH_DELAY_MS = 200;

/**
 * Pages and actions, plus a search of every job and every candidate (SYN-022).
 * Jobs are filtered here, from the whole job list. Candidates are searched by
 * the API — the palette used to filter only the first 5 candidates and 3 jobs
 * it had in hand, so most names returned "No results."
 */
export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const router = useRouter();
  const [q, setQ] = React.useState("");
  const [term, setTerm] = React.useState("");
  const jobs = useJobs();
  const found = useCandidateSearch(open ? term : "");

  React.useEffect(() => {
    const next = searchTerm(q);
    if (!next) return setTerm("");
    const timer = setTimeout(() => setTerm(next), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [q]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const typed = searchTerm(q);
  const needle = typed.toLowerCase();

  const commands: PaletteItem[] = [
    ...NAV_ITEMS.map((n) => ({ id: n.href, label: n.label, type: "Nav" as const, icon: n.icon, href: n.href })),
    { id: "newjob", label: "Create new job…", type: "Action" as const, icon: <Icon.Plus size={16} />, href: "/jobs/new" },
    { id: "upload", label: "Upload resumes…", type: "Action" as const, icon: <Icon.Upload size={16} />, href: "/candidates" },
  ].filter((i) => i.label.toLowerCase().includes(needle));

  const jobMatches = matchJobs(jobs.data?.items, typed);
  const jobItems: PaletteItem[] = jobMatches.slice(0, JOBS_SHOWN).map((j) => ({
    id: j.id,
    label: j.title,
    type: "Job",
    subtitle: [j.department, j.location].filter(Boolean).join(" · "),
    icon: <Icon.Briefcase size={16} />,
    href: `/jobs/${j.id}`,
  }));

  // The answer on screen belongs to `term`; while the typed text is ahead of
  // it (the delay, or the request), the rows are the previous answer.
  const searching = typed !== "" && (typed !== term || found.isFetching || found.isPlaceholderData || jobs.isPending);
  // After a failed search the last answer is for another term: show none of it.
  const answer = typed && !found.isError ? found.data : undefined;
  const candidates = answer?.items ?? [];
  const candidateTotal = answer?.pagination.total ?? 0;
  const candidateItems: PaletteItem[] = candidates.map((c) => {
    const name = candidateDisplay(c).name;
    return {
      id: c.id,
      label: name,
      type: "Candidate",
      // The job tells two candidates with one name apart. It comes with the row (SYN-035),
      // not from the job list above — that one can still be loading, or have failed.
      subtitle: joinPresent([c.job_title, stageLabel(c.status)]),
      icon: <Avatar name={name} color="#6366F1" size={20} />,
      href: `/candidates/${c.id}`,
    };
  });

  const items = [...commands, ...jobItems, ...candidateItems];
  const hiddenJobs = jobMatches.length - jobItems.length;
  const hiddenCandidates = candidateTotal - candidateItems.length;
  const jobsFailed = jobs.isError && !jobs.data;
  const failed = typed !== "" && (found.isError || jobsFailed);
  const note = (text: string) => (
    <div className="small" style={{ padding: "10px 12px", color: "var(--muted)" }}>{text}</div>
  );

  const go = (href: string) => {
    router.push(href);
    onClose();
  };

  return (
    <div className="tsModalBackdrop" onClick={onClose}>
      <div className="tsPalette" onClick={(e) => e.stopPropagation()}>
        <div className="tsPalette-search">
          <Icon.Search size={16} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search candidates and jobs, or type a command…"
            aria-label="Search candidates and jobs, or type a command"
          />
          <span className="tsSearch-kbd">ESC</span>
        </div>
        <div className="tsPalette-list">
          {items.map((it) => (
            <button key={`${it.type}-${it.id}`} className="tsPalette-item" onClick={() => go(it.href)}>
              <span className="tsPalette-itemIcon">{it.icon}</span>
              <div className="tsPalette-itemMain">
                <div>{it.label}</div>
                {it.subtitle && <div className="small">{it.subtitle}</div>}
              </div>
              <span className="tsPalette-itemTag">{it.type}</span>
            </button>
          ))}
          {(hiddenJobs > 0 || hiddenCandidates > 0) && note(
            [
              hiddenCandidates > 0 && `${CANDIDATE_SEARCH_LIMIT} of ${candidateTotal} candidates`,
              hiddenJobs > 0 && `${JOBS_SHOWN} of ${jobMatches.length} jobs`,
            ].filter(Boolean).join(" and ") + " shown — keep typing to narrow the search.",
          )}
          {/* A failed search is not "no results". */}
          {failed && (
            <div role="alert" className="small" style={{ padding: "10px 12px", color: "var(--danger)" }}>
              {found.isError && jobsFailed ? "Candidates and jobs" : found.isError ? "Candidates" : "Jobs"} could not be searched. Check your connection and type again.
            </div>
          )}
          {!failed && searching && note("Searching…")}
          {!failed && !searching && !items.length && (
            <div style={{ padding: 20, textAlign: "center", color: "var(--muted)" }}>
              No results.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
