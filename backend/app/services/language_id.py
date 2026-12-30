"""Segment-level multilingual language identification.

Supports Kannada (kn), Telugu (te), Malayalam (ml), Tamil (ta), Hindi (hi),
English (en), and mixed-language segments (kn-en, te-en, ml-en, ta-en, hi-en,
kn-hi, kn-hi-en) via Unicode script distribution and romanised lexical cues.
Returns 'und' (Undetermined) when there is insufficient signal rather than
fabricating a language classification.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Dict

LANGUAGE_LABELS: Dict[str, str] = {
    "en": "English",
    "kn": "Kannada (ಕನ್ನಡ)",
    "te": "Telugu (తెలుగు)",
    "ml": "Malayalam (മലയാളം)",
    "ta": "Tamil (தமிழ்)",
    "hi": "Hindi (हिन्दी)",
    "kn-en": "Mixed Kannada–English",
    "te-en": "Mixed Telugu–English",
    "ml-en": "Mixed Malayalam–English",
    "ta-en": "Mixed Tamil–English",
    "hi-en": "Mixed Hindi–English",
    "kn-hi": "Mixed Kannada–Hindi",
    "kn-hi-en": "Mixed Kannada–Hindi–English",
    "und": "Undetermined",
}

# Small, high-precision romanised cue lexicons for code-mixed prison booth speech
ROMANISED_KANNADA_CUES = {
    "nannu", "nanu", "neenu", "ninu", "avaru", "avanu", "avalu", "illa", "hudu",
    "howdu", "beda", "banni", "hogi", "maadu", "madu", "heli", "helu", "yelli",
    "elli", "yaake", "yake", "enna", "namma", "nimma", "kottu", "togo", "beku",
    "hogu", "baa", "kelo", "gottu", "gottilla", "nodona", "kalisi", "taru",
    "saar", "anna", "akka", "magane", "manege", "jothe", "matadu", "kodu",
}

ROMANISED_TELUGU_CUES = {
    "nenu", "nuvvu", "vadu", "vallu", "aame", "cheppu", "chey", "cheyyi", "cheyyaku",
    "vellu", "ekkada", "eppudu", "enduku", "ledu", "undi", "babu", "amma", "naanna",
    "repu", "ivala", "ratri", "intlo", "choodu", "teeskuni", "pampinchu", "matladu",
    "kavali", "jagratta", "avunu", "kadu", "mana", "mee", "ikkada", "akkada", "tvara",
}

ROMANISED_MALAYALAM_CUES = {
    "njan", "njaan", "nee", "avan", "aval", "avar", "undu", "parayu", "cheyyu",
    "evide", "eppol", "enthina", "chetta", "chechi", "mone", "mol", "naale", "innu",
    "rathri", "veettil", "nokku", "kondu", "ayakkam", "vendam", "ariyam", "ariyilla",
    "ivide", "avide", "namma", "ningal", "kitti", "venam", "venda", "poyi", "varu",
}

ROMANISED_TAMIL_CUES = {
    "naan", "avanga", "irukku", "sollu", "sollunga", "vaa", "enge", "eppo", "yen",
    "thambi", "naalai", "innaiku", "rathiri", "veedu", "veetla", "paaru", "kondu",
    "anuppu", "vendam", "theriyum", "theriyala", "inge", "ange", "inga", "anga",
    "unga", "romba", "seri", "poitu", "poga", "varum", "mudiyum", "mudiyala",
}

ROMANISED_HINDI_CUES = {
    "main", "mein", "nahi", "nahin", "kya", "hai", "hain", "tum", "aap", "mera",
    "mere", "tera", "uska", "karna", "karo", "bolo", "batao", "bhai", "yaar",
    "lekin", "kal", "aaj", "yahan", "wahan", "kaise", "kyun", "bahut", "thoda",
    "paise", "ghar", "milna", "jao", "aao", "dekh", "sun", "suno", "mat", "tha",
}

COMMON_ENGLISH_CUES = {
    "the", "and", "you", "that", "will", "this", "with", "from", "have", "what",
    "when", "where", "call", "tomorrow", "today", "please", "tell", "send",
    "bring", "meet", "need", "help", "money", "family", "lawyer", "court",
    "guard", "block", "gate", "phone", "visit", "time", "morning", "evening",
}


@dataclass
class LanguageResult:
    code: str
    label: str
    confidence: float
    script_breakdown: Dict[str, float]


def identify_segment_language(text: str) -> LanguageResult:
    """Identify language(s) present in a single transcript segment."""
    cleaned = (text or "").strip()
    if len(cleaned) < 2:
        return LanguageResult("und", LANGUAGE_LABELS["und"], 0.0, {})

    kn_chars = 0
    te_chars = 0
    ml_chars = 0
    ta_chars = 0
    hi_chars = 0
    latin_chars = 0

    for ch in cleaned:
        cp = ord(ch)
        if 0x0C80 <= cp <= 0x0CFF:
            kn_chars += 1
        elif 0x0C00 <= cp <= 0x0C7F:
            te_chars += 1
        elif 0x0D00 <= cp <= 0x0D7F:
            ml_chars += 1
        elif 0x0B80 <= cp <= 0x0BFF:
            ta_chars += 1
        elif 0x0900 <= cp <= 0x097F:
            hi_chars += 1
        elif ("A" <= ch <= "Z") or ("a" <= ch <= "z"):
            latin_chars += 1

    total_alpha = kn_chars + te_chars + ml_chars + ta_chars + hi_chars + latin_chars
    if total_alpha == 0:
        return LanguageResult("und", LANGUAGE_LABELS["und"], 0.0, {})

    script_breakdown = {
        "kannada_script": round(kn_chars / total_alpha, 3),
        "telugu_script": round(te_chars / total_alpha, 3),
        "malayalam_script": round(ml_chars / total_alpha, 3),
        "tamil_script": round(ta_chars / total_alpha, 3),
        "devanagari_script": round(hi_chars / total_alpha, 3),
        "latin_script": round(latin_chars / total_alpha, 3),
    }

    tokens = re.findall(r"[a-zA-Z]+", cleaned.lower())
    kn_roman_hits = sum(1 for t in tokens if t in ROMANISED_KANNADA_CUES)
    te_roman_hits = sum(1 for t in tokens if t in ROMANISED_TELUGU_CUES)
    ml_roman_hits = sum(1 for t in tokens if t in ROMANISED_MALAYALAM_CUES)
    ta_roman_hits = sum(1 for t in tokens if t in ROMANISED_TAMIL_CUES)
    hi_roman_hits = sum(1 for t in tokens if t in ROMANISED_HINDI_CUES)
    en_hits = sum(1 for t in tokens if t in COMMON_ENGLISH_CUES)

    has_kn = script_breakdown["kannada_script"] >= 0.12 or kn_roman_hits >= 2
    has_te = script_breakdown["telugu_script"] >= 0.12 or te_roman_hits >= 2
    has_ml = script_breakdown["malayalam_script"] >= 0.12 or ml_roman_hits >= 2
    has_ta = script_breakdown["tamil_script"] >= 0.12 or ta_roman_hits >= 2
    has_hi = script_breakdown["devanagari_script"] >= 0.12 or hi_roman_hits >= 2
    any_indic_roman = (kn_roman_hits + te_roman_hits + ml_roman_hits + ta_roman_hits + hi_roman_hits) > 0
    has_en = (
        (script_breakdown["latin_script"] >= 0.25 and (en_hits >= 1 or not any_indic_roman))
        or (script_breakdown["latin_script"] >= 0.15 and en_hits >= 2)
    )

    indic_candidates = [
        ("kn", has_kn, kn_chars, kn_roman_hits),
        ("te", has_te, te_chars, te_roman_hits),
        ("ml", has_ml, ml_chars, ml_roman_hits),
        ("ta", has_ta, ta_chars, ta_roman_hits),
        ("hi", has_hi, hi_chars, hi_roman_hits),
    ]
    indic_active = [item for item in indic_candidates if item[1]]

    # Preserve exact legacy codes for kn / hi / kn-hi / kn-hi-en
    if indic_active:
        # Handle South Indian primary single/mixed languages cleanly
        codes = {c for c, _, _, _ in indic_active}
        if {"kn", "hi"} <= codes and has_en:
            return LanguageResult("kn-hi-en", LANGUAGE_LABELS["kn-hi-en"], 0.78, script_breakdown)
        if codes == {"kn", "hi"} and not has_en:
            return LanguageResult("kn-hi", LANGUAGE_LABELS["kn-hi"], 0.76, script_breakdown)

        # Pick strongest Indic language by script count then romanised hits
        dominant_code, _, dom_chars, _ = max(indic_active, key=lambda x: (x[2], x[3]))
        if has_en and f"{dominant_code}-en" in LANGUAGE_LABELS:
            code = f"{dominant_code}-en"
            conf = 0.84 if dom_chars > 0 else 0.66
        else:
            code = dominant_code
            conf = 0.90 if dom_chars > 0 else 0.64

        return LanguageResult(
            code=code,
            label=LANGUAGE_LABELS.get(code, "Undetermined"),
            confidence=round(conf, 2),
            script_breakdown=script_breakdown,
        )

    if has_en:
        conf = 0.86 if en_hits >= 1 else 0.70
        return LanguageResult("en", LANGUAGE_LABELS["en"], round(conf, 2), script_breakdown)

    return LanguageResult("und", LANGUAGE_LABELS["und"], 0.3, script_breakdown)

