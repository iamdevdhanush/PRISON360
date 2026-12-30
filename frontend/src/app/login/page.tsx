"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowRight, Eye, EyeOff, Lock, Mail, Shield } from "lucide-react";
import { useAuth } from "@/lib/auth";

function landingPathForRole(roleCode?: string): string {
  const r = (roleCode || "").toUpperCase();
  if (r === "CONSTABLE") return "/constable";
  if (r === "ANNOTATOR") return "/annotations";
  return "/";
}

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
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-[400px] bg-white border border-[#E2E8F0] rounded-xl shadow-[0_1px_2px_rgba(17,19,21,0.04),0_18px_38px_-14px_rgba(17,19,21,0.12)] overflow-hidden">
        {/* Clean Brand Header */}
        <div className="bg-[#0F172A] px-7 py-6 text-white flex items-center gap-3.5 border-b border-white/10">
          <div className="w-10 h-10 rounded-lg bg-[#1F2328] border border-[#3B82F6]/45 flex items-center justify-center shrink-0">
            <Shield className="w-5 h-5 text-[#3B82F6]" strokeWidth={1.9} />
          </div>
          <div>
            <h1 className="font-display text-[22px] font-extrabold tracking-tight leading-none">
              <span className="text-white">PRISON</span>
              <span className="text-[#3B82F6]">360</span>
            </h1>
            <p className="text-[11.5px] text-[#A3A8B0] mt-1">
              Voice Intelligence &amp; Visit Operations
            </p>
          </div>
        </div>

        {/* Sign-In Form */}
        <div className="p-7">
          <h2 className="text-[17px] font-bold tracking-tight text-[#0F172A]">Sign in</h2>
          <p className="text-[12.5px] text-[#475569] mt-0.5">
            Enter your Login ID and password to continue.
          </p>

          {error && (
            <div
              role="alert"
              className="mt-4 p-3 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-[12.5px] text-[#DC2626] flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="block text-[12px] font-semibold text-[#0F172A] mb-1.5"
              >
                Login ID
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-email"
                  type="email"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@prison360.gov.in"
                  className="w-full h-11 pl-10 pr-3.5 bg-[#F8FAFC] border border-[#D4D4CC] rounded-md text-[13.5px] text-[#0F172A] placeholder:text-[#9CA0A8] focus:outline-none focus:bg-white focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/10 transition-all"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-[12px] font-semibold text-[#0F172A] mb-1.5"
              >
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full h-11 pl-10 pr-10 bg-[#F8FAFC] border border-[#D4D4CC] rounded-md text-[13.5px] text-[#0F172A] placeholder:text-[#9CA0A8] focus:outline-none focus:bg-white focus:border-[#0F172A] focus:ring-2 focus:ring-[#0F172A]/10 transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#64748B] hover:text-[#0F172A] rounded transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-11 mt-1 px-4 bg-[#0F172A] hover:bg-[#252930] active:scale-[0.995] disabled:opacity-60 text-white font-semibold text-[13.5px] rounded-md inline-flex items-center justify-center gap-2 transition-all cursor-pointer"
            >
              <span>{submitting ? "Signing in…" : "Sign In"}</span>
              {!submitting && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
