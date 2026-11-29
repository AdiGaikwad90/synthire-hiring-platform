"use client";
import * as React from "react";
import Link from "next/link";
import { Icon } from "@/lib/icons";
import { Button, Input } from "@/components/ui";
import { useRequestPasswordReset } from "@/hooks/queries/usePasswordReset";
import { apiErrorMessage } from "@/lib/api";

/**
 * Asks for a link to reset a forgotten password (SYN-045). The answer is the
 * same whether or not the address has an account, so the page says "if" — it
 * must not confirm which addresses are registered.
 */
export function ForgotPassword() {
  const [email, setEmail] = React.useState("");
  const request = useRequestPasswordReset();
  const ready = /\S+@\S+\.\S+/.test(email.trim());

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || request.isPending) return;
    request.mutate(email.trim());
  };

  if (request.isSuccess) {
    return (
      <div className="tsLogin-form">
        <div className="tsLogin-formH">Check your email</div>
        <div className="tsLogin-formSub" role="status">
          If <span className="mono">{email.trim()}</span> has a Synthire account, a link to reset its password is on the way.
          The link works once and expires in 60 minutes.
        </div>
        <div className="small" style={{ color: "var(--muted)" }}>
          No email after a few minutes? Check the spam folder and the spelling of the address.
          Only the newest link works, and an address can ask for three links an hour.
        </div>
        <div className="small" style={{ marginTop: 16 }}>
          <Link href="/login" style={{ color: "var(--primary-3)" }}>Back to sign in</Link>
        </div>
      </div>
    );
  }

  return (
    <form className="tsLogin-form" onSubmit={submit}>
      <div className="tsLogin-formH">Forgot your password?</div>
      <div className="tsLogin-formSub">Enter the email address of your account. We send it a link to choose a new password.</div>

      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Input
          label="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          icon={<Icon.Mail size={14} />}
          type="email"
          placeholder="you@company.com"
          autoComplete="email"
          maxLength={254}
          required
        />

        <Button variant="primary" size="lg" loading={request.isPending} type="submit" disabled={!ready} style={{ width: "100%", justifyContent: "center" }}>
          Send reset link
        </Button>

        {request.isError && (
          <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>
            {apiErrorMessage(request.error, "The request could not be sent. Check your connection and try again.")}
          </div>
        )}

        <div className="small">
          Remembered it? <Link href="/login" style={{ color: "var(--primary-3)" }}>Sign in</Link>
        </div>
      </div>
    </form>
  );
}
