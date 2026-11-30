"use client";
import * as React from "react";
import { joinPresent } from "@/lib/utils";
import { Icon } from "@/lib/icons";
import { Badge, Button, Input, Modal, Select, Textarea, Toggle, useToast } from "@/components/ui";
import { useInterviewTypes, useCreateInterviewType, useUpdateInterviewType, useDeleteInterviewType } from "@/hooks/queries/useSettings";
import { TeamSettings } from "./TeamSettings";
import { EmailActivity } from "./EmailActivity";

// Settings — Interview Rounds Configuration
const { useState: useS_st } = React;

function Settings() {
  const toast = useToast();

  const [section, setSection] = useS_st("rounds");
  const { data: rounds = [], isLoading: roundsLoading } = useInterviewTypes();
  const { mutate: createType } = useCreateInterviewType();
  const { mutate: updateType } = useUpdateInterviewType();
  const { mutate: deleteType } = useDeleteInterviewType();

  const [editing, setEditing] = useS_st(null);
  const [draft, setDraft] = useS_st({ name: "", duration: 30, interviewer: "Recruiter", purpose: "", required: false });

  const openAdd = () => { setEditing("new"); setDraft({ name: "", duration: 30, interviewer: "Recruiter", purpose: "", required: false }); };
  const openEdit = (r) => { setEditing(r.id); setDraft({ name: r.name, duration: r.duration_minutes, interviewer: "Recruiter", purpose: r.description ?? '', required: !!r.required }); };
  const save = () => {
    if (editing === "new") {
      createType({ name: draft.name, duration_minutes: draft.duration, description: draft.purpose, required: draft.required, position: rounds.length });
      toast({ message: "Interview round added." });
    } else {
      updateType({ id: editing, data: { name: draft.name, duration_minutes: draft.duration, description: draft.purpose, required: draft.required } });
      toast({ message: "Round updated." });
    }
    setEditing(null);
  };
  const remove = (id) => {
    deleteType(id);
    toast({ message: "Round removed.", variant: "error" });
  };
  const move = (id, dir) => {
    // Local reordering not supported without backend — no-op for now
  };

  const sections = [
    { id: "profile",  label: "Profile",       icon: <Icon.Settings size={15}/> },
    { id: "team",     label: "Team members",  icon: <Icon.Users size={15}/> },
    { id: "activity", label: "Email activity", icon: <Icon.Send size={15}/> },
    { id: "rounds",   label: "Interview rounds", icon: <Icon.Calendar size={15}/> },
    { id: "email",    label: "Email templates", icon: <Icon.Mail size={15}/> },
    { id: "integ",    label: "Integrations",  icon: <Icon.LinkIcon size={15}/> },
    { id: "billing",  label: "Billing",       icon: <Icon.Award size={15}/> },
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
                <Button variant="primary" icon={<Icon.Plus size={14}/>} onClick={openAdd}>Add round</Button>
              </div>

              <div className="tsRounds">
                {roundsLoading && <div style={{padding:16,color:'var(--muted)'}}>Loading rounds...</div>}
                {rounds.map((r, i) => (
                  <div key={r.id} className="tsRound">
                    <div className="tsRound-num">{r.position + 1}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 3 }}>
                        <span style={{ fontWeight: 500, fontSize: 14.5 }}>{r.name}</span>
                        {r.required ? <Badge variant="success">Required</Badge> : <Badge variant="neutral">Optional</Badge>}
                      </div>
                      <div className="small" style={{ color: "var(--muted)" }}>{joinPresent([`${r.duration_minutes} min`, r.description])}</div>
                    </div>
                    <div className="tsRound-actions">
                      <button className="tsIconBtn" onClick={() => move(r.id, -1)} disabled={i === 0} title="Move up"><Icon.ArrowUp size={13}/></button>
                      <button className="tsIconBtn" onClick={() => move(r.id, 1)} disabled={i === rounds.length - 1} title="Move down"><Icon.ArrowDown size={13}/></button>
                      <button className="tsIconBtn" onClick={() => openEdit(r)} title="Edit"><Icon.Pencil size={13}/></button>
                      {!r.required && <button className="tsIconBtn" onClick={() => remove(r.id)} title="Delete" style={{ color: "var(--danger)" }}><Icon.Trash size={13}/></button>}
                    </div>
                  </div>
                ))}
                <button className="tsRound-add" onClick={openAdd}>
                  <Icon.Plus size={14}/> Add interview round
                </button>
              </div>
            </>
          )}

          {section === "team" && <TeamSettings/>}
          {section === "activity" && <EmailActivity/>}
          {section !== "rounds" && section !== "team" && section !== "activity" && <ComingSoonSection name={sections.find(s => s.id === section)?.label}/>}
        </div>
      </div>

      {editing && (
        <Modal open={true} onClose={() => setEditing(null)} width={500}
          title={editing === "new" ? "Add interview round" : "Edit interview round"}
          footer={
            <>
              <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
              <Button variant="primary" disabled={!draft.name} onClick={save}>Save round</Button>
            </>
          }>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Input label="Round name" value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))}
              placeholder="E.g., Design Portfolio Review"/>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Input label="Duration (min)" type="number" value={draft.duration} onChange={e => setDraft(d => ({ ...d, duration: +e.target.value }))}/>
              <Select
                label="Interviewer role"
                value={draft.interviewer}
                onChange={e => setDraft(d => ({ ...d, interviewer: e.target.value }))}
                options={[
                  "Recruiter","Junior Engineer","Senior Engineer","Team Lead","Manager","Director","CEO/Founder","Other"
                ].map(r => ({ value: r, label: r }))}
              />
            </div>
            <Textarea label="Purpose / description" value={draft.purpose} onChange={e => setDraft(d => ({ ...d, purpose: e.target.value }))}
              placeholder="What's the goal of this interview round?" rows={3}/>
            <div style={{ display: "flex", justifyContent: "space-between", padding: "12px 14px", background: "var(--surface-2)", borderRadius: 8 }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500 }}>Required round</div>
                <div className="small" style={{ color: "var(--muted)" }}>Required rounds can’t be skipped for any candidate.</div>
              </div>
              <Toggle checked={draft.required} onChange={v => setDraft(d => ({ ...d, required: v }))}/>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

const ComingSoonSection = ({ name }: any) => (
  <div style={{ padding: 60, textAlign: "center", color: "var(--muted)" }}>
    <Icon.Settings size={48} style={{ opacity: 0.3, marginBottom: 12 }}/>
    <div className="h3" style={{ marginBottom: 4, color: "var(--text)" }}>{name}</div>
    <div className="small" style={{ maxWidth: 320, margin: "0 auto" }}>This section is coming soon. Check back in a future update.</div>
  </div>
);


export { Settings };
export default Settings;
