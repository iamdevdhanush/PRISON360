"""Unit tests for Sarvam 105B full-context conversation investigator."""

from __future__ import annotations

import httpx
import pytest

from app.core.config import get_settings
from app.services import sarvam_investigator as si


def test_investigate_empty_segments():
    rep = si.investigate_segments([])
    assert rep.status == "UNAVAILABLE"


def test_investigate_missing_key_falls_back(monkeypatch):
    monkeypatch.setenv("SARVAM_API_KEY", "")
    get_settings.cache_clear()
    try:
        rep = si.investigate_segments(
            [{"segment_index": 0, "start_time_sec": 0.0, "speaker_label": "S1", "text": "test line"}]
        )
        assert rep.status == "UNAVAILABLE"
    finally:
        get_settings.cache_clear()


def test_investigate_valid_json_and_fence_stripping(monkeypatch):
    monkeypatch.setenv("SARVAM_API_KEY", "fake-test-key")
    monkeypatch.setenv("SARVAM_LLM_ENABLED", "true")
    get_settings.cache_clear()

    class _FakeResp:
        status_code = 200

        def json(self):
            return {
                "choices": [
                    {
                        "message": {
                            "content": (
                                "```json\n"
                                '{"is_suspicious": true, "overall_category": "ESCAPE", "overall_priority": "CRITICAL", '
                                '"context_classification": "DIRECT_INDICATOR", "confidence": 0.91, '
                                '"executive_summary": "Cross-turn escape plan with vehicle and coordinates.", '
                                '"cross_turn_links": ["turn 0 jump + turn 1 latitude"], '
                                '"coded_or_disguised_phrases": ["3.5 latitude"], '
                                '"mitigating_context": "", '
                                '"recommended_actions": ["Verify audio turn 0 and turn 1"], '
                                '"segment_findings": ['
                                '{"segment_index": 0, "is_suspicious": true, "category_code": "ESCAPE", '
                                '"priority": "CRITICAL", "context_classification": "DIRECT_INDICATOR", '
                                '"confidence": 0.9, "reason": "escape jump cue"}'
                                "]}\n```"
                            )
                        }
                    }
                ]
            }

    monkeypatch.setattr(httpx, "post", lambda *a, **kw: _FakeResp())
    try:
        rep = si.investigate_segments(
            [
                {"segment_index": 0, "start_time_sec": 0.0, "speaker_label": "S1", "text": "jump now, gaadi ready"},
                {"segment_index": 1, "start_time_sec": 4.0, "speaker_label": "S2", "text": "3.5 latitude"},
            ]
        )
        assert rep.status == "COMPLETED"
        assert rep.is_suspicious is True
        assert rep.overall_category == "ESCAPE"
        assert rep.overall_priority == "CRITICAL"
        assert len(rep.cross_turn_links) == 1
        assert len(rep.segment_findings) == 1
    finally:
        get_settings.cache_clear()


def test_investigate_handles_malformed_and_timeout(monkeypatch):
    monkeypatch.setenv("SARVAM_API_KEY", "fake-test-key")
    monkeypatch.setenv("SARVAM_LLM_ENABLED", "true")
    get_settings.cache_clear()

    class _BadResp:
        status_code = 200

        def json(self):
            return {"choices": [{"message": {"content": "NOT JSON AT ALL"}}]}

    monkeypatch.setattr(httpx, "post", lambda *a, **kw: _BadResp())
    try:
        rep_bad = si.investigate_segments(
            [{"segment_index": 0, "start_time_sec": 0.0, "speaker_label": "S1", "text": "hello"}]
        )
        assert rep_bad.status == "FAILED"

        def _timeout(*a, **kw):
            raise httpx.TimeoutException("timed out")

        monkeypatch.setattr(httpx, "post", _timeout)
        rep_to = si.investigate_segments(
            [{"segment_index": 0, "start_time_sec": 0.0, "speaker_label": "S1", "text": "hello"}]
        )
        assert rep_to.status == "FAILED"
    finally:
        get_settings.cache_clear()

