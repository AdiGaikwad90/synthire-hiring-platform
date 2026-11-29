"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Avatar, Button, IconButton, ScorePill, SearchInput, Select } from "@/components/ui";
import { useAllCandidates, useUpdateCandidateStage } from "@/hooks/queries/useCandidates";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { useJobs } from "@/hooks/queries/useJobs";
import { candidateDisplay } from "@/lib/candidate-display";

const SORT_OPTIONS = [
  { value: "score_desc", label: "Score: High → Low" },
  { value: "score_asc", label: "Score: Low → High" },
  { value: "name_asc", label: "Name: A → Z" },
  { value: "name_desc", label: "Name: Z → A" },
];

const COLUMNS = [
  { id: "new", label: "New", color: "var(--stage-new)" },
  { id: "shortlisted", label: "Shortlisted", color: "var(--stage-shortlisted)" },
  { id: "scheduled", label: "Scheduled", color: "var(--stage-scheduled)" },
  { id: "inprogress", label: "Technical", color: "var(--stage-inprogress)" },
  { id: "feedback", label: "Culture fit", color: "var(--stage-feedback)" },
  { id: "hired", label: "Hired", color: "var(--stage-hired)" },
  { id: "rejected", label: "Rejected", color: "var(--stage-rejected)" },
];

function Pipeline() {
  const router = useRouter();

  const [search, setSearch] = React.useState("");
  const [selectedJob, setSelectedJob] = React.useState("");
  const [sortBy, setSortBy] = React.useState("score_desc");
  const [showFilters, setShowFilters] = React.useState(false);

  const { data: jobsData, isError: jobsError, refetch: reloadJobs } = useJobs();
  const { data: candidateData, isError, refetch } = useAllCandidates(selectedJob ? { job_id: selectedJob } : undefined);
  const { mutate: updateStage } = useUpdateCandidateStage();

  const selectedJobTitle = React.useMemo(() => {
    if (!selectedJob) return null;
    return jobsData?.items?.find(j => j.id === selectedJob)?.title ?? null;
  }, [selectedJob, jobsData]);

  const board = React.useMemo(() => {
    const map: Record<string, any[]> = {};
    COLUMNS.forEach(col => { map[col.id] = []; });

    let items = candidateData?.items ?? [];

    // Search filter
    if (search.trim()) {
      const q = search.toLowerCase();
      items = items.filter(c =>
        candidateDisplay(c).name.toLowerCase().includes(q) ||
        c.location?.toLowerCase().includes(q) ||
        (c.technical_skills ?? []).some((s: string) => s.toLowerCase().includes(q))
      );
    }

    // Sort
    items = [...items].sort((a, b) => {
      switch (sortBy) {
        case "score_desc": return (b.overall_score ?? 0) - (a.overall_score ?? 0);
        case "score_asc": return (a.overall_score ?? 0) - (b.overall_score ?? 0);
        case "name_asc": return (a.name ?? "").localeCompare(b.name ?? "");
        case "name_desc": return (b.name ?? "").localeCompare(a.name ?? "");
        default: return 0;
      }
    });

    items.forEach(c => {
      if (map[c.status]) map[c.status].push(c);
      else if (map['new']) map['new'].push(c);
    });
    return map;
  }, [candidateData, search, sortBy]);

  const totalVisible = React.useMemo(() =>
    Object.values(board).reduce((sum, col) => sum + col.length, 0),
    [board]
  );

  const [dragId, setDragId] = React.useState<string | null>(null);
  const [dropTarget, setDropTarget] = React.useState<string | null>(null);

  const onDrop = (toCol: string) => {
    if (!dragId) return;
    updateStage({ id: dragId, status: toCol });
    setDragId(null);
    setDropTarget(null);
  };

  const activeFilterCount = (selectedJob ? 1 : 0) + (sortBy !== "score_desc" ? 1 : 0);

  return (
    <div className="tsPipe-page">
      <div className="tsPipe-toolbar">
        <div>
          <div className="h2">
            {selectedJobTitle ? `${selectedJobTitle} · Pipeline` : "Pipeline"}
          </div>
          <div className="small" style={{ color: "var(--muted)" }}>
            {candidateData ? `${totalVisible} candidate${totalVisible !== 1 ? "s" : ""}` : isError ? "Not loaded" : "…"} · drag cards between stages
          </div>
        </div>
        <div style={{ flex: 1 }}/>
        <SearchInput
          value={search}
          onChange={(e: any) => setSearch(typeof e === "string" ? e : e?.target?.value ?? "")}
          placeholder="Filter candidates…"
          kbd=""
        />
        <Button
          variant={activeFilterCount > 0 ? "primary" : "secondary"}
          icon={<Icon.Filter size={14}/>}
          onClick={() => setShowFilters(v => !v)}
        >
          Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
        </Button>
        <div className="tsViewToggle">
          <button onClick={() => router.push("/candidates")}><Icon.Grid size={14}/></button>
          <button onClick={() => router.push("/candidates")}><Icon.List size={14}/></button>
          <button className="active"><Icon.Kanban size={14}/></button>
        </div>
      </div>

      {/* Filter bar */}
      {showFilters && (
        <div style={{
          display: "flex", alignItems: "center", gap: 12,
          padding: "10px 24px", background: "var(--surface-2)",
          borderBottom: "1px solid var(--border)", flexWrap: "wrap",
        }}>
          <Select
            label="Job"
            value={selectedJob}
            onChange={e => setSelectedJob(e.target.value)}
            options={[
              { value: "", label: "All jobs" },
              ...(jobsData?.items ?? []).map(job => ({ value: job.id, label: job.title })),
            ]}
            style={{ minWidth: 200 }}
          />
          {jobsError && <ListLoadError what="the jobs" onRetry={() => reloadJobs()}/>}

          <div style={{ width: 1, height: 20, background: "var(--border)" }}/>

          <Select
            label="Sort by"
            value={sortBy}
            onChange={e => setSortBy(e.target.value)}
            options={SORT_OPTIONS}
            style={{ minWidth: 180 }}
          />

          {activeFilterCount > 0 && (
            <>
              <div style={{ width: 1, height: 20, background: "var(--border)" }}/>
              <button
                onClick={() => { setSelectedJob(""); setSortBy("score_desc"); }}
                style={{ fontSize: 12, color: "var(--accent)", background: "none", border: "none", cursor: "pointer", padding: 0 }}
              >
                Clear filters
              </button>
            </>
          )}
        </div>
      )}

      {isError && (
        <div style={{ padding: "0 24px" }}>
          <ListLoadError what="the pipeline" onRetry={() => refetch()}/>
        </div>
      )}

      {/* No board until the list is in: empty columns with a count of 0 would read as "nobody here". */}
      {!candidateData && !isError && <div style={{ padding: 32, color: "var(--muted)" }}>Loading pipeline...</div>}
      {candidateData && (
      <div className="tsKanban">
        {COLUMNS.map(col => (
          <div key={col.id}
            className={`tsKanban-col ${dropTarget === col.id ? "tsKanban-col-drop" : ""}`}
            onDragOver={e => { e.preventDefault(); setDropTarget(col.id); }}
            onDragLeave={() => setDropTarget(t => t === col.id ? null : t)}
            onDrop={() => onDrop(col.id)}>
            <div className="tsKanban-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="tsKanban-dot" style={{ background: col.color, boxShadow: `0 0 8px ${col.color}` }}/>
                <span style={{ fontWeight: 500, fontSize: 13 }}>{col.label}</span>
                <span className="tsKanban-count mono">{(board[col.id] ?? []).length}</span>
              </div>
              <IconButton icon={<Icon.MoreH size={13}/>} label="Column options" />
            </div>
            <div className="tsKanban-list">
              {(board[col.id] ?? []).map(c => {
                // A resume still being processed cannot change stage — the API refuses it.
                const shown = candidateDisplay(c);
                return (
                <div key={c.id}
                  className={`tsKanban-card ${dragId === c.id ? "dragging" : ""}`}
                  draggable={shown.state === "ready"}
                  onDragStart={() => setDragId(c.id)}
                  onDragEnd={() => { setDragId(null); setDropTarget(null); }}
                  onClick={() => router.push(`/candidates/${c.id}`)}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                    <Avatar name={shown.name} size={26}/>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{shown.name}</div>
                      <div className="small" style={{ color: "var(--muted)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 11 }}>{c.location ?? ''}</div>
                    </div>
                    <ScorePill score={shown.score}/>
                  </div>
                  <div style={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
                    {(c.technical_skills ?? []).slice(0, 3).map((s: string) => <span key={s} className="tsChip" style={{ fontSize: 10, padding: "1px 6px" }}>{s}</span>)}
                  </div>
                  {col.id === "scheduled" && (
                    <div className="tsKanban-meta">
                      <Icon.Clock size={10}/> Tomorrow 2:30 PM
                    </div>
                  )}
                  {col.id === "inprogress" && (
                    <div className="tsKanban-meta">
                      <Avatar name="John Smith" size={14}/> John Smith
                    </div>
                  )}
                </div>
                );
              })}
              {dropTarget === col.id && dragId && <div className="tsKanban-dropZone"/>}
              {(board[col.id] ?? []).length === 0 && dropTarget !== col.id && (
                <div className="tsKanban-empty">Drop here</div>
              )}
            </div>
            <button className="tsKanban-add"><Icon.Plus size={13}/> Add candidate</button>
          </div>
        ))}
      </div>
      )}
    </div>
  );
}


export { Pipeline as PipelineKanban };
export default Pipeline;
