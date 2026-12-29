"""Independent 3-stage Code-Word Intelligence pipeline.

Pipeline:
  Input (manual text OR Sarvam-transcribed audio)
    -> Transcript Normalization
    -> Stage 1: Curated Lexicon Matching (multilingual + transliteration variations)
    -> Stage 2: Optional Gemini Contextual Analysis (strictly schema-validated, off by default)
    -> Stage 3: Deterministic Contextual & Ambiguity Verification
    -> Structured Neutral Analysis Results (NEVER triggers existing Alert/Incident/Detection!)
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.models.codewords import CodeWordAnalysis, CodeWordEntry
from app.services.gemini_codeword_adapter import GeminiCodeWordAdapter, get_gemini_codeword_adapter
from app.services.language_id import LANGUAGE_LABELS, identify_segment_language

UNCERTAINTY_NOTICE = (
    "All code-word results are preliminary linguistic interpretations for human review only. "
    "An ordinary word matching a dictionary entry is NOT proof of coded communication or intent."
)

# Neutral contextual cues (English + Kannada + Hindi + Tamil)
_NEGATION_MARKERS = [
    "not ", "never ", "don't ", "didn't ", "won't ", "cannot ", "can't ", "no ", "without ",
    "ಇಲ್ಲ", "ಬೇಡ", "ಅಲ್ಲ", "नहीं", "मत ", "இல்லை", "வேண்டாம்",
]
_HYPOTHETICAL_MARKERS = [
    "if ", "suppose", "maybe", "might", "could be", "joking", "joke", "movie", "film", "story", "dream",
    "ಕನಸು", "ತಮಾಷೆ", "ಸಿನಿಮಾ", "अगर", "शायद", "मज़ाक", "फ़िल्म", "ஒருவேளை", "சினிமா",
]
_REPORTED_SPEECH_MARKERS = [
    "he said", "she said", "they said", "told me", "heard that", "someone said", "according to",
    "ಅಂದರು", "ಹೇಳಿದ", "ಹೇಳಿದ್ರು", "ಕೇಳಿದ್ದೆ", "उसने कहा", "बोला", "सुना", "சொன்னார்",
]
_ORDINARY_CONTEXT_WORDS = [
    "shop", "market", "recipe", "food", "kitchen", "tea", "coffee", "bus", "train", "hospital", "school",
    "weather", "rain", "movie", "song", "brother", "mother", "father", "dinner", "lunch",
    "ಅಂಗಡಿ", "ಊಟ", "ಚಹಾ", "ಕಾಫಿ", "ಮಳೆ", "ಮನೆ", "बाज़ार", "खाना", "चाय", "बारिश", "கடை", "உணவு",
]

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?।])\s+|\n+")
_WHITESPACE_RE = re.compile(r"\s+")
_PUNCT_STRIP_RE = re.compile(r"[^\w\s\u0900-\u097F\u0B80-\u0BFF\u0C80-\u0CFF\u0D00-\u0D7F\u0C00-\u0C7F'-]", re.UNICODE)


def normalize_expression(text: str) -> str:
    """Unicode NFC + casefold + punctuation cleanup while preserving Indic scripts."""
    if not text:
        return ""
    nfc = unicodedata.normalize("NFC", text)
    cleaned = _PUNCT_STRIP_RE.sub(" ", nfc.casefold())
    return _WHITESPACE_RE.sub(" ", cleaned).strip()


def _transliteration_skeleton(norm: str) -> str:
    """Collapse common Romanized vowel/aspiration spelling variants for loose fallback matching."""
    if not norm or any(ord(ch) > 127 for ch in norm):
        return norm
    s = norm.replace("ph", "f").replace("bh", "b").replace("dh", "d").replace("th", "t").replace("kh", "k")
    s = s.replace("aa", "a").replace("ee", "i").replace("oo", "u")
    s = re.sub(r"(.)\1+", r"\1", s)
    return s


def _is_ascii_word(s: str) -> bool:
    return bool(s) and all(ord(ch) < 128 for ch in s)


def _find_occurrences(normalized_transcript: str, candidate: str) -> List[str]:
    """Return matching occurrences respecting word boundaries for ASCII terms."""
    norm_cand = normalize_expression(candidate)
    if not norm_cand:
        return []
    if _is_ascii_word(norm_cand):
        pattern = re.compile(rf"(?<!\w){re.escape(norm_cand)}(?!\w)", re.IGNORECASE)
        return [m.group(0) for m in pattern.finditer(normalized_transcript)]
    # Indic / mixed-script substring match (agglutinative suffixes like 'jail-ಇಂದ' or 'ಗೋಡೆಗಳು')
    count = normalized_transcript.count(norm_cand)
    return [norm_cand] * count


def _extract_excerpt(transcript: str, matched_term: str) -> str:
    sentences = [s.strip() for s in _SENTENCE_SPLIT_RE.split(transcript) if s.strip()]
    target_norm = normalize_expression(matched_term)
    for idx, sent in enumerate(sentences):
        if target_norm and target_norm in normalize_expression(sent):
            parts = []
            if idx > 0:
                parts.append(sentences[idx - 1])
            parts.append(sent)
            if idx + 1 < len(sentences):
                parts.append(sentences[idx + 1])
            joined = " ".join(parts)
            return joined[:360]
    return transcript[:260]


def _detect_context_cues(excerpt: str, full_text: str, occurrence_count: int) -> Tuple[List[str], List[str]]:
    """Return (cues, mitigating_notes) without assuming criminal intent."""
    low = f" {excerpt.lower()} "
    cues: List[str] = []
    notes: List[str] = []

    if "?" in excerpt or "؟" in excerpt:
        cues.append("question")
        notes.append("Appears inside a question.")
    for m in _NEGATION_MARKERS:
        if m in low:
            cues.append("negation")
            notes.append(f"Negation cue detected ('{m.strip()}').")
            break
    for m in _HYPOTHETICAL_MARKERS:
        if m in low:
            cues.append("hypothetical_or_joking")
            notes.append(f"Hypothetical/joking/fictional cue detected ('{m.strip()}').")
            break
    for m in _REPORTED_SPEECH_MARKERS:
        if m in low:
            cues.append("reported_speech")
            notes.append(f"Reported-speech cue detected ('{m.strip()}').")
            break
    for m in _ORDINARY_CONTEXT_WORDS:
        if m in low:
            cues.append("ordinary_context")
            notes.append(f"Ordinary everyday context cue present ('{m.strip()}').")
            break
    if occurrence_count >= 2:
        cues.append("repeated_expression")
    word_count = len(full_text.split())
    if word_count < 4:
        cues.append("short_context")
        notes.append("Very short transcript provides insufficient surrounding context.")
    return cues, notes


@dataclass
class LexiconCandidate:
    entry: CodeWordEntry
    matched_text: str
    occurrence_count: int
    excerpt: str
    match_kind: str  # exact | alias | transliteration


def stage1_lexicon_match(
    db: Session,
    transcript_text: str,
    language_filter: Optional[str] = None,
) -> List[LexiconCandidate]:
    """Match active curated dictionary entries against normalized transcript text."""
    entries = db.query(CodeWordEntry).filter(CodeWordEntry.is_active.is_(True)).all()
    if not entries:
        return []

    norm_transcript = normalize_expression(transcript_text)
    skel_transcript = _transliteration_skeleton(norm_transcript)
    candidates: List[LexiconCandidate] = []

    for entry in entries:
        # Match against entry's language or any code-mixed/auto input
        forms: List[Tuple[str, str]] = [(entry.expression, "exact")]
        for alt in entry.alternative_spellings or []:
            if isinstance(alt, str) and alt.strip():
                forms.append((alt.strip(), "alias"))

        best_match: Optional[Tuple[str, int, str]] = None
        for form, kind in forms:
            hits = _find_occurrences(norm_transcript, form)
            if hits:
                best_match = (hits[0], len(hits), kind)
                break

        # Soft transliteration skeleton match for Latin-script expressions >= 4 chars
        if best_match is None and _is_ascii_word(entry.normalized_expression) and len(entry.normalized_expression) >= 4:
            skel_cand = _transliteration_skeleton(entry.normalized_expression)
            if skel_cand and skel_cand != entry.normalized_expression:
                pat = re.compile(rf"(?<!\w){re.escape(skel_cand)}(?!\w)", re.IGNORECASE)
                hits = [m.group(0) for m in pat.finditer(skel_transcript)]
                if hits:
                    best_match = (entry.expression, len(hits), "transliteration")

        if best_match:
            matched_term, count, kind = best_match
            excerpt = _extract_excerpt(transcript_text, matched_term)
            candidates.append(
                LexiconCandidate(
                    entry=entry,
                    matched_text=matched_term,
                    occurrence_count=count,
                    excerpt=excerpt,
                    match_kind=kind,
                )
            )

    return candidates


def _resolve_match_status(cues: List[str], gemini_finding: Optional[dict]) -> str:
    """Assign strictly neutral linguistic status (never claims guilt or intent)."""
    if "short_context" in cues:
        if gemini_finding and not gemini_finding.get("sufficient_evidence", False):
            return "Insufficient Context"
        return "Insufficient Context"

    if gemini_finding is not None:
        if not gemini_finding.get("sufficient_evidence", False):
            return "Insufficient Context"
        if gemini_finding.get("multiple_possible_meanings", True) and not gemini_finding.get(
            "supports_nonliteral_meaning", False
        ):
            return "Ambiguous"
        if gemini_finding.get("supports_nonliteral_meaning", False) and not any(
            c in cues for c in ("negation", "hypothetical_or_joking", "reported_speech", "ordinary_context")
        ):
            return "Potential Match"
        return "Ambiguous"

    # Local Stage 3 verification fallback (when Gemini is disabled or unavailable)
    if any(c in cues for c in ("negation", "hypothetical_or_joking", "reported_speech", "ordinary_context")):
        return "Ambiguous"
    return "Potential Match"


def run_codeword_analysis(
    db: Session,
    transcript_text: str,
    requested_language: str = "auto",
    context_window: Optional[str] = None,
    analysis_source: str = "TEXT",
    created_by: Optional[str] = None,
    gemini_adapter: Optional[GeminiCodeWordAdapter] = None,
    persist: bool = True,
) -> CodeWordAnalysis:
    """Execute the full independent 3-stage pipeline and optionally persist standalone record."""
    clean_text = (transcript_text or "").strip()
    lid = identify_segment_language(clean_text)
    if requested_language and requested_language not in ("auto", "und"):
        resolved_lang = requested_language
        resolved_label = LANGUAGE_LABELS.get(requested_language.split("-")[0], requested_language)
    else:
        resolved_lang = lid.code
        resolved_label = lid.label

    # Stage 1: Curated Lexicon Matching
    candidates = stage1_lexicon_match(db, clean_text, language_filter=resolved_lang)
    candidate_dicts = [
        {
            "entry_id": c.entry.id,
            "expression": c.entry.expression,
            "language": c.entry.language,
            "contextual_definition": c.entry.contextual_definition,
            "category": c.entry.category,
            "provenance": c.entry.provenance,
            "matched_text": c.matched_text,
            "match_kind": c.match_kind,
            "occurrence_count": c.occurrence_count,
        }
        for c in candidates
    ]

    # Stage 2: Optional Gemini Contextual Analysis
    adapter = gemini_adapter or get_gemini_codeword_adapter()
    gemini_outcome = adapter.analyze_context(
        transcript_text=clean_text,
        language=resolved_lang,
        dictionary_candidates=candidate_dicts,
        context_window=context_window or "",
    )
    gemini_by_expr: Dict[str, dict] = {
        normalize_expression(f.expression): f.model_dump() for f in gemini_outcome.findings
    }

    # Stage 3: Deterministic Contextual & Ambiguity Verification
    matches: List[Dict[str, Any]] = []
    for c in candidates:
        entry = c.entry
        cues, notes = _detect_context_cues(c.excerpt, clean_text, c.occurrence_count)
        g_find = gemini_by_expr.get(normalize_expression(entry.expression)) or gemini_by_expr.get(
            entry.normalized_expression
        )
        status_label = _resolve_match_status(cues, g_find)

        possible_interp = (
            (g_find or {}).get("possible_interpretation")
            or f"Locally defined entry ({entry.category}): {entry.contextual_definition}"
        )
        literal_interp = (
            (g_find or {}).get("ordinary_literal_interpretation")
            or f"Ordinary literal usage of '{c.matched_text}' in everyday {entry.language.upper()} conversation."
        )
        uncertainty_parts = list(notes)
        if g_find and g_find.get("uncertainty_explanation"):
            uncertainty_parts.append(g_find["uncertainty_explanation"])
        if not uncertainty_parts:
            uncertainty_parts.append(
                "Dictionary match alone does not prove nonliteral meaning; confirm surrounding intent via human review."
            )
        addl_context = (
            (g_find or {}).get("additional_context_needed")
            or "Full turn-by-turn audio context, speaker relationship, and prior conversation history."
        )

        matches.append(
            {
                "entry_id": entry.id,
                "expression": entry.expression,
                "matched_text": c.matched_text,
                "language": entry.language,
                "category": entry.category,
                "provenance": entry.provenance,
                "lexicon_definition": entry.contextual_definition,
                "excerpt": c.excerpt,
                "status": status_label,
                "possible_interpretation": possible_interp,
                "ordinary_literal_interpretation": literal_interp,
                "uncertainty_explanation": " ".join(uncertainty_parts),
                "additional_context_needed": addl_context,
                "context_cues": cues,
                "occurrence_count": c.occurrence_count,
                "dictionary_confidence": entry.confidence,
                "source": "LEXICON+GEMINI" if g_find else "LEXICON",
            }
        )

    if not matches:
        overall = "No Match"
        lex_status = "NO_MATCH"
    else:
        lex_status = "MATCHED"
        statuses = {m["status"] for m in matches}
        if "Potential Match" in statuses:
            overall = "Potential Match"
        elif "Ambiguous" in statuses:
            overall = "Ambiguous"
        else:
            overall = "Insufficient Context"

    record = CodeWordAnalysis(
        transcript_text=clean_text,
        language=resolved_lang,
        analysis_source=analysis_source,
        lexicon_results={
            "status": lex_status,
            "language_label": resolved_label,
            "match_count": len(matches),
            "matches": matches,
            "uncertainty_notice": UNCERTAINTY_NOTICE,
        },
        gemini_results=gemini_outcome.to_dict(),
        overall_status=overall,
        created_by=created_by,
    )
    if persist:
        db.add(record)
        db.commit()
        db.refresh(record)
    return record
