"use client";
import * as React from "react";
import { Badge, Button, Card } from "@/components/ui";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { useEmailLogs } from "@/hooks/queries/useEmail";
import { useEmailStats } from "@/hooks/queries/useAnalytics";
import { EMAIL_LOG_FILTERS, emailStatus, emailTypeLabel } from "@/lib/email";
import { formatDate, formatTime } from "@/lib/utils";

const PAGE_SIZE = 20;

/**
 * Settings → Email activity (SYN-067): every attempt to send an email for the
 * company, newest first, with the reason when one failed or was not sent. A
 * row is an attempt, not an email: one that is retried has a row per try.
 * Nothing in the app showed this before — when email stopped for months, no
 * screen said so.
 */
export function EmailActivity() {
  const [status, setStatus] = React.useState<string>("");
  const [page, setPage] = React.useState(1);
  const logs = useEmailLogs({ ...(status ? { status } : {}), page: String(page), limit: String(PAGE_SIZE) });
  const stats = useEmailStats();

  const pick = (value: string) => { setStatus(value); setPage(1); };
  const items = logs.data?.items ?? [];
  const total = logs.data?.pagination.total ?? 0;
  const filterLabel = EMAIL_LOG_FILTERS.find((f) => f.value === status)?.label.toLowerCase();

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div className="tsPage-head">
        <div>
          <div className="h1">Email activity</div>
          <div className="small" style={{ color: "var(--muted)" }}>
            Every attempt to send an email for your company. A failed or unsent one shows the reason; an email that is tried again has a row for each try.
          </div>
        </div>
      </div>

      {/* Counts for the whole company, all time. "—" while loading or failed: never a 0 that is not one. */}
      <div className="tsGrid tsGrid-3">
        {[
          { label: "Attempts", value: stats.data?.total },
          { label: "Sent", value: stats.data?.sent },
          { label: "Failed attempts", value: stats.data?.failed },
        ].map((s) => (
          <Card key={s.label}>
            <div className="mono" style={{ fontSize: 24, fontWeight: 600 }}>{s.value ?? "—"}</div>
            <div className="small" style={{ color: "var(--muted)", marginTop: 4 }}>{s.label} · all time</div>
          </Card>
        ))}
      </div>

      <Card padded={false}>
        <div className="tsCardHead" style={{ flexWrap: "wrap", gap: 10 }}>
          {/* Filter buttons, not tabs: they change what one list shows. */}
          <div className="tsTabs tsTabs-pill" role="group" aria-label="Filter by what happened">
            {EMAIL_LOG_FILTERS.map((f) => (
              <button key={f.value} aria-pressed={status === f.value} className={`tsTab ${status === f.value ? "tsTab-active" : ""}`} onClick={() => pick(f.value)}>
                {f.label}
              </button>
            ))}
          </div>
          {logs.data && <span className="small" style={{ color: "var(--muted)" }}>{total} {total === 1 ? "attempt" : "attempts"}{logs.isPlaceholderData ? " · loading…" : ""}</span>}
        </div>

        <div style={{ padding: "0 24px 12px" }}>
          {logs.isPending && <div className="small" style={{ color: "var(--muted)", padding: "12px 0" }}>Loading the emails…</div>}
          {logs.isError && <ListLoadError what="the emails" onRetry={() => logs.refetch()} />}
          {logs.data && items.length === 0 && (
            <div className="small" style={{ color: "var(--muted)", padding: "12px 0", borderTop: "1px solid var(--border-soft)" }}>
              {status ? `No ${filterLabel} attempts.` : "No emails yet. They appear here when an interview is scheduled, a teammate is invited or a password is reset."}
            </div>
          )}
          {items.map((log) => {
            const what = emailStatus(log.status);
            return (
              <div key={log.id} style={{ display: "flex", alignItems: "flex-start", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border-soft)", flexWrap: "wrap" }}>
                <div style={{ flex: 1, minWidth: 220 }}>
                  <div style={{ fontWeight: 500, fontSize: 13.5 }}>{emailTypeLabel(log.email_type)}</div>
                  <div className="small mono" style={{ color: "var(--muted)", overflowWrap: "anywhere" }}>{log.recipient_email}</div>
                  {/* The reason is the point of this screen: shown in full, not in a tooltip. */}
                  {log.reason && (
                    <div className="small" style={{ color: what.tone === "danger" ? "var(--danger)" : "var(--text-2)", marginTop: 4, overflowWrap: "anywhere" }}>
                      {log.reason}
                    </div>
                  )}
                </div>
                {/* With the year: this list has no end date. */}
                <span className="small" style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{formatDate(log.created_at)} · {formatTime(log.created_at)}</span>
                <Badge variant={what.tone}>{what.label}</Badge>
              </div>
            );
          })}
        </div>

        {logs.data && (page > 1 || logs.data.pagination.has_more) && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10, padding: "0 24px 16px" }}>
            <span className="small" style={{ color: "var(--muted)" }}>Page {page}</span>
            <Button variant="secondary" size="sm" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>Newer</Button>
            <Button variant="secondary" size="sm" disabled={!logs.data.pagination.has_more} onClick={() => setPage((p) => p + 1)}>Older</Button>
          </div>
        )}
      </Card>
    </div>
  );
}
