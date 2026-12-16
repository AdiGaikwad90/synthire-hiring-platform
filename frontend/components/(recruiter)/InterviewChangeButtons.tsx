"use client";
import * as React from "react";
import { Button, Input, Modal, useToast } from "@/components/ui";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useCancelInterview, useRescheduleInterview } from "@/hooks/queries/useInterviews";
import { apiErrorMessage, type ApiInterview } from "@/lib/api";
import { formatInZone, fromLocalInput, resolveTimeZone, toLocalInput } from "@/lib/timezones";
import { releaseSoon } from "@/lib/utils";

/**
 * SYN-110 — a recruiter cancels or moves a scheduled interview. The API emails
 * the candidate and the interviewer, and the reminders follow. The new time is
 * picked in the interview's own zone, the one its emails are written in.
 */
export function InterviewChangeButtons({ interview }: { interview: ApiInterview }) {
  const toast = useToast();
  const cancel = useCancelInterview(interview.id);
  const reschedule = useRescheduleInterview(interview.id);
  // Set in the click itself: isPending arrives a render later, after a second click (SYN-111).
  const sending = React.useRef(false);

  const zone = resolveTimeZone(interview.timezone ?? undefined);
  const [confirming, setConfirming] = React.useState(false);
  const [cancelError, setCancelError] = React.useState<string | null>(null);
  const [moving, setMoving] = React.useState(false);
  const [when, setWhen] = React.useState("");
  const [moveError, setMoveError] = React.useState<string | null>(null);

  const instant = fromLocalInput(when, zone);
  const past = instant !== null && instant.getTime() <= Date.now();
  const unchanged = instant !== null && instant.getTime() === Date.parse(interview.scheduled_at);

  const doCancel = () => {
    if (sending.current) return;
    sending.current = true;
    setCancelError(null);
    cancel.mutate(undefined, {
      onSuccess: () => {
        releaseSoon(sending);
        setConfirming(false);
        toast({ message: "Interview cancelled. The candidate and the interviewer are emailed." });
      },
      onError: (e) => { sending.current = false; setCancelError(apiErrorMessage(e, "The interview could not be cancelled.")); },
    });
  };

  const doMove = () => {
    if (!instant || past || unchanged || sending.current) return;
    sending.current = true;
    setMoveError(null);
    reschedule.mutate({ scheduled_at: instant.toISOString() }, {
      onSuccess: () => {
        releaseSoon(sending);
        setMoving(false);
        toast({ message: "Interview moved. The candidate and the interviewer are emailed the new time." });
      },
      onError: (e) => { sending.current = false; setMoveError(apiErrorMessage(e, "The interview could not be moved.")); },
    });
  };

  return (
    <>
      <Button variant="secondary" onClick={() => { setWhen(toLocalInput(new Date(interview.scheduled_at), zone)); setMoveError(null); setMoving(true); }}>
        Reschedule
      </Button>
      <Button variant="ghost" onClick={() => { setCancelError(null); setConfirming(true); }}>
        Cancel interview
      </Button>

      <ConfirmDialog
        open={confirming}
        title="Cancel this interview?"
        confirmLabel="Cancel interview"
        cancelLabel="Keep it"
        pending={cancel.isPending}
        error={cancelError}
        onConfirm={doCancel}
        onClose={() => setConfirming(false)}
      >
        The candidate and the interviewer are emailed that it is cancelled, and no reminder goes out.
        The candidate stays at their stage: move them yourself if that should change.
      </ConfirmDialog>

      <Modal
        open={moving}
        onClose={() => { if (!reschedule.isPending) setMoving(false); }}
        title="Reschedule interview"
        width={460}
        footer={
          <>
            <Button variant="ghost" onClick={() => setMoving(false)} disabled={reschedule.isPending}>Close</Button>
            <Button variant="primary" loading={reschedule.isPending} disabled={!instant || past || unchanged} onClick={doMove}>
              Move interview
            </Button>
          </>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="small" style={{ color: "var(--text-2)" }}>
            Now: {formatInZone(new Date(interview.scheduled_at), zone)}
          </div>
          <Input
            label="New date and time"
            type="datetime-local"
            value={when}
            onChange={(e) => setWhen(e.target.value)}
            hint={`In ${zone}, the zone this interview's emails use. The candidate and the interviewer are emailed the new time.`}
            error={past ? "That time has already passed — pick a later one." : undefined}
          />
          {moveError && <div role="alert" className="small" style={{ color: "var(--danger)" }}>{moveError}</div>}
        </div>
      </Modal>
    </>
  );
}
