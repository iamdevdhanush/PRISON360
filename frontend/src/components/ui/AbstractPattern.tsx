"use client";

import React from "react";

/**
 * Restrained architectural acoustic-contour abstract artwork.
 * Pure SVG so it stays razor-sharp at any DPI with zero external assets.
 */
export function AcousticContours({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 920 260"
      fill="none"
      preserveAspectRatio="xMaxYMid slice"
      className={`pointer-events-none select-none ${className}`}
    >
      <defs>
        <pattern id="p360-hero-grid" width="36" height="36" patternUnits="userSpaceOnUse">
          <path d="M 36 0 L 0 0 0 36" stroke="#737373" strokeWidth="0.5" opacity="0.22" />
        </pattern>
        <linearGradient id="p360-brass-fade" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#D4A843" stopOpacity="0" />
          <stop offset="55%" stopColor="#D4A843" stopOpacity="0.48" />
          <stop offset="100%" stopColor="#D4A843" stopOpacity="0.12" />
        </linearGradient>
        <linearGradient id="p360-sage-fade" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#A3A3A3" stopOpacity="0" />
          <stop offset="65%" stopColor="#A3A3A3" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#A3A3A3" stopOpacity="0.06" />
        </linearGradient>
      </defs>

      <rect width="920" height="260" fill="url(#p360-hero-grid)" />

      {/* Concentric signal arcs anchored bottom-right */}
      <g transform="translate(760, 210)" stroke="#D4A843" strokeWidth="0.8">
        <circle r="85" opacity="0.28" />
        <circle r="135" opacity="0.22" />
        <circle r="190" opacity="0.16" />
        <circle r="250" opacity="0.11" />
        <circle r="315" opacity="0.07" strokeDasharray="4 6" />
      </g>

      {/* Smooth layered acoustic contour waves */}
      <path
        d="M 240 190 C 340 110, 430 220, 540 140 C 640 70, 740 195, 920 115"
        stroke="url(#p360-brass-fade)"
        strokeWidth="1.6"
      />
      <path
        d="M 190 212 C 310 145, 420 232, 550 162 C 660 100, 760 210, 920 140"
        stroke="url(#p360-sage-fade)"
        strokeWidth="1.2"
      />
      <path
        d="M 280 230 C 390 175, 490 245, 610 185 C 710 135, 800 225, 920 168"
        stroke="url(#p360-sage-fade)"
        strokeWidth="0.9"
      />

      {/* Minimal calibration ticks (voice-intelligence cadence) */}
      <g stroke="#D4A843" strokeWidth="1.4" opacity="0.35">
        <line x1="650" y1="54" x2="650" y2="66" />
        <line x1="660" y1="48" x2="660" y2="72" />
        <line x1="670" y1="40" x2="670" y2="80" />
        <line x1="680" y1="50" x2="680" y2="70" />
        <line x1="690" y1="34" x2="690" y2="86" />
        <line x1="700" y1="46" x2="700" y2="74" />
        <line x1="710" y1="55" x2="710" y2="65" />
        <line x1="720" y1="42" x2="720" y2="78" />
        <line x1="730" y1="52" x2="730" y2="68" />
        <line x1="740" y1="57" x2="740" y2="63" />
      </g>
    </svg>
  );
}

/**
 * Subtle geometric acoustic ornament for the dark forest-green sidebar.
 */
export function SidebarMotif({ className = "" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 248 260"
      fill="none"
      className={`pointer-events-none select-none ${className}`}
    >
      <g transform="translate(248, 220)" stroke="#D4A843" strokeWidth="0.7">
        <circle r="70" opacity="0.3" />
        <circle r="115" opacity="0.22" />
        <circle r="165" opacity="0.14" />
        <circle r="220" opacity="0.09" strokeDasharray="3 5" />
      </g>
      <path
        d="M -10 175 C 50 135, 110 210, 175 162 C 210 138, 232 145, 258 130"
        stroke="#737373"
        strokeWidth="0.9"
        opacity="0.26"
      />
    </svg>
  );
}

