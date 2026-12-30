import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        // Unified Precision Slate & Royal Cobalt Palette
        brand: {
          DEFAULT: "#1D4ED8",
          hover: "#1E40AF",
          soft: "#EFF6FF",
          border: "#BFDBFE",
        },
        obsidian: {
          DEFAULT: "#0F172A",
          soft: "#020617",
          elevated: "#1E293B",
          border: "#334155",
          muted: "#64748B",
        },
        canvas: {
          DEFAULT: "#F8FAFC",
          surface: "#FFFFFF",
          subtle: "#F1F5F9",
          border: "#E2E8F0",
        },
        ink: {
          DEFAULT: "#0F172A",
          secondary: "#475569",
          tertiary: "#64748B",
        },
        amberx: {
          DEFAULT: "#1D4ED8",
          soft: "#EFF6FF",
          dark: "#1E40AF",
        },
        military: {
          DEFAULT: "#1D4ED8",
          hover: "#1E40AF",
          light: "#3B82F6",
          tint: "#EFF6FF",
        },
        sand: {
          DEFAULT: "#F1F5F9",
          border: "#E2E8F0",
          accent: "#CBD5E1",
        },
        brass: {
          DEFAULT: "#1D4ED8",
          soft: "#EFF6FF",
          dark: "#1E40AF",
        },
        critical: {
          DEFAULT: "#DC2626",
          soft: "#FEF2F2",
          dark: "#991B1B",
        },
        success: {
          DEFAULT: "#059669",
          soft: "#ECFDF5",
          dark: "#065F46",
        },
      },
      fontFamily: {
        sans: ["var(--font-inter)", "var(--font-kannada)", "var(--font-telugu)", "var(--font-malayalam)", "var(--font-tamil)", "Inter", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "var(--font-kannada)", "var(--font-telugu)", "var(--font-malayalam)", "var(--font-tamil)", "Plus Jakarta Sans", "Inter", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"],
      },
    },
  },
  plugins: [],
};

export default config;
