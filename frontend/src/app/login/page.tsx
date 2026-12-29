"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRight,
  AudioWaveform,
  Eye,
  EyeOff,
  FileCheck2,
  Lock,
  Mail,
  Shield,
  ShieldCheck,
} from "lucide-react";
import { useAuth } from "@/lib/auth";

function landingPathForRole(roleCode?: string): string {
  const r = (roleCode || "").toUpperCase();
  if (r === "CONSTABLE") return "/constable";
  if (r === "ANNOTATOR") return "/annotations";
  return "/";
}

const CAPABILITIES = [
  {
    icon: AudioWaveform,
    title: "Multilingual Voice Intelligence",
    desc: "Native-script transcription for Kannada, Hindi, English, and code-mixed calls.",
  },
  {
    icon: FileCheck2,
    title: "SHA-256 Evidence Custody",
    desc: "Tamper-evident recording storage with role-based access and immutable audit trails.",
  },
  {
    icon: ShieldCheck,
    title: "Human-Verified Oversight",
    desc: "AI alerts remain preliminary indicators; every action requires officer review.",
  },
];

export default function LoginPage() {
  const router = useRouter();
  const { user, login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (user) {
      router.replace(landingPathForRole(user.role?.code));
    }
  }, [user, router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const loggedIn = await login(email.trim(), password);
      router.replace(landingPathForRole(loggedIn.role?.code));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid login ID or password.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen grid lg:grid-cols-12 bg-[#FAF9F4] text-[#17231B]">
      {/* Left Institutional Identity Panel */}
      <aside className="lg:col-span-5 relative bg-[#0D2116] text-white px-7 py-8 sm:px-12 sm:py-11 flex flex-col justify-between overflow-hidden border-b lg:border-b-0 lg:border-r border-[#1F3F2D]">
        {/* Crisp vector architectural grid & acoustic rings */}
        <svg
          aria-hidden="true"
          className="absolute inset-0 w-full h-full pointer-events-none select-none opacity-[0.14]"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <pattern id="p360-grid" width="44" height="44" patternUnits="userSpaceOnUse">
              <path d="M 44 0 L 0 0 0 44" fill="none" stroke="#9FC0AA" strokeWidth="0.6" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#p360-grid)" />
          <g transform="translate(360, 560)" fill="none" stroke="#E5B84B" strokeWidth="0.8">
            <circle r="120" opacity="0.55" />
            <circle r="190" opacity="0.38" />
            <circle r="260" opacity="0.24" />
            <circle r="330" opacity="0.14" />
          </g>
        </svg>
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none bg-gradient-to-b from-[#0D2116]/40 via-transparent to-[#091810]/90"
        />

        {/* Top Department Crest */}
        <div className="relative z-10 flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-md bg-[#163625] border border-[#E5B84B]/40 flex items-center justify-center shrink-0">
            <Shield className="w-5 h-5 text-[#E5B84B]" strokeWidth={1.9} />
          </div>
          <div className="leading-tight">
            <div className="text-[13px] font-semibold tracking-tight text-white">
              Government of Karnataka
            </div>
            <div className="text-[11px] text-[#9FB8A7] tracking-wide">
              Home Department · Prisons
            </div>
          </div>
        </div>

        {/* Center Brand & Capabilities */}
        <div className="relative z-10 my-12 lg:my-0">
          <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-sm bg-[#163625] border border-[#2B573E] text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#E5B84B]">
            <span className="w-1.5 h-1.5 rounded-full bg-[#E5B84B]" />
            Department Security Platform
          </div>

          <h1 className="font-display text-[40px] sm:text-[46px] font-extrabold tracking-[-0.03em] leading-[1.02] mt-4">
            <span className="text-white">PRISON</span>
            <span className="text-[#E5B84B]">360</span>
          </h1>
          <p className="mt-2.5 text-[15px] font-medium text-[#E6ECE7] tracking-tight">
            Listen. Understand. Detect. Verify.
          </p>
          <p className="mt-3 text-[13.5px] leading-relaxed text-[#A7BDB0] max-w-md">
            Unified operational platform for authorised prison voice intelligence, evidence custody, and visit-escort management.
          </p>

          <div className="mt-8 border-t border-[#1F402E] divide-y divide-[#1A3727] hidden sm:block">
            {CAPABILITIES.map(({ icon: Icon, title, desc }) => (
              <div key={title} className="py-3.5 flex items-start gap-3">
                <Icon className="w-4 h-4 text-[#E5B84B] shrink-0 mt-0.5" strokeWidth={1.8} />
                <div>
                  <div className="text-[13px] font-semibold text-white leading-snug">{title}</div>
                  <div className="text-[12px] text-[#9BB2A2] leading-relaxed mt-0.5">{desc}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Bottom Institutional Footer */}
        <div className="relative z-10 pt-4 border-t border-[#1E3D2B] flex items-center justify-between gap-4 text-[11px] text-[#8FA896]">
          <span className="font-medium text-[#C5D5CA]">Karnataka Prisons</span>
          <span className="tracking-wide">Security · Reform · Rehabilitation</span>
        </div>
      </aside>

      {/* Right Sign-In Workspace */}
      <main className="lg:col-span-7 relative flex flex-col items-center justify-center px-6 py-12 sm:px-12 overflow-hidden">
        {/* Subtle drafting-dot texture */}
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none opacity-45"
          style={{
            backgroundImage: "radial-gradient(#C8C3B0 0.9px, transparent 0.9px)",
            backgroundSize: "22px 22px",
          }}
        />

        <div className="relative z-10 w-full max-w-[430px]">
          <div className="bg-white border border-[#DCD7C6] rounded-md shadow-[0_1px_2px_rgba(15,38,25,0.04),0_16px_40px_-12px_rgba(15,38,25,0.09)] p-7 sm:p-9">
            <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-[#5B6B5E]">
              Authorised Personnel Access
            </div>
            <h2 className="font-display text-[24px] font-bold tracking-[-0.02em] text-[#14291D] mt-1.5">
              Sign in to PRISON360
            </h2>
            <p className="text-[13px] text-[#526358] mt-1 leading-relaxed">
              Enter your department-issued Login ID and password.
            </p>

            {error && (
              <div
                role="alert"
                className="mt-5 p-3 rounded-sm bg-[#FDF3F3] border border-[#E5BABA] text-[12.5px] text-[#8A2424] flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#B32626]" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              <div>
                <label
                  htmlFor="login-email"
                  className="block text-[12px] font-semibold text-[#1E3125] mb-1.5"
                >
                  Login ID (Email)
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#7A8A7E] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-email"
                    type="email"
                    autoComplete="username"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="officer@prison360.gov.in"
                    className="w-full h-11 pl-10 pr-3.5 bg-[#FCFCF9] border border-[#CFCAC0] rounded-sm text-[13.5px] text-[#17231B] placeholder:text-[#8E958A] focus:outline-none focus:bg-white focus:border-[#173826] focus:ring-2 focus:ring-[#173826]/12 transition-all"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="block text-[12px] font-semibold text-[#1E3125] mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#7A8A7E] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full h-11 pl-10 pr-10 bg-[#FCFCF9] border border-[#CFCAC0] rounded-sm text-[13.5px] text-[#17231B] placeholder:text-[#8E958A] focus:outline-none focus:bg-white focus:border-[#173826] focus:ring-2 focus:ring-[#173826]/12 transition-all"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#7A8A7E] hover:text-[#17231B] rounded transition-colors"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 mt-2 px-4 bg-[#143322] hover:bg-[#0D2317] active:scale-[0.995] disabled:opacity-60 text-white font-semibold text-[13.5px] rounded-sm inline-flex items-center justify-center gap-2 transition-all"
              >
                <span>{submitting ? "Verifying credentials…" : "Sign In"}</span>
                {!submitting && <ArrowRight className="w-4 h-4" />}
              </button>
            </form>

            <div className="mt-6 pt-4 border-t border-[#ECE9DC] flex items-center justify-between gap-2 text-[11px] text-[#66766B]">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-[#2E7D4F]" />
                Role-based session security
              </span>
              <span>Accounts managed by Admin</span>
            </div>
          </div>

          <p className="mt-5 text-center text-[11.5px] text-[#66766B] leading-relaxed">
            All access and officer actions are audit-logged. AI detections are preliminary indicators requiring mandatory human verification.
          </p>
        </div>
      </main>
    </div>
  );
}
