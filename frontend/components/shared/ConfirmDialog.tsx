"use client";
import * as React from "react";
import { Button, Modal } from "@/components/ui";

/**
 * A confirmation step before an action with a consequence: one that loses
 * something (`danger`, the default) or one that changes access (`primary`, a
 * role change or "Bring back"). Says what will
 * happen (children), shows the server's refusal in place when there is one,
 * and cannot be closed while the action runs.
 */
export function ConfirmDialog({ open, title, children, confirmLabel, cancelLabel = "Cancel", tone = "danger", pending, error, onConfirm, onClose }: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** `danger` (the default) for an action that loses something; `primary` for one that does not. */
  tone?: "danger" | "primary";
  pending?: boolean;
  /** Why the last attempt was refused, in the server's words. */
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={() => { if (!pending) onClose(); }}
      width={460}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={pending}>{cancelLabel}</Button>
          <Button variant={tone} loading={pending} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      }
    >
      <div className="small" style={{ color: "var(--text-2)", lineHeight: 1.6 }}>{children}</div>
      {error && <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 12 }}>{error}</div>}
    </Modal>
  );
}
