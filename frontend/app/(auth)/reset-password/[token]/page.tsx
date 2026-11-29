export const runtime = "edge"
import { AuthLayout } from "@/components/(auth)/AuthLayout";
import { ResetPassword } from "@/components/(auth)/ResetPassword";

export default function ResetPasswordPage() {
  return (
    <AuthLayout>
      <ResetPassword />
    </AuthLayout>
  );
}
