"use client";
export const runtime = "edge"
import * as React from "react";
import { useRouter } from "next/navigation";
import { Navigation } from "@/components/shared/Navigation";
import { useAuth } from "@/context/AuthContext";
import { hasCompanyScope } from "@/lib/permissions";

export default function InterviewerLayout({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const router = useRouter();

  React.useEffect(() => {
    if (!isLoading && hasCompanyScope(user, 'candidates.read')) {
      // Allow recruiters to access interview conduct pages, and their own account page (SYN-091)
      const { pathname } = window.location;
      if (!pathname.startsWith('/interviews/') && pathname !== '/account') {
        router.replace('/dashboard');
      }
    }
  }, [user, isLoading, router]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", background: "var(--bg)" }}>
      <Navigation />
      {children}
    </div>
  );
}
