"use client";
import * as React from "react";
import { Icon } from "@/lib/icons";
import { Badge, Button, Card, Input, useToast } from "@/components/ui";
import { useTeam, useInviteMember, useRevokeInvitation } from "@/hooks/queries/useTeam";
import { ListLoadError } from "@/components/shared/ListLoadError";
import { apiErrorMessage } from "@/lib/api";
import { formatDate, formatRelative, releaseSoon } from "@/lib/utils";

const ROLE_LABEL: Record<string, string> = { recruiter: "Recruiter", interviewer: "Interviewer", admin: "Admin" };

/**
 * Settings → Team members (SYN-003): who is in the company, who has been
 * invited, and the form that invites an interviewer by email.
 */
export function TeamSettings() {
  const toast = useToast();
  const { data, isPending, isError, refetch } = useTeam();
  const invite = useInviteMember();
  const revoke = useRevokeInvitation();
  const [email, setEmail] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  // Set in the click itself: isPending arrives a render later, after a second click (SYN-111).
  // "Send again" stays in its row, so after a success the ref is released a moment later.
  const sending = React.useRef(false);
  const send = (address: string, again = false) => {
    if (sending.current) return;
    sending.current = true;
    setError(null);
    invite.mutate(address, {
      onSuccess: (inv) => { releaseSoon(sending); toast({ message: `${again ? "A new invitation" : "Invitation"} sent to ${inv.email}.` }); if (!again) setEmail(""); },
      onError: (err) => {
        sending.current = false;
        if (again) toast({ message: apiErrorMessage(err, "The invitation could not be sent."), variant: "error" });
        else setError(apiErrorMessage(err, "The invitation could not be sent."));
      },
    });
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (email.trim() && !invite.isPending) send(email.trim());
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <div className="h2" style={{ fontSize: 18, marginBottom: 4 }}>Team members</div>
        <div className="small" style={{ color: "var(--muted)" }}>
          Interviewers see only the interviews assigned to them, with that candidate and job. Recruiters see everything.
        </div>
      </div>

      <Card padded>
        <form onSubmit={submit} style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 240 }}>
            <Input
              label="Invite an interviewer"
              type="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setError(null); }}
              icon={<Icon.Mail size={14} />}
              placeholder="name@company.com"
              required
            />
          </div>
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
            <div className="tsCardHead"><div className="h3">Members</div><span className="small" style={{ color: "var(--muted)" }}>{data.members.length}</span></div>
            <div style={{ padding: "0 24px 12px" }}>
              {data.members.map((m) => (
                <div key={m.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border-soft)" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 500, fontSize: 13.5 }}>{m.name}</div>
                    <div className="small mono" style={{ color: "var(--muted)", overflowWrap: "anywhere" }}>{m.email}</div>
                  </div>
                  <span className="small" style={{ color: "var(--muted)" }}>Joined {formatDate(m.created_at)}</span>
                  <Badge variant={m.role === "interviewer" ? "neutral" : "primary"}>{ROLE_LABEL[m.role] ?? m.role}</Badge>
                </div>
              ))}
            </div>
          </Card>

          <Card padded={false}>
            <div className="tsCardHead"><div className="h3">Pending invitations</div><span className="small" style={{ color: "var(--muted)" }}>{data.invitations.length}</span></div>
            <div style={{ padding: "0 24px 12px" }}>
              {data.invitations.length === 0 && (
                <div className="small" style={{ color: "var(--muted)", padding: "10px 0", borderTop: "1px solid var(--border-soft)" }}>Nobody is waiting on an invitation.</div>
              )}
              {data.invitations.map((inv) => (
                <div key={inv.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid var(--border-soft)", flexWrap: "wrap" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="mono" style={{ fontSize: 13, overflowWrap: "anywhere" }}>{inv.email}</div>
                    <div className="small" style={{ color: "var(--muted)" }}>
                      Invited {formatRelative(inv.created_at)}{inv.invited_by_name ? ` by ${inv.invited_by_name}` : ""}
                      {" · "}{inv.expired ? "link expired" : `link expires ${formatDate(inv.expires_at)}`}
                    </div>
                  </div>
                  {inv.expired && <Badge variant="warning">Expired</Badge>}
                  <Button variant="secondary" size="sm" disabled={invite.isPending} onClick={() => send(inv.email, true)}>Send again</Button>
                  <Button variant="ghost" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate(inv.id, {
                    onSuccess: () => toast({ message: `The invitation for ${inv.email} was withdrawn.`, variant: "info" }),
                    onError: (err) => toast({ message: apiErrorMessage(err, "The invitation could not be withdrawn."), variant: "error" }),
                  })}>Withdraw</Button>
                </div>
              ))}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
