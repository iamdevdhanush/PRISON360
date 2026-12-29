import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        // True OLED Black chrome + Crisp White canvas + Neutral Hairlines + Muted Brass
        obsidian: {
          DEFAULT: "#0A0A0A",
          soft: "#000000",
          elevated: "#171717",
          border: "#262626",
          muted: "#525252",
        },
        canvas: {
          DEFAULT: "#FFFFFF",
          surface: "#FFFFFF",
          subtle: "#F5F5F3",
          border: "#E5E5E0",
        },
        ink: {
          DEFAULT: "#0A0A0A",
          secondary: "#4A4A46",
          tertiary: "#73736D",
        },
        amberx: {
          DEFAULT: "#0A0A0A",
          soft: "#F4F1E6",
          dark: "#000000",
        },
        military: {
          DEFAULT: "#0A0A0A",
          hover: "#1C1C1C",
          light: "#333333",
          tint: "#F4F4F2",
        },
        sand: {
          DEFAULT: "#F5F5F3",
          border: "#E5E5E0",
          accent: "#E7DDB8",
        },
        brass: {
          DEFAULT: "#D4A843",
          soft: "#FAF5E6",
          dark: "#8C6B1F",
        },
        critical: {
          DEFAULT: "#C62828",
          soft: "#FDF2F2",
          dark: "#8E1B1B",
        },
        success: {
          DEFAULT: "#1B7A43",
          soft: "#EDF7F1",
          dark: "#145A32",
        },
      },
      fontFamily: {
        sans: ["var(--font-inter)", "Inter", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "Plus Jakarta Sans", "Inter", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"],
      },
    },
  },
  plugins: [],
};

export default config;
