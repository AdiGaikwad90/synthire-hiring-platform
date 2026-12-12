"use client";
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Button } from "@/components/ui";
import { useConfirmEmailChange } from "@/hooks/queries/useAccount";
import { apiErrorMessage } from "@/lib/api";

/**
 * The page the link sent to a new address opens (SYN-091). The change is made
 * by a click, not when the page loads: some mail systems open every link in an
 * email to scan it. No session is needed — the token is the credential.
 */
export function ConfirmEmail() {
  const { token } = useParams() as { token: string };
  const confirm = useConfirmEmailChange();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirm.isPending && !confirm.isSuccess) confirm.mutate(token);
  };

  if (confirm.isSuccess) {
    return (
      <div className="tsLogin-form">
        <div className="tsLogin-formH">Your address is changed</div>
        <div className="tsLogin-formSub" role="status">
          You now sign in with <span className="mono">{confirm.data.email}</span>. Your password is the same.
        </div>
        <div className="small"><Link href="/login" style={{ color: "var(--primary-3)" }}>Sign in</Link></div>
      </div>
    );
  }

  return (
    <form className="tsLogin-form" onSubmit={submit}>
      <div className="tsLogin-formH">Confirm your new address</div>
      <div className="tsLogin-formSub">This makes the address this link was sent to the one you sign in with.</div>
      <Button variant="primary" size="lg" type="submit" loading={confirm.isPending} style={{ width: "100%", justifyContent: "center" }}>
        Confirm my new address
      </Button>
      {confirm.isError && (
        <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>
          {apiErrorMessage(confirm.error, "The address could not be changed. Check your connection and try again.")}
        </div>
      )}
    </form>
  );
}
