export const runtime = "edge"
import { AuthLayout } from "@/components/(auth)/AuthLayout";
import { ForgotPassword } from "@/components/(auth)/ForgotPassword";

export default function ForgotPasswordPage() {
  return (
    <AuthLayout>
      <ForgotPassword />
    </AuthLayout>
  );
}
