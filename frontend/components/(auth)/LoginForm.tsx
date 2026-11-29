"use client";
import * as React from "react";
import { Icon } from "@/lib/icons";
import { Button, Input, Checkbox, Avatar, useToast } from "@/components/ui";
import { Logo } from "@/components/shared/Logo";
import { useAuth, useForwardSignedIn } from "@/context/AuthContext";
import { postLoginPath } from "@/lib/auth";
import { ApiError } from "@/lib/api";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";

// Login page
const { useState: useS_lg } = React;

function Login() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login } = useAuth();
  useForwardSignedIn(searchParams.get('from'));
  const toast = useToast();
  const [email, setEmail] = useS_lg("");
  const [password, setPassword] = useS_lg("");
  const [remember, setRemember] = useS_lg(true);
  const [showPw, setShowPw] = useS_lg(false);
  const [loading, setLoading] = useS_lg(false);
  const [errors, setErrors] = useS_lg<Record<string, string | null>>({});
  const [apiError, setApiError] = useS_lg<string | null>(null);

  const validate = () => {
    const e: Record<string, string> = {};
    if (!email.includes("@")) e.email = "Please enter a valid email address";
    if (password.length < 6) e.password = "Password must be at least 6 characters";
    return e;
  };

  const submit = async (e: React.FormEvent) => {
    e?.preventDefault();
    const errs = validate();
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setLoading(true);
    setApiError(null);
    try {
      await login(email, password);
      window.location.href = postLoginPath(searchParams.get('from'));
    } catch (err) {
      setApiError(err instanceof ApiError ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="tsLogin">
      {/* Left — value props */}
      <div className="tsLogin-left">
        <div className="tsLogin-leftBg"/>
        <div className="tsLogin-leftContent">
          <div style={{ display: "flex", alignItems: "center", gap: 9, color: "white" }}>
            <Logo/>
          </div>
          <h1 className="tsLogin-h">Welcome back to <span className="ai-text">Synthire</span></h1>
          <p className="tsLogin-sub">The applicant tracking system your hiring team has been waiting for. AI-native, calmly designed, ridiculously fast.</p>

          <div className="tsLogin-vps">
            {[
              { icon: <Icon.Zap size={16}/>, t: "Screen 1,000s of resumes in minutes" },
              { icon: <Icon.Target size={16}/>, t: "AI-powered candidate matching" },
              { icon: <Icon.Kanban size={16}/>, t: "Manage your entire pipeline in one place" },
            ].map(vp => (
              <div key={vp.t} className="tsLogin-vp">
                <div className="tsLogin-vp-icon">{vp.icon}</div>
                <div style={{ paddingTop: 6, color: "white", fontSize: 14 }}>{vp.t}</div>
              </div>
            ))}
          </div>
        </div>

        {/* Illustration cards */}
        <div className="tsLogin-illu">
          <div className="tsLogin-illuCard" style={{ top: 20, left: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
              <Avatar name="Priya Sharma" color="#EC4899" size={22}/>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 500, fontSize: 11.5 }}>Priya Sharma</div>
                <div style={{ fontSize: 9, color: "rgba(255,255,255,0.6)" }}>Senior Engineer</div>
              </div>
              <span style={{ background: "rgba(16,185,129,0.2)", color: "#34D399", padding: "1px 5px", borderRadius: 4, fontSize: 10, fontFamily: "var(--font-mono)" }}>92</span>
            </div>
          </div>
          <div className="tsLogin-illuCard" style={{ top: 90, left: 120, animationDelay: "1.5s" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Icon.Sparkles size={14} style={{ color: "#A855F7" }}/>
              <div style={{ flex: 1, fontSize: 11.5 }}>3 high-potential matches found</div>
            </div>
          </div>
          <div className="tsLogin-illuCard" style={{ top: 0, left: 240, animationDelay: "0.8s" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
              <Icon.Check size={12} stroke={3} style={{ color: "#34D399" }}/>
              <span style={{ fontSize: 11.5 }}>Interview scheduled</span>
            </div>
            <div style={{ fontSize: 9, color: "rgba(255,255,255,0.6)" }}>Tomorrow at 2:30 PM</div>
          </div>
        </div>
      </div>

      {/* Right — form */}
      <div className="tsLogin-right">
        <form className="tsLogin-form" onSubmit={submit}>
          <div className="tsLogin-formH">Sign in to your account</div>
          <div className="tsLogin-formSub">Welcome back — let’s get hiring.</div>

          {/* Arriving from the reset page (SYN-045). */}
          {searchParams.get('reset') === '1' && (
            <div role="status" className="small" style={{ color: "var(--success)", marginBottom: 16 }}>
              Your password has been changed. Sign in with the new one.
            </div>
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ position: "relative" }}>
              <Input label="Email" value={email} onChange={e => { setEmail(e.target.value); if (errors.email) setErrors(er => ({ ...er, email: null })); }}
                icon={<Icon.Mail size={14}/>}
                placeholder="you@company.com"
                error={errors.email}
                type="email"/>
              {!errors.email && email.includes("@") && (
                <span className="tsLogin-success-icon" style={{ top: 38, transform: "none" }}><Icon.Check size={14} stroke={3}/></span>
              )}
            </div>

            <div>
              <Input label={
                <span style={{ display: "flex", justifyContent: "space-between", width: "100%" }}>
                  <span>Password</span>
                  <Link href="/forgot-password" style={{ color: "var(--primary-3)", fontSize: 11.5 }}>Forgot?</Link>
                </span>
              }
                value={password} onChange={e => setPassword(e.target.value)}
                icon={<Icon.Lock size={14}/>}
                type={showPw ? "text" : "password"}
                error={errors.password}
                suffix={
                  <button type="button" onClick={() => setShowPw(s => !s)} style={{ color: "var(--muted)" }}>
                    {showPw ? <Icon.EyeOff size={14}/> : <Icon.Eye size={14}/>}
                  </button>
                }/>
            </div>

            <Checkbox checked={remember} onChange={setRemember} label="Remember me for 30 days"/>

            {apiError && (
              <div style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: 8, padding: '10px 14px', color: '#f87171', fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon.AlertTriangle size={14} style={{ flexShrink: 0 }} />
                {apiError}
              </div>
            )}

            <Button variant="primary" size="lg" loading={loading} type="submit" style={{ width: "100%", justifyContent: "center" }}>Sign in</Button>
          </div>

          <div className="tsLogin-divider">OR CONTINUE WITH</div>

          <div className="tsLogin-social">
            <Button type="button" variant="secondary" size="md" icon={<Icon.Google size={16}/>} style={{ justifyContent: "center", width: "100%" }} onClick={() => toast({ message: 'Google login coming soon' })}>Continue with Google</Button>
            <Button type="button" variant="secondary" size="md" icon={<Icon.Linkedin size={16}/>} style={{ justifyContent: "center", width: "100%" }} onClick={() => toast({ message: 'LinkedIn login coming soon' })}>Continue with LinkedIn</Button>
          </div>

          <div className="tsLogin-foot">
            Don’t have an account? <a onClick={() => router.push("/signup")} style={{ cursor: "pointer", color: "var(--primary-3)" }}>Sign up free</a>
            <div style={{ marginTop: 12, color: "var(--faint)", fontSize: 11 }}>
              By signing in you agree to our <a>Terms of Service</a> and <a>Privacy Policy</a>.
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}


export { Login as LoginForm };
export default Login;
