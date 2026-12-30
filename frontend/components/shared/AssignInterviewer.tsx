"use client";
import * as React from "react";
import { Button, Modal, Select, useToast } from "@/components/ui";
import { useTeam } from "@/hooks/queries/useTeam";
import { useAssignInterviewer } from "@/hooks/queries/useInterviews";
import { apiErrorMessage, type ApiInterview } from "@/lib/api";
import { assignableMembers } from "@/lib/team";
import { guardedBy } from "@/lib/utils";

/**
 * "Assign interviewer" (nobody yet) or "Change interviewer" for a scheduled
 * interview: a dialog with the active members. The caller offers it by
 * `can(user, 'interviews.schedule')` and only while the interview is scheduled.
 * A refusal is shown in the dialog, which stays open.
 */
export function AssignInterviewer({ interview, size, label }: { interview: ApiInterview; size?: "sm"; /** Whose row this is (the candidate's name), for a list where every row has the same button. */ label?: string }) {
  const [open, setOpen] = React.useState(false);
  const assigned = !!interview.interviewer_id || !!interview.interviewer_email;
  const text = assigned ? "Change interviewer" : "Assign interviewer";
  return (
    <>
      <Button variant="secondary" size={size} aria-label={label ? `${text} for ${label}` : undefined} onClick={() => setOpen(true)}>{text}</Button>
      {open && <AssignDialog interview={interview} onClose={() => setOpen(false)} />}
    </>
  );
}

function AssignDialog({ interview, onClose }: { interview: ApiInterview; onClose: () => void }) {
  const toast = useToast();
  const { data: team, isPending, isError } = useTeam();
  const assign = useAssignInterviewer(interview.id);
  const sending = React.useRef(false);
  const [chosen, setChosen] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  // The member who runs it now is not offered again.
  const options = assignableMembers(team?.members ?? []).filter((m) => m.id !== interview.interviewer_id);

  const submit = () => {
    if (!chosen || sending.current) return;
    sending.current = true;
    setError(null);
    assign.mutate(chosen, guardedBy(sending, {
      onSuccess: (iv) => { toast({ message: `${iv.interviewer_name ?? "The interviewer"} now runs this interview.` }); onClose(); },
      onError: (e) => setError(apiErrorMessage(e, "The interviewer could not be changed.")),
    }));
  };

  return (
    <Modal
      open
      onClose={() => { if (!assign.isPending) onClose(); }}
      title={interview.interviewer_id || interview.interviewer_email ? "Change interviewer" : "Assign interviewer"}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={assign.isPending}>Close</Button>
          <Button variant="primary" loading={assign.isPending} disabled={!chosen} onClick={submit}>Assign</Button>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {isPending && <div className="small" style={{ color: "var(--muted)" }}>Loading the team…</div>}
        {isError && <div role="alert" className="small" style={{ color: "var(--danger)" }}>The team could not be loaded. Close this and try again.</div>}
        {team && options.length === 0 && <div className="small" style={{ color: "var(--muted)" }}>Nobody else is on your team yet.</div>}
        {team && options.length > 0 && (
          <Select
            label="Interviewer"
            value={chosen}
            placeholder="Choose a team member"
            onChange={(e) => { setChosen(e.target.value); setError(null); }}
            options={options.map((m) => ({ value: m.id, label: `${m.name} (${m.email})` }))}
          />
        )}
        <div className="small" style={{ color: "var(--muted)" }}>The new interviewer is emailed the interview.</div>
        {error && <div role="alert" className="small" style={{ color: "var(--danger)" }}>{error}</div>}
      </div>
    </Modal>
  );
}
