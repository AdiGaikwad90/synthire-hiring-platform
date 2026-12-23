"use client";
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Button, Input } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { hasCompanyScope } from "@/lib/permissions";
import { useInvitation } from "@/hooks/queries/useTeam";
import { apiErrorMessage } from "@/lib/api";
import { roleName } from "@/lib/roles";

/**
 * The page an invitation link opens (SYN-003). The invitee has no account
 * yet: they choose a name and a password here and are signed in with the
 * role of the invitation, in the inviting company. The email address is the invitation's
 * and cannot be changed.
 */
export function AcceptInvite() {
  const { token } = useParams() as { token: string };
  const { acceptInvite, user: signedIn } = useAuth();
  const { data: invitation, isPending, error } = useInvitation(token);
  const [name, setName] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const ready = name.trim().length > 0 && password.length >= 8;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const user = await acceptInvite(token, name.trim(), password);
      // A full navigation: every screen then starts from the new session.
      window.location.replace(hasCompanyScope(user, "candidates.read") ? "/dashboard" : "/interviewer");
    } catch (err) {
      setSubmitError(apiErrorMessage(err, "The invitation could not be accepted. Try again."));
      setSubmitting(false);
    }
  };

  if (isPending) {
    return <div className="tsLogin-form"><div className="tsLogin-formSub">Checking your invitation…</div></div>;
  }

  if (error || !invitation) {
    return (
      <div className="tsLogin-form">
        <div className="tsLogin-formH">This invitation cannot be used</div>
        <div className="tsLogin-formSub" role="alert">{apiErrorMessage(error, "The invitation could not be loaded. Check your connection and open the link again.")}</div>
        <div className="small" style={{ marginTop: 16 }}>
          Already have an account? <Link href="/login" style={{ color: "var(--primary-3)" }}>Sign in</Link>
        </div>
      </div>
    );
  }

  return (
    <form className="tsLogin-form" onSubmit={submit}>
      <div className="tsLogin-formH">Join {invitation.company_name}</div>
      <div className="tsLogin-formSub">
        {invitation.invited_by ? `${invitation.invited_by} invited you` : "You are invited"} to join as {roleName(invitation.role)}.
      </div>

      {/* Someone else's session in this browser: say what accepting will do to it. */}
      {signedIn && signedIn.email !== invitation.email && (
        <div className="small" role="status" style={{ color: "var(--muted)", marginBottom: 12 }}>
          You are signed in as <span className="mono">{signedIn.email}</span>. Accepting creates a separate account for the address below and signs this browser in to it.
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Input label="Email" value={invitation.email} icon={<Icon.Mail size={14} />} readOnly disabled />
        <Input
          label="Full name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          icon={<Icon.Users size={14} />}
          placeholder="Jane Smith"
          maxLength={100}
          autoComplete="name"
          required
        />
        <Input
          label="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          icon={<Icon.Lock size={14} />}
          type="password"
          placeholder="At least 8 characters"
          autoComplete="new-password"
          minLength={8}
          required
        />

        <Button variant="primary" size="lg" loading={submitting} type="submit" disabled={!ready} style={{ width: "100%", justifyContent: "center" }}>
          Accept and sign in
        </Button>

        {submitError && <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{submitError}</div>}
      </div>
    </form>
  );
}
