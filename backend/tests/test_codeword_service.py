"""Unit tests for the independent Code-Word Intelligence service (Sarvam AI STT base + local lexicon)."""

from __future__ import annotations

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.core.database import Base
from app.models import annotations as _annotations_models  # noqa: F401
from app.models import codewords as _codewords_models  # noqa: F401
from app.models import entities as _entities_models  # noqa: F401
from app.models.codewords import CodeWordEntry
from app.services.codeword_service import normalize_expression, run_codeword_analysis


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


def test_lexicon_match_local_only_and_indic_support(isolated_db):
    _add_fictional_entry(isolated_db, "blue parcel", language="en", alts=["blu parsel"])
    _add_fictional_entry(isolated_db, "ನೀಲಿ ಪ್ಯಾಕೆಟ್", language="kn")

    res_en = run_codeword_analysis(
        isolated_db,
        transcript_text="Please hand over the blue parcel after lunch time.",
    )
    assert res_en.gemini_results["status"] == "REMOVED"
    assert res_en.overall_status == "Ambiguous"  # 'lunch' is an ordinary everyday context cue!
    assert len(res_en.lexicon_results["matches"]) == 1
    assert res_en.lexicon_results["matches"][0]["source"] == "LEXICON"

    res_kn = run_codeword_analysis(
        isolated_db,
        transcript_text="ಅವನು ನಾಳೆ ನೀಲಿ ಪ್ಯಾಕೆಟ್ ತರ್ತಾನೆ ಅಂತ.",
    )
    assert res_kn.overall_status == "Potential Match"
    assert res_kn.lexicon_results["matches"][0]["language"] == "kn"


def test_no_match_and_short_context(isolated_db):
    _add_fictional_entry(isolated_db, "lantern")

    res_none = run_codeword_analysis(
        isolated_db,
        transcript_text="The court hearing is scheduled for Friday morning.",
    )
    assert res_none.overall_status == "No Match"
    assert res_none.lexicon_results["matches"] == []

    res_short = run_codeword_analysis(
        isolated_db,
        transcript_text="lantern now",
    )
    assert res_short.overall_status == "Insufficient Context"


def test_context_cues_suppress_overconfident_claims(isolated_db):
    _add_fictional_entry(isolated_db, "red box")

    cases = [
        ("Did he actually mention the red box yesterday?", "question"),
        ("He said in the movie the red box was empty.", "reported_speech"),
        ("We are not looking for any red box today.", "negation"),
        ("Just joking about the red box in that film.", "hypothetical_or_joking"),
    ]
    for sentence, expected_cue in cases:
        res = run_codeword_analysis(isolated_db, transcript_text=sentence)
        match = res.lexicon_results["matches"][0]
        assert expected_cue in match["context_cues"], f"Missing {expected_cue} for: {sentence}"
        assert match["status"] in ("Ambiguous", "Insufficient Context") or expected_cue == "question"
