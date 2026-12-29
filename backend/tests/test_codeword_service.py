"""Unit tests for the independent Code-Word Intelligence service & Gemini adapter."""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.database import Base
from app.models import annotations as _annotations_models  # noqa: F401
from app.models import codewords as _codewords_models  # noqa: F401
from app.models import entities as _entities_models  # noqa: F401
from app.models.codewords import CodeWordEntry
from app.schemas.codewords import GeminiFinding
from app.services.codeword_service import normalize_expression, run_codeword_analysis
from app.services.gemini_codeword_adapter import GeminiAnalysisOutcome, GeminiCodeWordAdapter


@pytest.fixture()
def isolated_db():
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(bind=engine)
    Session = sessionmaker(bind=engine, future=True)
    db = Session()
    try:
        yield db
    finally:
        db.close()
        engine.dispose()


def _add_fictional_entry(db, expression: str, language: str = "en", alts=None):
    entry = CodeWordEntry(
        expression=expression,
        normalized_expression=normalize_expression(expression),
        language=language,
        alternative_spellings=alts or [],
        contextual_definition="FICTIONAL_TEST_DATA: synthetic unit-test phrase with no real-world meaning.",
        category="TEST_EXPRESSION",
        provenance="FICTIONAL_TEST_DATA",
        confidence=0.6,
        is_active=True,
    )
    db.add(entry)
    db.commit()
    return entry


def test_lexicon_match_disabled_gemini_and_indic_support(isolated_db):
    _add_fictional_entry(isolated_db, "blue parcel", language="en", alts=["blu parsel"])
    _add_fictional_entry(isolated_db, "ನೀಲಿ ಪ್ಯಾಕೆಟ್", language="kn")

    disabled_adapter = GeminiCodeWordAdapter(api_key="", enabled=False)

    res_en = run_codeword_analysis(
        isolated_db,
        transcript_text="Please hand over the blue parcel after lunch time.",
        gemini_adapter=disabled_adapter,
    )
    assert res_en.gemini_results["status"] == "DISABLED"
    assert res_en.overall_status == "Ambiguous"  # 'lunch' is an ordinary everyday context cue!
    assert len(res_en.lexicon_results["matches"]) == 1

    res_kn = run_codeword_analysis(
        isolated_db,
        transcript_text="ಅವನು ನಾಳೆ ನೀಲಿ ಪ್ಯಾಕೆಟ್ ತರ್ತಾನೆ ಅಂತ.",
        gemini_adapter=disabled_adapter,
    )
    assert res_kn.overall_status == "Potential Match"
    assert res_kn.lexicon_results["matches"][0]["language"] == "kn"


def test_no_match_and_short_context(isolated_db):
    _add_fictional_entry(isolated_db, "lantern")
    disabled_adapter = GeminiCodeWordAdapter(api_key="", enabled=False)

    res_none = run_codeword_analysis(
        isolated_db,
        transcript_text="The court hearing is scheduled for Friday morning.",
        gemini_adapter=disabled_adapter,
    )
    assert res_none.overall_status == "No Match"
    assert res_none.lexicon_results["matches"] == []

    res_short = run_codeword_analysis(
        isolated_db,
        transcript_text="lantern now",
        gemini_adapter=disabled_adapter,
    )
    assert res_short.overall_status == "Insufficient Context"


def test_negation_question_and_reported_speech_mark_ambiguous(isolated_db):
    _add_fictional_entry(isolated_db, "red ticket")
    disabled_adapter = GeminiCodeWordAdapter(api_key="", enabled=False)

    for sentence in (
        "He said someone mentioned a red ticket yesterday.",
        "I did not ask for any red ticket here.",
        "If someone jokes about a red ticket, ignore it.",
    ):
        res = run_codeword_analysis(isolated_db, transcript_text=sentence, gemini_adapter=disabled_adapter)
        assert res.overall_status == "Ambiguous", f"Expected Ambiguous for: {sentence}"


def test_gemini_malformed_response_and_exception_fallback(isolated_db, monkeypatch):
    _add_fictional_entry(isolated_db, "silver key")
    adapter = GeminiCodeWordAdapter(api_key="fake-key-for-mock", enabled=True, timeout_seconds=5.0)

    # 1. Malformed non-JSON output -> discarded safely
    monkeypatch.setattr(adapter, "_invoke_sdk", lambda prompt: "NOT VALID JSON {{{")
    res_bad = run_codeword_analysis(
        isolated_db,
        transcript_text="Bring the silver key tomorrow evening.",
        gemini_adapter=adapter,
    )
    assert res_bad.gemini_results["status"] == "INVALID_RESPONSE"
    assert len(res_bad.lexicon_results["matches"]) == 1  # lexicon still works!

    # 2. Rate-limit error -> graceful fallback
    def _raise_429(_prompt):
        raise RuntimeError("429 RESOURCE_EXHAUSTED quota exceeded")

    monkeypatch.setattr(adapter, "_invoke_sdk", _raise_429)
    res_429 = run_codeword_analysis(
        isolated_db,
        transcript_text="Bring the silver key tomorrow evening.",
        gemini_adapter=adapter,
    )
    assert res_429.gemini_results["status"] == "RATE_LIMITED"
    assert len(res_429.lexicon_results["matches"]) == 1


def test_gemini_valid_structured_response_integrated(isolated_db):
    _add_fictional_entry(isolated_db, "green envelope")

    class _FakeGemini(GeminiCodeWordAdapter):
        def analyze_context(self, transcript_text, language, dictionary_candidates, context_window=""):
            return GeminiAnalysisOutcome(
                status="COMPLETED",
                model="mock-gemini",
                note="ok",
                summary_note="Neutral mock review completed.",
                findings=[
                    GeminiFinding(
                        expression="green envelope",
                        dictionary_match_present=True,
                        supports_nonliteral_meaning=False,
                        multiple_possible_meanings=True,
                        sufficient_evidence=True,
                        possible_interpretation="Could refer to the locally defined test expression.",
                        ordinary_literal_interpretation="Literally a green-colored paper envelope.",
                        uncertainty_explanation="No corroborating action cues in surrounding sentence.",
                        additional_context_needed="Check prior turns.",
                    )
                ],
            )

    res = run_codeword_analysis(
        isolated_db,
        transcript_text="Drop the green envelope at the desk before noon.",
        gemini_adapter=_FakeGemini(api_key="", enabled=False),
    )
    assert res.gemini_results["status"] == "COMPLETED"
    assert res.overall_status == "Ambiguous"
    assert res.lexicon_results["matches"][0]["source"] == "LEXICON+GEMINI"

