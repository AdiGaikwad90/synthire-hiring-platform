"use client";
import * as React from "react";
import Link from "next/link";
import { Icon } from "@/lib/icons";
import { Badge, Button, Card, Input, Select, useToast } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { useTeam, useInviteMember, useRevokeInvitation, useChangeRole, useRemoveMember, useRestoreMember } from "@/hooks/queries/useTeam";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { apiErrorMessage, isForbidden, type TeamMember } from "@/lib/api";
import { ROLES, roleBadgeVariant, roleChangeNote, roleLabel, roleName } from "@/lib/roles";
import { invitableRoles, invitationActions, memberActions, removalNotice } from "@/lib/team";
import { formatDate, formatRelative, guardedBy, plural } from "@/lib/utils";

/**
 * Settings → Team members (SYN-003): who is in the company, who has been
 * invited, the form that invites by email with a role, and the role of each member.
 */
export function TeamSettings() {
  const toast = useToast();
  const { data, isPending, isError, refetch } = useTeam();
  const invite = useInviteMember();
  const revoke = useRevokeInvitation();
  const changeRole = useChangeRole();
  const removeMember = useRemoveMember();
  const restoreMember = useRestoreMember();
  const { user } = useAuth();
  const roles = invitableRoles(user);
  const [chosen, setChosen] = React.useState("");
  const role = roles.includes(chosen) ? chosen : roles[0];
  const [email, setEmail] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  // Set in the click itself: isPending arrives a render later, after a second click (SYN-111).
  // "Send again" stays in its row, so after a success the ref is released a moment later.
  const sending = React.useRef(false);
  const send = (address: string, inviteRole: string, again = false) => {
    if (sending.current) return;
    sending.current = true;
    setError(null);
    invite.mutate({ email: address, role: inviteRole }, guardedBy(sending, {
      onSuccess: (inv) => { toast({ message: `${again ? "A new invitation" : "Invitation"} sent to ${inv.email}.` }); if (!again) setEmail(""); },
      onError: (err) => {
        if (again) toast({ message: apiErrorMessage(err, "The invitation could not be sent."), variant: "error" });
        else setError(apiErrorMessage(err, "The invitation could not be sent."));
      },
    }));
  };

  // "Withdraw" asks first, like the other deletes (SYN-130): the row's button
  // opens the confirm step, and the request goes from there, behind its own ref.
  const [withdrawing, setWithdrawing] = React.useState<{ id: string; email: string } | null>(null);
  const [withdrawError, setWithdrawError] = React.useState<string | null>(null);
  const withdrawingNow = React.useRef(false);
  const withdraw = () => {
    if (!withdrawing || withdrawingNow.current) return;
    withdrawingNow.current = true;
    setWithdrawError(null);
    const { id, email: address } = withdrawing;
    revoke.mutate(id, guardedBy(withdrawingNow, {
      onSuccess: () => { toast({ message: `The invitation for ${address} was withdrawn.`, variant: "info" }); setWithdrawing(null); },
      onError: (err) => setWithdrawError(apiErrorMessage(err, "The invitation could not be withdrawn.")),
    }));
  };

  // A role change asks first. The Select shows the member's stored role, so a cancelled
  // question and a refused change both leave the old value in place.
  const [changing, setChanging] = React.useState<{ id: string; name: string; role: string } | null>(null);
  const changingNow = React.useRef(false);
  const confirmChange = () => {
    if (!changing || changingNow.current) return;
    changingNow.current = true;
    changeRole.mutate({ id: changing.id, role: changing.role }, guardedBy(changingNow, {
      onSuccess: () => { toast({ message: `${changing.name} is now ${roleName(changing.role)}.` }); setChanging(null); },
      onError: (err) => { toast({ message: apiErrorMessage(err, "The role could not be changed."), variant: "error" }); setChanging(null); },
    }));
  };

  // Remove and bring back ask first; a 403 closes the dialog and shows the API's sentence as a toast; a 409 or 404 stays in the open dialog.
  const [removing, setRemoving] = React.useState<TeamMember | null>(null);
  const [restoring, setRestoring] = React.useState<TeamMember | null>(null);
  const [memberError, setMemberError] = React.useState<string | null>(null);
  const memberNow = React.useRef(false);
  // One confirm for both: the guard, the request, then a toast and close, or (a 403) the sentence as a toast and close, else the sentence in the open dialog.
  const confirmMember = <R,>(member: TeamMember | null, close: () => void, run: (id: string, on: ReturnType<typeof guardedBy<R>>) => void, done: (r: R, name: string) => void, fallback: string) => {
    if (!member || memberNow.current) return;
    memberNow.current = true;
    setMemberError(null);
    const { id, name } = member;
    run(id, guardedBy<R>(memberNow, {
      onSuccess: (r) => { done(r, name); close(); },
      onError: (err) => {
        const message = apiErrorMessage(err, fallback);
        // A 403: the controls behind the dialog are gone (the viewer was demoted), so it closes. A 409 or 404 stays open with the sentence.
        if (isForbidden(err)) { toast({ message, variant: "error" }); close(); } else setMemberError(message);
      },
    }));
  };
  const confirmRemove = () => confirmMember(removing, () => setRemoving(null), (id, on) => removeMember.mutate(id, on), (r: { unassigned_interviews: number }, name) => {
    toast({
      message: r.unassigned_interviews > 0
        ? <>{name} was removed. {plural(r.unassigned_interviews, "interview")} {r.unassigned_interviews === 1 ? "is" : "are"} now &quot;Not assigned&quot;. <Link href="/interviews">See the interviews</Link></>
        : `${name} was removed.`,
      duration: r.unassigned_interviews > 0 ? 8000 : undefined,
    });
  }, "The member could not be removed.");
  const confirmRestore = () => confirmMember(restoring, () => setRestoring(null), (id, on) => restoreMember.mutate(id, on), (_r, name) => toast({ message: `${name} is back on the team.` }), "The member could not be brought back.");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (email.trim()) send(email.trim(), role);
  };

  const activeMembers = data?.members.filter((m) => m.status === "active") ?? [];
  const removedMembers = data?.members.filter((m) => m.status === "removed") ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div className="h2" style={{ fontSize: 18, marginBottom: 4 }}>Team members</div>
        <div className="small" style={{ color: "var(--muted)" }}>
          An admin manages the team and reads the audit log. A recruiter works with every job, candidate and interview. An interviewer sees only the interviews assigned to them, with that candidate and job.
        </div>
      </div>

      <Card padded>
        <form onSubmit={submit} style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <Input
              label={roles.length > 1 ? "Invite a team member" : "Invite an interviewer"}
              type="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              icon={<Icon.Mail size={14} />}
              placeholder="name@company.com"
              required
            />
          </div>
          {roles.length > 1 && (
            <div style={{ minWidth: 160 }}>
              <Select label="Role" value={role} onChange={(e) => setChosen(e.target.value)} options={roles.map((r) => ({ value: r, label: roleLabel(r) }))} />
            </div>
          )}
          <Button variant="primary" type="submit" loading={invite.isPending} disabled={!email.trim()}>Send invitation</Button>
        </form>
        {error && <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 8 }}>{error}</div>}
        <div className="small" style={{ color: "var(--muted)", marginTop: 8 }}>
          They get an email with a link that works once and expires after 7 days. They choose their own password.
        </div>
      </Card>

      {isPending && <div className="small" style={{ color: "var(--muted)" }}>Loading the team…</div>}
      {isError && <ListLoadError what="the team" onRetry={() => refetch()} />}

      {data && (
        <>
          <Card padded={false}>
            <div className="tsCardHead"><div className="h3">Members</div><span className="small" style={{ color: "var(--muted)" }}>{activeMembers.length}</span></div>
            <div style={{ padding: "0 24px 12px" }}>
              {activeMembers.map((m) => {
                const actions = memberActions(user, data.you, m);
                return (
                <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border-soft)" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 13.5, display: "flex", alignItems: "center", gap: 8 }}>
                      {m.name}
                      {m.id === data.you && <Badge variant="neutral">You</Badge>}
                    </div>
                    <div className="small mono" style={{ color: "var(--muted)", overflowWrap: "anywhere" }}>{m.email}</div>
                  </div>
                  <span className="small" style={{ color: "var(--muted)" }}>Joined {formatDate(m.created_at)}</span>
                  {actions.changeRole ? (
                    <Select
                      aria-label={`Role of ${m.name}`}
                      value={m.role}
                      disabled={changeRole.isPending}
                      onChange={(e) => setChanging({ id: m.id, name: m.name, role: e.target.value })}
                      options={ROLES.map((r) => ({ value: r, label: roleLabel(r) }))}
                    />
                  ) : (
                    <Badge variant={roleBadgeVariant(m.role)}>{roleLabel(m.role)}</Badge>
                  )}
                  {actions.remove && <Button variant="ghost" size="sm" aria-label={`Remove ${m.name}`} onClick={() => { setMemberError(null); setRemoving(m); }}>Remove</Button>}
                </div>
                );
              })}
            </div>
          </Card>

          {removedMembers.length > 0 && (
            <Card padded={false}>
              <div className="tsCardHead"><div className="h3">Removed</div><span className="small" style={{ color: "var(--muted)" }}>{removedMembers.length}</span></div>
              <div style={{ padding: "0 24px 12px" }}>
                {removedMembers.map((m) => (
                  <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border-soft)" }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 500, fontSize: 13.5 }}>{m.name}</div>
                      <div className="small mono" style={{ color: "var(--muted)", overflowWrap: "anywhere" }}>{m.email}</div>
                    </div>
                    <span className="small" style={{ color: "var(--muted)" }}>{m.removed_at ? `Removed ${formatRelative(m.removed_at)}` : "Removed"}</span>
                    <Badge variant={roleBadgeVariant(m.role)}>{roleLabel(m.role)}</Badge>
                    {memberActions(user, data.you, m).restore && <Button variant="secondary" size="sm" aria-label={`Bring back ${m.name}`} onClick={() => { setMemberError(null); setRestoring(m); }}>Bring back</Button>}
                  </div>
                ))}
              </div>
            </Card>
          )}

          <Card padded={false}>
            <div className="tsCardHead"><div className="h3">Pending invitations</div><span className="small" style={{ color: "var(--muted)" }}>{data.invitations.length}</span></div>
            <div style={{ padding: "0 24px 12px" }}>
              {data.invitations.length === 0 && (
                <div className="small" style={{ color: "var(--muted)", padding: "10px 0", borderTop: "1px solid var(--border-soft)" }}>Nobody is waiting on an invitation.</div>
              )}
              {data.invitations.map((inv) => {
                const act = invitationActions(user, inv);
                return (
                <div key={inv.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border-soft)", flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: 13, overflowWrap: "anywhere" }}>{inv.email}</div>
                    <div className="small" style={{ color: "var(--muted)" }}>
                      Invited {formatRelative(inv.created_at)}{inv.invited_by_name ? ` by ${inv.invited_by_name}` : ""}
                      {" · "}{inv.expired ? "link expired" : `link expires ${formatDate(inv.expires_at)}`}
                    </div>
                  </div>
                  {inv.expired && <Badge variant="warning">Expired</Badge>}
                  <Badge variant={roleBadgeVariant(inv.role)}>{roleLabel(inv.role)}</Badge>
                  {act.sendAgain && <Button variant="secondary" size="sm" disabled={invite.isPending} onClick={() => send(inv.email, inv.role, true)}>Send again</Button>}
                  {act.withdraw && <Button variant="ghost" size="sm" onClick={() => { setWithdrawError(null); setWithdrawing(inv); }}>Withdraw</Button>}
                </div>
                );
              })}
            </div>
          </Card>
        </>
      )}

      <ConfirmDialog
        open={!!changing}
        title={`Make ${changing?.name ?? ""} ${roleName(changing?.role)}?`}
        confirmLabel="Change role"
        tone="primary"
        pending={changeRole.isPending}
        onClose={() => setChanging(null)}
        onConfirm={confirmChange}
      >
        {roleChangeNote(changing?.role ?? "")}
      </ConfirmDialog>

      <ConfirmDialog
        open={!!removing}
        title={`Remove ${removing?.name ?? ""}?`}
        confirmLabel="Remove member"
        cancelLabel="Keep them"
        pending={removeMember.isPending}
        error={memberError}
        onClose={() => setRemoving(null)}
        onConfirm={confirmRemove}
      >
        {removing && removalNotice(removing, data?.invitations ?? [], user?.name ?? "an admin").map((line) => <p key={line} style={{ margin: "0 0 8px" }}>{line}</p>)}
      </ConfirmDialog>

      <ConfirmDialog
        open={!!restoring}
        title={`Bring ${restoring?.name ?? ""} back?`}
        confirmLabel="Bring back"
        cancelLabel="Keep removed"
        tone="primary"
        pending={restoreMember.isPending}
        error={memberError}
        onClose={() => setRestoring(null)}
        onConfirm={confirmRestore}
      >
        {restoring?.name} can sign in again as {roleName(restoring?.role)}. Interviews that lost their interviewer stay &quot;Not assigned&quot; until you assign them, and the invitations that were withdrawn when they were removed stay withdrawn.
      </ConfirmDialog>

      <ConfirmDialog
        open={!!withdrawing}
        title={`Withdraw the invitation for ${withdrawing?.email ?? ""}?`}
        confirmLabel="Withdraw invitation"
        cancelLabel="Keep it"
        pending={revoke.isPending}
        error={withdrawError}
        onClose={() => setWithdrawing(null)}
        onConfirm={withdraw}
      >
        The link in the invitation email stops working. You can invite this address again later.
      </ConfirmDialog>
    </div>
  );
}
