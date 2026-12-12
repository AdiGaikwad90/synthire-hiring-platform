export const runtime = "edge"
import { AuthLayout } from "@/components/(auth)/AuthLayout";
import { AcceptInvite } from "@/components/(auth)/AcceptInvite";

export default function InvitePage() {
  return (
    <AuthLayout
      heading={
        <>
          Join your team on <span className="ai-text">Synthire</span>
        </>
      }
      subtitle="See the interviews assigned to you, read each candidate's resume, and record your feedback."
      points={false}
    >
      <AcceptInvite />
    </AuthLayout>
  );
}
