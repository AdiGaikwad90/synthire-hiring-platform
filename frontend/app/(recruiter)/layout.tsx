"use client";
export const runtime = "edge"
import * as React from "react";
import { Sidebar } from "@/components/shared/Sidebar";
import { Navigation } from "@/components/shared/Navigation";
import { CommandPalette } from "@/components/shared/CommandPalette";
import { useRouter } from "next/navigation";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { NARROW_SCREEN } from "@/lib/screen";
import { useAuth } from "@/context/AuthContext";
import { can, hasCompanyScope } from "@/lib/permissions";

export default function RecruiterLayout({ children }: { children: React.ReactNode }) {
  // A member whose role changed to interviewer while one of these pages was open: middleware.ts let
  // the load through on the old cookie, and the API refuses the page's requests (SYN-166). Only once
  // the user's permissions are known — a user saved before the API sent them holds nothing yet.
  const { user, isLoading } = useAuth();
  const router = useRouter();
  React.useEffect(() => {
    if (!isLoading && can(user, 'account.self') && !hasCompanyScope(user, 'candidates.read')) router.replace('/interviewer');
  }, [user, isLoading, router]);

  // On a narrow screen (a tablet held upright) the sidebar starts collapsed: at its full
  // width it leaves a page 520 px (SYN-155). The button still opens and closes it. What
  // the user chose holds until the screen goes from narrow to wide or back.
  const narrow = useMediaQuery(NARROW_SCREEN);
  const [chosen, setChosen] = React.useState<boolean | null>(null);
  React.useEffect(() => setChosen(null), [narrow]);
  const collapsed = chosen ?? narrow;
  const [paletteOpen, setPaletteOpen] = React.useState(false);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className={`tsApp ${collapsed ? "tsApp-collapsed" : ""}`}>
      <Sidebar collapsed={collapsed} onToggle={() => setChosen(!collapsed)} />
      <div className="tsMain">
        <Navigation onSearchClick={() => setPaletteOpen(true)} />
        {children}
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
