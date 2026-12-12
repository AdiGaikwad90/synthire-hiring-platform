"use client";
import * as React from "react";
import { Icon } from "@/lib/icons";
import { Button, Card, Input, useToast } from "@/components/ui";
import { useAuth } from "@/context/AuthContext";
import { useRename, useRequestEmailChange } from "@/hooks/queries/useAccount";
import { apiErrorMessage } from "@/lib/api";

/**
 * /account, for every role (SYN-091): the user's own name, and their sign-in
 * address. A new address changes only when the link sent to it is opened
 * (`/confirm-email/<token>`), and asking for one needs the current password.
 */
export function Account() {
  const { user, rememberUser } = useAuth();
  const toast = useToast();
  const rename = useRename();
  const askChange = useRequestEmailChange();
  const [name, setName] = React.useState<string | null>(null);
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [sentTo, setSentTo] = React.useState<string | null>(null);

  if (!user) return <div className="tsPage"><div style={{ color: "var(--muted)" }}>Loading…</div></div>;

  // The field starts with the stored name; null means "not edited yet".
  const nameValue = name ?? user.name;
  const nameChanged = nameValue.trim() !== "" && nameValue.trim() !== user.name;

  const saveName = (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameChanged || rename.isPending) return;
    rename.mutate(nameValue.trim(), {
      onSuccess: (u) => { rememberUser(u); setName(null); toast({ message: "Your name was changed." }); },
    });
  };

  const requestChange = (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password || askChange.isPending) return;
    askChange.mutate({ email: email.trim(), password }, {
      onSuccess: () => { setSentTo(email.trim().toLowerCase()); setEmail(""); setPassword(""); },
    });
  };

  return (
    <div className="tsPage" style={{ maxWidth: 760, width: "100%", margin: "0 auto" }}>
      <div className="tsPage-head">
        <div className="tsPage-headMain">
          <div className="h1">Account</div>
          <div className="small" style={{ color: "var(--muted)" }}>Your name and the address you sign in with.</div>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <Card padded>
          <form onSubmit={saveName} style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <Input label="Name" value={nameValue} onChange={(e) => { setName(e.target.value); rename.reset(); }} maxLength={100} autoComplete="name" required />
            </div>
            <Button variant="primary" type="submit" loading={rename.isPending} disabled={!nameChanged}>Save name</Button>
          </form>
          {rename.isError && <div role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{apiErrorMessage(rename.error, "Your name could not be changed. Try again.")}</div>}
        </Card>

        <Card padded>
          <div style={{ fontWeight: 500, marginBottom: 4 }}>Sign-in address</div>
          <div className="small" style={{ color: "var(--muted)", marginBottom: 16 }}>
            Now <span className="mono">{user.email}</span>. To change it, enter the new address and your password. We send a link to the new address; your address changes when you open it, within 60 minutes. We then tell your old address.
          </div>
          <form onSubmit={requestChange} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Input label="New address" type="email" value={email} onChange={(e) => { setEmail(e.target.value); askChange.reset(); }} icon={<Icon.Mail size={14} />} placeholder="name@company.com" autoComplete="email" maxLength={254} required />
            <Input label="Current password" type="password" value={password} onChange={(e) => { setPassword(e.target.value); askChange.reset(); }} icon={<Icon.Lock size={14} />} autoComplete="current-password" maxLength={200} required />
            <div>
              <Button variant="primary" type="submit" loading={askChange.isPending} disabled={!email.trim() || !password}>Send confirmation link</Button>
            </div>
          </form>
          {askChange.isError && <div role="alert" style={{ color: "var(--danger)", fontSize: 13, marginTop: 8 }}>{apiErrorMessage(askChange.error, "The link could not be sent. Try again.")}</div>}
          {sentTo && !askChange.isError && (
            <div role="status" className="small" style={{ marginTop: 12 }}>
              A link is on its way to <span className="mono">{sentTo}</span>. Open it within 60 minutes to make that your sign-in address. Until then you sign in with <span className="mono">{user.email}</span>.
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
