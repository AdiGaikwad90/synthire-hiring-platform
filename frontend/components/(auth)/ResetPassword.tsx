"use client";
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Button, Input } from "@/components/ui";
import { useResetLink, useResetPassword } from "@/hooks/queries/usePasswordReset";
import { apiErrorMessage } from "@/lib/api";
import { removeToken } from "@/lib/auth";

/**
 * The page a reset link opens (SYN-045). It checks the link first, so an
 * expired one says so before a password is typed. A new password signs every
 * other session out; the user then signs in with it — no session starts here.
 */
export function ResetPassword() {
  const { token } = useParams() as { token: string };
  const link = useResetLink(token);
  const reset = useResetPassword();
  const [password, setPassword] = React.useState("");
  const [again, setAgain] = React.useState("");

  const mismatch = again.length > 0 && again !== password;
  const ready = password.length >= 8 && again === password;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || reset.isPending) return;
    reset.mutate({ token, password }, {
      onSuccess: () => {
        // The reset ended every session on the server. Drop this browser's too:
        // its access token would still pass for a few minutes, and the login
        // page would forward a "signed-in" visitor straight past the notice.
        removeToken();
        // A full navigation: the login page starts clean, with the notice.
        window.location.replace("/login?reset=1");
      },
    });
  };

  if (link.isPending) {
    return <div className="tsLogin-form"><div className="tsLogin-formSub">Checking your link…</div></div>;
  }

  if (link.error || !link.data) {
    return (
      <div className="tsLogin-form">
        <div className="tsLogin-formH">This link cannot be used</div>
        <div className="tsLogin-formSub" role="alert">
          {apiErrorMessage(link.error, "The link could not be checked. Check your connection and open it again.")}
        </div>
        <div className="small">
          <Link href="/forgot-password" style={{ color: "var(--primary-3)" }}>Ask for a new link</Link>
          {" · "}
          <Link href="/login" style={{ color: "var(--primary-3)" }}>Sign in</Link>
        </div>
      </div>
    );
  }

  return (
    <form className="tsLogin-form" onSubmit={submit}>
      <div className="tsLogin-formH">Choose a new password</div>
      <div className="tsLogin-formSub">
        For <span className="mono">{link.data.email}</span>. Every device that is signed in to this account is signed out.
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <Input
          label="New password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          icon={<Icon.Lock size={14} />}
          type="password"
          placeholder="At least 8 characters"
          autoComplete="new-password"
          minLength={8}
          maxLength={200}
          required
        />
        <Input
          label="New password again"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
          icon={<Icon.Lock size={14} />}
          type="password"
          autoComplete="new-password"
          maxLength={200}
          error={mismatch ? "The two passwords are not the same" : undefined}
          required
        />

        <Button variant="primary" size="lg" loading={reset.isPending || reset.isSuccess} type="submit" disabled={!ready} style={{ width: "100%", justifyContent: "center" }}>
          Change password
        </Button>

        {reset.isError && (
          <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>
            {apiErrorMessage(reset.error, "The password could not be changed. Try again.")}
            {" "}
            <Link href="/forgot-password" style={{ color: "var(--primary-3)" }}>Ask for a new link</Link>
          </div>
        )}
      </div>
    </form>
  );
}
