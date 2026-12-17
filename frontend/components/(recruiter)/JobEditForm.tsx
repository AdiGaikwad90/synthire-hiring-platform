"use client";
import * as React from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/lib/icons";
import { Card, Button, Input, Textarea, Select, useToast } from "@/components/ui";
import { useJob, useUpdateJob } from "@/hooks/queries/useJobs";
import { EMPLOYMENT_TYPES, EXPERIENCE_LEVELS, EDUCATION_REQUIREMENTS, JOB_STATUSES } from "@/lib/job-labels";
import { jobUpdatePayload } from "@/lib/job-edit";
import { jobTitleProblem, skillProblem, type SkillList } from "@/lib/job-form";
import { ApiError, apiErrorMessage } from "@/lib/api";


export function JobEditForm({ jobId }: { jobId: string }) {
  const router = useRouter();
  const toast = useToast();
  const { data: job, isLoading } = useJob(jobId);
  const updateJob = useUpdateJob();
  // Set in the click itself: isPending arrives a render later, after a second click (SYN-111).
  const saving = React.useRef(false);

  const [form, setForm] = React.useState<any>(null);
  const [skillInput, setSkillInput] = React.useState("");
  const [niceInput, setNiceInput] = React.useState("");
  // The checks of Create job, on this form too (SYN-126).
  const [titleError, setTitleError] = React.useState<string | null>(null);
  // The skill field whose last "Add" was refused. The reason is worked out when the form is drawn, so it goes when it is no longer true.
  const [refused, setRefused] = React.useState<SkillList | null>(null);

  // Seed the form once from the fetched job. Functional update so a refetch
  // never clobbers edits in progress, and so the effect needn't depend on `form`.
  React.useEffect(() => {
    if (!job) return;
    setForm((prev: any) => prev ?? {
      title: job.title ?? "",
      department: job.department ?? "",
      location: job.location ?? "",
      employment_type: job.employment_type ?? "",
      experience_level: job.experience_level ?? "",
      salary_range: job.salary_range ?? "",
      description: job.description ?? "",
      required_skills: job.required_skills ?? [],
      nice_to_have_skills: job.nice_to_have_skills ?? [],
      min_years_experience: job.min_years_experience ?? "",
      education_requirement: job.education_requirement ?? "",
      status: job.status ?? "active",
    });
  }, [job]);

  if (isLoading) return <div className="tsPage"><div style={{ padding: 32, color: "var(--muted)" }}>Loading...</div></div>;
  if (!job || !form) return <div className="tsPage"><div style={{ padding: 32, color: "var(--muted)" }}>Job not found.</div></div>;

  const set = (key: string, val: any) => setForm((f: any) => ({ ...f, [key]: val }));

  const refusal = (type: SkillList, val: string) => (refused === type ? skillProblem(val, type, form) : null);

  const addSkill = (type: SkillList, val: string) => {
    // Not twice, and not in both lists: the same skill saved twice is shown twice on every screen that lists it (SYN-031).
    const problem = skillProblem(val, type, form);
    setRefused(problem ? type : null);
    if (problem || !val.trim()) return;
    set(type, [...form[type], val.trim()]);
    if (type === "required_skills") setSkillInput("");
    else setNiceInput("");
  };

  const removeSkill = (type: SkillList, skill: string) => {
    set(type, form[type].filter((s: string) => s !== skill));
  };

  const handleSave = () => {
    // Save is at the foot of the page and the title at its head, so the problem is also a message.
    const problem = jobTitleProblem(form.title);
    setTitleError(problem);
    if (problem) { toast({ message: problem, variant: "error" }); return; }
    // Every field is sent, so an emptied one is cleared, not kept (SYN-079).
    // Without the spaces around the title: that is how the check counts it.
    const data = jobUpdatePayload({ ...form, title: form.title.trim() });
    if (saving.current) return;
    saving.current = true;
    updateJob.mutate({ id: jobId, data }, {
      onSuccess: () => {
        toast({ message: "Job updated." });
        router.push(`/jobs/${jobId}`);
      },
      onError: (err) => { saving.current = false; toast({ message: err instanceof ApiError ? apiErrorMessage(err, "Failed to update job.") : "Failed to update job.", variant: "error" }); },
    });
  };

  return (
    <div className="tsPage">
      <div className="tsPage-head">
        <button className="tsBackBtn" onClick={() => router.push(`/jobs/${jobId}`)}>
          <Icon.ArrowLeft size={14} /> Back to job
        </button>
      </div>

      <div style={{ maxWidth: 680, display: "flex", flexDirection: "column", gap: 20 }}>
        <Card padded>
          <div className="h3" style={{ marginBottom: 16 }}>Edit job</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Input label="Job title" value={form.title} onChange={e => { setTitleError(null); set("title", e.target.value); }} placeholder="e.g. Senior Backend Engineer" error={titleError ?? undefined} />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Input label="Department" value={form.department} onChange={e => set("department", e.target.value)} placeholder="Engineering" />
              <Input label="Location" value={form.location} onChange={e => set("location", e.target.value)} placeholder="Remote / San Francisco" />
            </div>
            <Select
              label="Job status"
              value={form.status}
              onChange={e => set("status", e.target.value)}
              options={[...JOB_STATUSES]}
            />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Select
                label="Employment type"
                value={form.employment_type}
                onChange={e => set("employment_type", e.target.value)}
                options={[...EMPLOYMENT_TYPES]}
              />
              <Select
                label="Experience level"
                value={form.experience_level}
                onChange={e => set("experience_level", e.target.value)}
                options={[...EXPERIENCE_LEVELS]}
              />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Input label="Salary range" value={form.salary_range} onChange={e => set("salary_range", e.target.value)} placeholder="$120k – $160k" />
              <Input label="Min. years experience" type="number" value={form.min_years_experience} onChange={e => set("min_years_experience", e.target.value)} placeholder="3" />
            </div>
            <Select
              label="Education requirement"
              value={form.education_requirement}
              onChange={e => set("education_requirement", e.target.value)}
              // "No preference" is sent as null, which clears a saved requirement (SYN-079).
              options={[{ value: "", label: "No preference" }, ...EDUCATION_REQUIREMENTS]}
            />
            <Textarea label="Description" value={form.description} onChange={e => set("description", e.target.value)} rows={6} placeholder="Describe the role…" />
          </div>
        </Card>

        <Card padded>
          <div className="h4" style={{ marginBottom: 12 }}>Required skills</div>
          <div className="tsChips" style={{ marginBottom: 10 }}>
            {form.required_skills.map((s: string) => (
              <span key={s} className="tsChip tsChip-required" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Icon.Check size={10} stroke={3} />{s}
                <button onClick={() => removeSkill("required_skills", s)}><Icon.X size={10} /></button>
              </span>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <Input
              value={skillInput}
              onChange={e => { setRefused(null); setSkillInput(e.target.value); }}
              placeholder="Add skill…"
              onKeyDown={(e: React.KeyboardEvent) => e.key === "Enter" && addSkill("required_skills", skillInput)}
            />
            <Button variant="secondary" size="sm" onClick={() => addSkill("required_skills", skillInput)}>Add</Button>
          </div>
          {refusal("required_skills", skillInput) && <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 6 }}>{refusal("required_skills", skillInput)}</div>}
        </Card>

        <Card padded>
          <div className="h4" style={{ marginBottom: 12 }}>Nice-to-have skills</div>
          <div className="tsChips" style={{ marginBottom: 10 }}>
            {form.nice_to_have_skills.map((s: string) => (
              <span key={s} className="tsChip" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                {s}
                <button onClick={() => removeSkill("nice_to_have_skills", s)}><Icon.X size={10} /></button>
              </span>
            ))}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <Input
              value={niceInput}
              onChange={e => { setRefused(null); setNiceInput(e.target.value); }}
              placeholder="Add skill…"
              onKeyDown={(e: React.KeyboardEvent) => e.key === "Enter" && addSkill("nice_to_have_skills", niceInput)}
            />
            <Button variant="secondary" size="sm" onClick={() => addSkill("nice_to_have_skills", niceInput)}>Add</Button>
          </div>
          {refusal("nice_to_have_skills", niceInput) && <div className="small" role="alert" style={{ color: "var(--danger)", marginTop: 6 }}>{refusal("nice_to_have_skills", niceInput)}</div>}
        </Card>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
          <Button variant="ghost" onClick={() => router.push(`/jobs/${jobId}`)}>Cancel</Button>
          <Button variant="primary" onClick={handleSave} disabled={updateJob.isPending}>
            {updateJob.isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>
    </div>
  );
}
