export const runtime = "edge"
import { Account } from "@/components/shared/Account";

// Every role's own account: name and sign-in address (SYN-091).
export default function AccountPage() {
  return <Account />;
}
