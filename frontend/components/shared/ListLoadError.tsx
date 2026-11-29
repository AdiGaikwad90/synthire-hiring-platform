"use client";
import { Button } from "@/components/ui";

/** Shown in place of a list that could not be loaded — never an empty state, which would read as "nothing here". */
export function ListLoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" style={{ padding: "20px 0", display: "flex", alignItems: "center", gap: 12 }}>
      <span style={{ color: "var(--danger)", fontSize: 13.5 }}>Could not load {what}.</span>
      <Button variant="secondary" size="sm" onClick={onRetry}>Retry</Button>
    </div>
  );
}
