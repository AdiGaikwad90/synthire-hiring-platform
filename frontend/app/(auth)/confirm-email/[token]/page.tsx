export const runtime = "edge"
import { AuthLayout } from "@/components/(auth)/AuthLayout";
import { ConfirmEmail } from "@/components/(auth)/ConfirmEmail";

export default function ConfirmEmailPage() {
  return (
    <AuthLayout>
      <ConfirmEmail />
    </AuthLayout>
  );
}
