"use client";
import * as React from "react";
import { Button, Card } from "@/components/ui";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { useAuditLog } from "@/hooks/queries/useAudit";
import { isForbidden } from "@/lib/api";
import { auditSentence } from "@/lib/audit";
import { formatDate, formatTime, joinPresent, plural } from "@/lib/utils";

/**
 * Settings → Audit log (SYN-172): what was done in the company and by whom,
 * newest first, one sentence a row. Settings renders it only for a user with
 * `audit.read` (an admin); the API checks the stored role on each request.
 */
export function AuditLog() {
  const [page, setPage] = React.useState(1);
  const log = useAuditLog(page);
  // After a 403 (the role changed) the kept page is not drawn: it was read with a role that is gone.
  const shown = isForbidden(log.error) ? undefined : log.data;
  const items = shown?.items ?? [];
  const total = shown?.pagination.total ?? 0;
  const hasMore = shown?.pagination.has_more ?? false;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="tsPage-head">
        <div>
          <div className="h1">Audit log</div>
          <div className="small" style={{ color: "var(--muted)" }}>
            Who did what in your company, newest first: candidates, jobs, interviews, invitations and the team.
          </div>
        </div>
      </div>

      <Card padded={false}>
        {shown && (
          <div className="tsCardHead">
            <span className="small" style={{ color: "var(--muted)" }}>{plural(total, "entry", "entries")}{log.isPlaceholderData ? " · loading…" : ""}</span>
          </div>
        )}

        <div style={{ padding: "0 24px 12px" }}>
          {log.isPending && <div className="small" style={{ color: "var(--muted)", padding: "12px 0" }}>Loading the audit log…</div>}
          {log.isError && <ListLoadError what="the audit log" onRetry={() => log.refetch()} />}
          {shown && items.length === 0 && (
            <div className="small" style={{ color: "var(--muted)", padding: "12px 0", borderTop: "1px solid var(--border-soft)" }}>
              Nothing recorded yet. An entry appears here when someone changes a candidate, a job, an interview or the team.
            </div>
          )}
          {items.map((item) => (
            <div key={item.id} style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border-soft)", flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: 220, fontSize: 13.5, overflowWrap: "anywhere" }}>{auditSentence(item)}</div>
              {/* With the year: this list has no end date. */}
              <span className="small" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{joinPresent([formatDate(item.createdAt), formatTime(item.createdAt)])}</span>
            </div>
          ))}
        </div>

        {/* "Newer" stays on a page that failed to load, so the way back is never lost. */}
        {(page > 1 || hasMore) && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10, padding: "0 24px 16px" }}>
            <span className="small" style={{ color: "var(--muted)" }}>Page {page}</span>
            <Button variant="secondary" size="sm" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>Newer</Button>
            {/* Off while the next page loads: the shown page's has_more is not the next one's. */}
            <Button variant="secondary" size="sm" disabled={!hasMore || log.isPlaceholderData} onClick={() => setPage((p) => p + 1)}>Older</Button>
          </div>
        )}
      </Card>
    </div>
  );
}
