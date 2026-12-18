"use client";
import * as React from "react";
import { Icon } from "@/lib/icons";

// Theme (dark or light) and density, kept in the browser's localStorage.
// The two settings are in the account menu of the top bar (SYN-151). They were in a
// button that floated over the bottom right corner of every page, on top of a page's
// own button there.

const STORAGE_KEY = "synthire-tweaks";

const THEMES = ["dark", "light"] as const;
const DENSITIES = ["comfortable", "compact"] as const;

interface Tweaks {
  theme: (typeof THEMES)[number];
  density: (typeof DENSITIES)[number];
}

const DEFAULTS: Tweaks = { theme: "dark", density: "comfortable" };

function read(): Tweaks {
  if (typeof window === "undefined") return DEFAULTS;
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    // Only an option that exists: the value goes into an attribute that the style sheet reads.
    return {
      theme: THEMES.includes(stored?.theme) ? stored.theme : DEFAULTS.theme,
      density: DENSITIES.includes(stored?.density) ? stored.density : DEFAULTS.density,
    };
  } catch {
    return DEFAULTS;
  }
}

export function useTweaks(): [Tweaks, <K extends keyof Tweaks>(k: K, v: Tweaks[K]) => void] {
  const [tweaks, setTweaks] = React.useState<Tweaks>(DEFAULTS);

  React.useEffect(() => {
    const t = read();
    setTweaks(t);
    document.documentElement.dataset.theme = t.theme;
    document.documentElement.dataset.density = t.density;
  }, []);

  const set = React.useCallback(<K extends keyof Tweaks>(k: K, v: Tweaks[K]) => {
    setTweaks((prev) => {
      const next = { ...prev, [k]: v };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      document.documentElement.dataset.theme = next.theme;
      document.documentElement.dataset.density = next.density;
      return next;
    });
  }, []);

  return [tweaks, set];
}

/** On every page, signed in or not: applies what the browser has stored. It draws nothing. */
export function ApplyTweaks() {
  useTweaks();
  return null;
}

/** The two settings, for the account menu. */
export function TweaksMenu() {
  const [tweaks, setTweaks] = useTweaks();
  return (
    <div style={{ padding: "10px 14px 2px" }}>
      <Section label="Theme">
        <Segmented
          label="Theme"
          value={tweaks.theme}
          onChange={(v) => setTweaks("theme", v)}
          options={[
            { value: "dark",  label: "Dark",  icon: <Icon.Moon size={12} /> },
            { value: "light", label: "Light", icon: <Icon.Sun size={12} /> },
          ]}
        />
      </Section>
      <Section label="Density">
        <Segmented
          label="Density"
          value={tweaks.density}
          onChange={(v) => setTweaks("density", v)}
          options={[
            { value: "comfortable", label: "Comfortable" },
            { value: "compact",     label: "Compact" },
          ]}
        />
      </Section>
    </div>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div className="tiny" style={{ marginBottom: 6, color: "var(--muted)" }}>
        {label}
      </div>
      {children}
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string; icon?: React.ReactNode }[];
}) {
  return (
    <div
      role="group"
      aria-label={label}
      style={{
        display: "flex",
        background: "var(--surface)",
        border: "1px solid var(--border)",
        borderRadius: 8,
        padding: 3,
        gap: 2,
      }}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          style={{
            flex: 1,
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
            padding: "5px 10px",
            borderRadius: 6,
            fontSize: 12,
            background: value === o.value ? "var(--surface-3)" : "transparent",
            color: value === o.value ? "var(--text)" : "var(--text-2)",
            boxShadow: value === o.value ? "0 1px 2px rgba(0,0,0,0.2)" : "none",
          }}
        >
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}
