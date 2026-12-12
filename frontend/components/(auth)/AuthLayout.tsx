"use client";
import * as React from "react";
import { Icon } from "@/lib/icons";
import { Logo } from "@/components/shared/Logo";

interface AuthLayoutProps {
  children: React.ReactNode;
  /** Heading shown on the left value-prop panel */
  heading?: React.ReactNode;
  /** Subtitle under the heading */
  subtitle?: React.ReactNode;
  /** The product's lines under the subtitle; off where the reader is not a recruiter (the invitation page). */
  points?: boolean;
}

const DEFAULT_VPS = [
  { icon: <Icon.Zap size={16} />, t: "AI resume screening against your role" },
  { icon: <Icon.Target size={16} />, t: "Interview scheduling with emailed invitations" },
  { icon: <Icon.Kanban size={16} />, t: "Manage your entire pipeline in one place" },
];

/**
 * Two-pane layout for auth screens. Left pane is a brand-coloured value-prop
 * panel; right pane hosts the form passed via `children`.
 */
export function AuthLayout({ children, heading, subtitle, points = true }: AuthLayoutProps) {
  return (
    <div className="tsLogin">
      <div className="tsLogin-left">
        <div className="tsLogin-leftBg" />
        <div className="tsLogin-leftContent">
          <div style={{ display: "flex", alignItems: "center", gap: 9, color: "white" }}>
            <Logo />
          </div>
          <h1 className="tsLogin-h">
            {heading ?? (
              <>
                Welcome back to <span className="ai-text">Synthire</span>
              </>
            )}
          </h1>
          <p className="tsLogin-sub">
            {subtitle ??
              "AI applicant tracking for hiring teams: resume screening, a pipeline and interviews in one place."}
          </p>

          {points && <div className="tsLogin-vps">
            {DEFAULT_VPS.map((vp) => (
              <div key={vp.t} className="tsLogin-vp">
                <div className="tsLogin-vp-icon">{vp.icon}</div>
                <div style={{ paddingTop: 6, color: "white", fontSize: 14 }}>{vp.t}</div>
              </div>
            ))}
          </div>}
        </div>
      </div>

      <div className="tsLogin-right">{children}</div>
    </div>
  );
}
