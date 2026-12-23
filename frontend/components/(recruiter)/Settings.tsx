"use client";
import * as React from "react";
import { guardedBy, joinPresent } from "@/lib/utils";
import { Icon } from "@/lib/icons";
import { Badge, Button, IconButton, Input, Modal, Textarea, Toggle, useToast } from "@/components/ui";
import { useInterviewTypes, useCreateInterviewType, useUpdateInterviewType, useDeleteInterviewType } from "@/hooks/queries/useSettings";
import { TeamSettings } from "./TeamSettings";
import { EmailActivity } from "./EmailActivity";
import { AuditLog } from "./AuditLog";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { apiErrorMessage } from "@/lib/api";
import { moveRound, roundPickerState } from "@/lib/rounds";

// Settings — Interview Rounds Configuration
const { useState: useS_st } = React;

function Settings() {
  const toast = useToast();
  const { user } = useAuth();
  const canReadAudit = can(user, "audit.read");

  const [section, setSection] = useS_st("rounds");
  const roundsQuery = useInterviewTypes();
  const rounds = roundsQuery.data ?? [];
  // A failed load is an error with a retry, never "no rounds" (SYN-081).
  const roundsState = roundPickerState({ isPending: roundsQuery.isPending, isError: roundsQuery.isError, rounds: roundsQuery.data });
  const createType = useCreateInterviewType();
  const updateType = useUpdateInterviewType();
  // Its own mutation: a second mutate() on one observer drops the callbacks of the call before it,
  // and Save round needs its own to release its ref (SYN-111).
  const reorderType = useUpdateInterviewType();
  const deleteType = useDeleteInterviewType();
  const [moving, setMoving] = useS_st(false);

  const [editing, setEditing] = useS_st(null);
  const [draft, setDraft] = useS_st({ name: "", duration: 30, purpose: "", required: false });

  const openAdd = () => { setEditing("new"); setDraft({ name: "", duration: 30, purpose: "", required: false }); };
  const openEdit = (r) => { setEditing(r.id); setDraft({ name: r.name, duration: r.duration_minutes, purpose: r.description ?? '', required: !!r.required }); };
  // Each message waits for the server's answer; a failure says so and keeps the dialog open (SYN-074).
  const failed = (fallback: string) => (err: unknown) => toast({ message: apiErrorMessage(err, fallback), variant: "error" });
  // Set in the click itself: isPending arrives a render later, after a second click (SYN-111).
  const saving = React.useRef(false);
  const save = () => {
    const data = { name: draft.name, duration_minutes: draft.duration, description: draft.purpose, required: draft.required };
    const done = (message: string) => () => { toast({ message }); setEditing(null); };
    if (saving.current) return;
    saving.current = true;
    // The dialog closes a render after the answer: guardedBy() holds the ref through it.
    if (editing === "new") {
      createType.mutate({ ...data, position: rounds.length }, guardedBy(saving, { onSuccess: done("Interview round added."), onError: failed("Could not add the round.") }));
    } else {
      updateType.mutate({ id: editing, data }, guardedBy(saving, { onSuccess: done("Round updated."), onError: failed("Could not save the round.") }));
    }
  };
  // A round is deleted only after a confirmation (SYN-099); a refusal shows in the dialog.
  const [deleting, setDeleting] = useS_st<{ id: string; name: string } | null>(null);
  const [deleteError, setDeleteError] = useS_st<string | null>(null);
  const askDelete = (r) => { setDeleteError(null); setDeleting({ id: r.id, name: r.name }); };
  // Moves write the positions of the list as shown (SYN-074); the list is read again after each write.
  const move = async (id, dir: -1 | 1) => {
    const writes = moveRound(rounds, id, dir);
    if (!writes.length) return;
    setMoving(true);
    try {
      await Promise.all(writes.map(w => reorderType.mutateAsync({ id: w.id, data: { position: w.position } })));
    } catch (err) {
      failed("Could not change the order.")(err);
      roundsQuery.refetch();
    } finally {
      setMoving(false);
    }
  };

  // A tab is here only when a page renders for it below. Profile, Email templates,
  // Integrations and Billing were listed and opened a page with nothing on it (SYN-037).
  const sections = [
    { id: "team",     label: "Team members",  icon: <Icon.Users size={15}/> },
    { id: "activity", label: "Email activity", icon: <Icon.Send size={15}/> },
    { id: "rounds",   label: "Interview rounds", icon: <Icon.Calendar size={15}/> },
    // An admin's (audit.read). The page below asks too: a section kept open from before renders nothing and fetches nothing.
    ...(canReadAudit ? [{ id: "audit", label: "Audit log", icon: <Icon.ShieldCheck size={15}/> }] : []),
  ];

  return (
    <div className="tsPage tsSettings">
      <div className="tsSettings-layout">
        <aside className="tsSettings-nav">
          <div className="tsPage-headMain" style={{ padding: "0 8px 12px" }}>
            <div className="h2" style={{ fontSize: 18 }}>Settings</div>
          </div>
          {sections.map(s => (
            <button key={s.id} className={`tsNavItem ${section === s.id ? "tsNavItem-active" : ""}`} onClick={() => setSection(s.id)}>
              <span className="tsNavItem-icon">{s.icon}</span>
              <span className="tsNavItem-label">{s.label}</span>
            </button>
          ))}
        </aside>

        <div className="tsSettings-body">
          {section === "rounds" && (
            <>
              <div className="tsPage-head">
                <div>
                  <div className="h1">Interview rounds</div>
                  <div className="small" style={{ color: "var(--muted)" }}>Define the interview stages your team uses to evaluate candidates.</div>
                </div>
                <Button variant="primary" icon={<Icon.Plus size={14}/>} onClick={openAdd} disabled={roundsState === "loading" || roundsState === "error"}>Add round</Button>
              </div>

              <div className="tsRounds">
                {roundsState === "loading" && <div style={{padding:16,color:'var(--muted)'}}>Loading rounds...</div>}
                {roundsState === "error" && <ListLoadError what="the interview rounds" onRetry={() => roundsQuery.refetch()}/>}
                {roundsState === "empty" && <div className="small" style={{padding:16,color:'var(--muted)'}}>No interview rounds yet.</div>}
                {rounds.map((r, i) => (
                  <div key={r.id} className="tsRound">
                    <div className="tsRound-num">{i + 1}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 3 }}>
                        <span style={{ fontWeight: 500, fontSize: 14.5 }}>{r.name}</span>
                        {r.required ? <Badge variant="success">Required</Badge> : <Badge variant="neutral">Optional</Badge>}
                      </div>
                      <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([`${r.duration_minutes} min`, r.description])}</div>
                    </div>
                    <div className="tsRound-actions">
                      <IconButton icon={<Icon.ArrowUp size={13}/>} label={`Move ${r.name} up`} title="Move up" onClick={() => move(r.id, -1)} disabled={moving || i === 0}/>
                      <IconButton icon={<Icon.ArrowDown size={13}/>} label={`Move ${r.name} down`} title="Move down" onClick={() => move(r.id, 1)} disabled={moving || i === rounds.length - 1}/>
                      <IconButton icon={<Icon.Pencil size={13}/>} label={`Edit ${r.name}`} title="Edit" onClick={() => openEdit(r)}/>
                      {!r.required && <IconButton icon={<Icon.Trash size={13}/>} label={`Delete ${r.name}`} title="Delete" onClick={() => askDelete(r)} style={{ color: "var(--danger)" }}/>}
                    </div>
                  </div>
                ))}
                {roundsState !== "loading" && roundsState !== "error" && (
                  <button className="tsRound-add" onClick={openAdd}>
                    <Icon.Plus size={14}/> Add interview round
                  </button>
                )}
              </div>
            </>
          )}

          {section === "team" && <TeamSettings/>}
          {section === "activity" && <EmailActivity/>}
          {section === "audit" && canReadAudit && <AuditLog/>}
        </div>
      </div>

      {editing && (
        <Modal open={true} onClose={() => setEditing(null)} width={500}
          title={editing === "new" ? "Add interview round" : "Edit interview round"}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
              <Button variant="primary" disabled={!draft.name || createType.isPending || updateType.isPending} onClick={save}>Save round</Button>
            </>
          }>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Input label="Round name" value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
              placeholder="E.g., Design Portfolio Review"/>
            {/* No role dropdown: the API has no such field, and the choice was lost on save (SYN-084). */}
            <Input label="Duration (min)" type="number" value={draft.duration} onChange={e => setDraft(d => ({ ...d, duration: +e.target.value }))}/>
            <Textarea label="Purpose / description" value={draft.purpose} onChange={e => setDraft(d => ({ ...d, purpose: e.target.value }))}
              placeholder="What's the goal of this interview round?" rows={3}/>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 14px", background: "var(--surface-2)", borderRadius: 8 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>Required round</div>
                {/* What the setting does — nothing enforces more (SYN-084). */}
                <div className="small" style={{ color: "var(--muted)" }}>Marked “Required” when an interview is scheduled, and cannot be removed while on. An interview can still be scheduled without it.</div>
              </div>
              <Toggle checked={draft.required} onChange={v => setDraft(d => ({ ...d, required: v }))}/>
            </div>
          </div>
        </Modal>
      )}

      <ConfirmDialog
        open={!!deleting}
        title={`Delete the round "${deleting?.name ?? ""}"?`}
        confirmLabel="Delete round"
        cancelLabel="Keep it"
        pending={deleteType.isPending}
        error={deleteError}
        onClose={() => setDeleting(null)}
        onConfirm={() => deleteType.mutate(deleting!.id, {
          onSuccess: () => { toast({ message: "Round removed." }); setDeleting(null); },
          onError: (err) => setDeleteError(apiErrorMessage(err, "Could not remove the round.")),
        })}
      >
        It is removed from the list of rounds. Interviews already scheduled in it keep their time and interviewer, but no longer name a round.
      </ConfirmDialog>
    </div>
  );
};


export { Settings };
export default Settings;
