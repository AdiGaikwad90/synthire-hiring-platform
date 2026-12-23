"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Badge, Button, Card, IconButton, useToast } from "@/components/ui";
import { ConfirmDialog } from "@/components/shared/ConfirmDialog";
import { useAddAnyway, useDeleteCandidate } from "@/hooks/queries/useCandidates";
import { useAuth } from "@/context/AuthContext";
import { can } from "@/lib/permissions";
import { apiErrorMessage, type ApiCandidate } from "@/lib/api";
import { failedUploadPage } from "@/lib/failed-upload";
import { jobTabHref } from "@/lib/job-tab";
import { downloadResume, pdfFrameUrl } from "@/lib/resume-file";
import { DocxPreview } from "@/components/shared/DocxPreview";
import { formatDateTime, guardedBy } from "@/lib/utils";

/**
 * The page of a resume whose processing failed (SYN-128). It is not a
 * candidate (SYN-008), so it gets none of the candidate page: it says what
 * failed, shows the file, and offers what applies — "Add anyway" for a file
 * the document check refused (SYN-106), and removal.
 *
 * `fileUrl`, `fileBlob` and `fileError` come from the candidate page, which loads
 * the file: a PDF as an address for a frame, any other file as the file itself.
 */
export function FailedUploadView({ upload, jobTitle, fileUrl, fileBlob, fileError }: {
  upload: ApiCandidate;
  jobTitle?: string;
  fileUrl: string | null;
  fileBlob: Blob | null;
  fileError: string | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const { user } = useAuth();
  const add = useAddAnyway();
  const remove = useDeleteCandidate();
  const [confirming, setConfirming] = React.useState(false);
  const [removeError, setRemoveError] = React.useState<string | null>(null);
  // A file that is not a PDF is a .docx or another ZIP, such as a spreadsheet. It is
  // tried as pages (SYN-159); `noPages` is set when it cannot be drawn as pages.
  const [noPages, setNoPages] = React.useState(false);
  // Refs, not isPending: that value comes a render after the click (SYN-111).
  const adding = React.useRef(false);
  const removing = React.useRef(false);

  const page = failedUploadPage(upload);
  const canAct = can(user, 'candidates.write');
  const back = upload.job_id ? jobTabHref(upload.job_id, 'candidates') : "/candidates";

  const addAnyway = () => {
    if (adding.current) return;
    adding.current = true;
    // The page stays until the candidate is loaded again, so the ref is held a moment after a success.
    add.mutate(upload.id, guardedBy(adding, {
      onSuccess: () => toast({ message: "Sent for processing. It now shows with the job's candidates." }),
      onError: (e) => toast({ message: `Could not add it: ${apiErrorMessage(e, "please try again")}`, variant: "error" }),
    }));
  };

  const removeIt = () => {
    if (removing.current) return;
    removing.current = true;
    // The page moves to the job after a success, so the ref is cleared only on a failure.
    remove.mutate(upload.id, {
      onSuccess: () => {
        toast({ message: "Failed upload removed." });
        router.push(back);
      },
      onError: (e) => {
        removing.current = false;
        setRemoveError(apiErrorMessage(e, "The failed upload could not be removed."));
      },
    });
  };

  const download = () => {
    if (!page.file) return;
    downloadResume(upload.id, page.file.filename).catch((e) =>
      toast({ message: `Could not download the file: ${apiErrorMessage(e, "please try again")}`, variant: "error" }));
  };

  return (
    <div className="tsCD">
      <div className="tsCD-header">
        <div className="tsCD-who">
          <IconButton icon={<Icon.ArrowLeft size={16}/>} label="Back to candidates" onClick={() => router.push(back)} />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: "4px 10px", flexWrap: "wrap" }}>
              <div className="h2" style={{ fontSize: 20 }}>Failed upload</div>
              <Badge variant="danger">Not a candidate</Badge>
            </div>
            <div className="small" style={{ color: "var(--muted)" }}>
              Uploaded {formatDateTime(upload.created_at)}
              {jobTitle && <> · Job: <span style={{ color: "var(--text-2)", fontWeight: 500 }}>{jobTitle}</span></>}
            </div>
          </div>
        </div>
        <div className="tsCD-actions">
          {canAct && upload.can_add_anyway && (
            <Button variant="secondary" icon={<Icon.Plus size={14}/>} title="Process this file as a resume" loading={add.isPending} onClick={addAnyway}>
              Add anyway
            </Button>
          )}
          {canAct && (
            <Button variant="ghost" icon={<Icon.Trash size={14}/>} onClick={() => { setRemoveError(null); setConfirming(true); }}>
              Remove
            </Button>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirming}
        title="Remove this failed upload?"
        confirmLabel="Remove"
        cancelLabel="Keep it"
        pending={remove.isPending}
        error={removeError}
        onClose={() => setConfirming(false)}
        onConfirm={removeIt}
      >
        The stored file is deleted with it. To try again, upload the resume once more.
      </ConfirmDialog>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 24 }}>
        <div style={{ maxWidth: 960, margin: "0 auto", display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="tsFlagBox" style={{ background: "var(--danger-bg)", borderColor: "var(--danger-border)" }}>
            <div className="tiny" style={{ color: "var(--danger)", display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
              <Icon.AlertTriangle size={12}/> What went wrong
            </div>
            <div style={{ fontSize: 14, overflowWrap: "anywhere" }}>{page.reason}</div>
            <div className="small" style={{ color: "var(--text-2)", marginTop: 6 }}>{page.advice}</div>
            {page.nameRead && (
              <div className="small" style={{ color: "var(--muted)", marginTop: 6, overflowWrap: "anywhere" }}>
                Name read from the file: {page.nameRead}
              </div>
            )}
          </div>

          <Card padded={false}>
            <div className="tsCardHead" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <div>
                <div className="h3">The uploaded file</div>
                {page.fileName && (
                  <div className="small" style={{ color: "var(--muted)", overflowWrap: "anywhere" }}>{page.fileName}</div>
                )}
              </div>
              {page.file && (
                <Button variant="secondary" size="sm" icon={<Icon.Download size={12}/>} onClick={download}>Download file</Button>
              )}
            </div>
            <div style={{ padding: "0 24px 22px" }}>
              {!page.file ? (
                <div className="small" style={{ color: "var(--muted)" }}>The file was not stored, so there is nothing to view.</div>
              ) : page.file.preview && fileUrl ? (
                <iframe src={pdfFrameUrl(fileUrl)} title="The uploaded file" style={{ width: "100%", height: "70vh", border: "1px solid var(--border)", borderRadius: 8, display: "block" }}/>
              ) : page.file.preview || fileError || noPages ? (
                <div className="small" style={{ color: "var(--muted)" }}>
                  {fileError ? "The file could not be loaded. Download it to check it."
                    : !page.file.preview ? "This file cannot be shown here. Download it to check it."
                    : "Loading the file…"}
                </div>
              ) : (
                <DocxPreview file={fileBlob} title="The uploaded file" onFail={() => setNoPages(true)}
                  style={{ height: "70vh", border: "1px solid var(--border)", borderRadius: 8 }}/>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
