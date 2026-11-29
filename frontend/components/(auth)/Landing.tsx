"use client";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Icon } from "@/lib/icons";
import { AIPill, Avatar, Button, ScorePill } from "@/components/ui";
import { Logo } from "@/components/shared/Logo";

/**
 * The public landing page. Every sentence here is a statement about the
 * product to someone who has not seen it — it must be true of what is built.
 * No measured-sounding figures, named companies, plans, integrations or badges
 * that do not exist, and no link or button that goes nowhere (SYN-076;
 * `tests/landing.test.ts` keeps the retired claims out).
 */
const FEATURES = [
  {
    icon: <Icon.Zap size={20}/>, c: "#A855F7",
    t: "AI resume screening",
    d: "Upload resumes as PDF or Word (.docx). Each one is read and scored against the role on skills, experience, education and achievements — and you set how much each of them counts.",
  },
  {
    icon: <Icon.Target size={20}/>, c: "#3B82F6",
    t: "Scores you can check",
    d: "The skills the role asks for, up to 25, are each judged: evidenced, transferable, listed but not evidenced, or missing — and one that was not judged is shown as not evaluated. A breakdown shows what each part added to the score.",
  },
  {
    icon: <Icon.Kanban size={20}/>, c: "#10B981",
    t: "Pipeline and interviews",
    d: "A drag-and-drop pipeline, your own interview rounds, scheduling in the time zone you pick, and feedback from each interviewer. Interview questions are written for the gaps the screening found.",
  },
];

function Landing() {
  const router = useRouter();

  return (
    <div className="tsLanding">
      {/* Nav */}
      <nav className="tsLanding-nav">
        <Logo/>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="tsBtn tsBtn-ghost tsBtn-md" onClick={() => router.push("/login")}>Sign in</button>
          <Button variant="primary" onClick={() => router.push("/signup")}>Start free <Icon.ArrowRight size={13}/></Button>
        </div>
      </nav>

      {/* Hero */}
      <section className="tsLanding-hero">
        <div className="tsLanding-heroBg bg-grid"/>
        <div className="tsLanding-heroSpot"/>

        <div className="tsLanding-heroInner">
          <h1 className="tsLanding-h1">
            <span className="ai-text">AI resume screening</span><br/>
            your team can check
          </h1>
          <p className="tsLanding-sub">
            Synthire reads each resume, scores it against your role and ranks your candidates — with the reasons shown. Your team reviews, interviews and decides.
          </p>

          <div className="tsLanding-cta">
            <Button variant="primary" size="lg" onClick={() => router.push("/signup")}>Start free <Icon.ArrowRight size={13}/></Button>
            <button className="tsBtn tsBtn-secondary tsBtn-lg" onClick={() => router.push("/login")}>Sign in</button>
          </div>
        </div>

        {/* Hero illustration: decoration, with made-up people — hidden from assistive technology. */}
        <div className="tsLanding-heroVis" aria-hidden="true">
          <HeroVisual/>
        </div>
      </section>

      {/* Features */}
      <section className="tsLanding-features">
        <div className="tsLanding-section-eyebrow">WHAT IT DOES</div>
        <h2 className="tsLanding-h2">From the resume to the decision</h2>
        <div className="tsGrid tsGrid-3" style={{ marginTop: 40 }}>
          {FEATURES.map(f => (
            <div key={f.t} className="tsLanding-feat">
              <div className="tsLanding-feat-icon" style={{ background: `${f.c}1A`, color: f.c, borderColor: `${f.c}44` }}>{f.icon}</div>
              <div className="h3" style={{ marginBottom: 6 }}>{f.t}</div>
              <p className="small" style={{ color: "var(--text-2)", lineHeight: 1.55, margin: 0 }}>{f.d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Closing call */}
      <section className="tsLanding-quote">
        <h2 style={{ fontSize: 32, fontWeight: 500, lineHeight: 1.3, letterSpacing: "-0.01em", maxWidth: 800, margin: "0 auto" }}>
          Create your company’s workspace, add a role and <span className="ai-text">upload the first resumes</span>.
        </h2>
        <p className="small" style={{ color: "var(--muted)", margin: "14px auto 28px", maxWidth: 520 }}>
          Signing up is free. You invite your interviewers from Settings once you are in.
        </p>
        <Button variant="primary" size="lg" onClick={() => router.push("/signup")}>Start free <Icon.ArrowRight size={13}/></Button>
      </section>

      {/* Footer */}
      <footer className="tsLanding-foot">
        <div className="tsLanding-footBottom">
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <Logo/>
            <span className="small" style={{ color: "var(--muted)" }}>© 2026 Synthire · AI applicant tracking for hiring teams</span>
          </div>
          <div style={{ display: "flex", gap: 18 }}>
            <Link href="/login" className="small" style={{ color: "var(--muted)" }}>Sign in</Link>
            <Link href="/signup" className="small" style={{ color: "var(--muted)" }}>Create an account</Link>
          </div>
        </div>
      </footer>
    </div>
  );
};

// Hero visual — an illustration of screening: example scores and made-up candidates, no real company.
const HeroVisual = () => (
  <div className="tsHeroVis">
    <div className="tsHeroVis-orb"/>
    <div className="tsHeroVis-rings"/>

    {/* Centerpiece: AI panel */}
    <div className="tsHeroVis-center ai-border">
      <div style={{ padding: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
          <AIPill>Screening resumes</AIPill>
          <span className="small" style={{ color: "var(--muted)" }}>Example</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {[
            { l: "Skills match", v: 92 },
            { l: "Experience", v: 84 },
            { l: "Education", v: 95 },
            { l: "Achievements", v: 76 },
          ].map(b => (
            <div key={b.l} style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontSize: 11, color: "var(--text-2)", width: 88, flexShrink: 0 }}>{b.l}</span>
              <div style={{ flex: 1, height: 4, background: "var(--surface-2)", borderRadius: 999 }}>
                <div style={{ height: "100%", borderRadius: 999, width: `${b.v}%`, background: "var(--ai-grad)" }}/>
              </div>
              <span className="mono" style={{ fontSize: 11, width: 30, textAlign: "right" }}>{b.v}%</span>
            </div>
          ))}
        </div>
      </div>
    </div>

    {/* Floating candidate cards */}
    {[
      { x: -260, y: -50, name: "Priya Sharma", role: "Senior Engineer", score: 92, color: "#EC4899", d: 0 },
      { x: 220, y: -110, name: "Marcus Chen", role: "Staff ML Engineer", score: 88, color: "#10B981", d: 0.4 },
      { x: -240, y: 150, name: "Diego Vargas", role: "Tech Lead", score: 86, color: "#3B82F6", d: 0.8 },
      { x: 230, y: 120, name: "Aisha Patel", role: "Software Engineer", score: 84, color: "#F59E0B", d: 1.2 },
      { x: -340, y: 40, name: "Yuki Tanaka", role: "Senior Designer", score: 79, color: "#8B5CF6", d: 1.6 },
    ].map((card, i) => (
      <div key={i} className="tsHeroVis-card" style={{ animationDelay: `${card.d}s`, transform: `translate(calc(-50% + ${card.x}px), calc(-50% + ${card.y}px))` }}>
        <Avatar name={card.name} color={card.color} size={28}/>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 11.5, fontWeight: 500, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{card.name}</div>
          <div style={{ fontSize: 10, color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{card.role}</div>
        </div>
        <ScorePill score={card.score}/>
      </div>
    ))}
  </div>
);


export { Landing };
export default Landing;
