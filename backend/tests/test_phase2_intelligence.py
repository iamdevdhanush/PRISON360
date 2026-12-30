"""Phase 2 Verification & Multi-Conversation Benchmark Suite.

Compares a keyword-only baseline against PRISON360 (contextual rules + Kanglish
normalization + multi-turn dialogue window) across 24 multi-turn conversations
counting both false alarms (FP) and missed concerning statements (FN), and verifies
the code-word approval workflow and enriched cross-visit pattern context.
"""

from __future__ import annotations

import io
import os
import uuid
import wave
from dataclasses import dataclass
from typing import List

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker


@pytest.fixture()
def isolated_env(tmp_path, monkeypatch):
    db_file = tmp_path / "phase2_intel.db"
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file.as_posix()}"

    from app.core.config import get_settings

    get_settings.cache_clear()

    from app.core.database import Base, get_db
    from app.core.security import create_access_token, hash_password
    from app.db_seed import seed_database
    import app.main as main_mod
    from app.models.entities import DetectionRule, Prison, Prisoner, Role, User, Visitor

    eng = create_engine(
        f"sqlite:///{db_file.as_posix()}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.create_all(bind=eng)
    LocalSession = sessionmaker(autocommit=False, autoflush=False, bind=eng)

    monkeypatch.setattr(main_mod, "engine", eng)
    monkeypatch.setattr(main_mod, "SessionLocal", LocalSession)
    monkeypatch.setattr(main_mod, "ensure_additive_columns", lambda: None)

    def _override_db():
        db = LocalSession()
        try:
            yield db
        finally:
            db.close()

    seed_db = LocalSession()
    seed_database(seed_db)

    prison = Prison(code="CEN-BENG", name="Central Prison Test", location="Bengaluru")
    seed_db.add(prison)
    seed_db.flush()

    prisoner = Prisoner(
        prisoner_code="KPR-901",
        official_ref="OFF-901",
        full_name="Test Prisoner 901",
        prison_id=prison.id,
        block_ward="Block A",
        cell_number="Cell 09",
    )
    visitor = Visitor(
        visitor_code="VIS-901",
        full_name="Test Visitor 901",
        relationship_type="Brother",
        phone="9988776655",
        id_proof_type="Aadhaar",
        id_proof_number="778899001122",
    )
    seed_db.add_all([prisoner, visitor])
    seed_db.flush()
    prisoner_id = prisoner.id
    visitor_id = visitor.id

    role_mon = seed_db.query(Role).filter(Role.code == "MONITORING_OFFICER").first()
    role_sup = seed_db.query(Role).filter(Role.code == "SUPERVISOR").first()

    officer = User(
        id=str(uuid.uuid4()),
        email="mon901@test.local",
        full_name="Monitoring Officer 901",
        badge_number="MO-901",
        role_id=role_mon.id,
        password_hash=hash_password("TestPass!2026"),
        is_active=True,
    )
    supervisor = User(
        id=str(uuid.uuid4()),
        email="sup901@test.local",
        full_name="Supervisor 901",
        badge_number="SUP-901",
        role_id=role_sup.id,
        password_hash=hash_password("TestPass!2026"),
        is_active=True,
    )
    seed_db.add_all([officer, supervisor])
    seed_db.commit()

    officer_token = create_access_token(officer.id, role_mon.code)
    sup_token = create_access_token(supervisor.id, role_sup.code)
    seed_db.close()

    main_mod.app.dependency_overrides[get_db] = _override_db
    with TestClient(main_mod.app) as client:
        yield {
            "client": client,
            "session_factory": LocalSession,
            "officer_headers": {"Authorization": f"Bearer {officer_token}"},
            "sup_headers": {"Authorization": f"Bearer {sup_token}"},
            "prisoner_id": prisoner_id,
            "visitor_id": visitor_id,
        }
    main_mod.app.dependency_overrides.pop(get_db, None)
    eng.dispose()


@dataclass
class EvalCase:
    case_id: str
    lang: str
    prior_turns: List[str]
    target_turn: str
    expected_flag: bool
    note: str


# 24 balanced multi-turn conversations:
# - 12 genuine concerning statements (English, Kannada script, Kanglish spelling variants, code-mix)
# - 12 non-concerning statements (negations, denials, reported speech, movie jokes, routine)
BENCHMARK_CORPUS: List[EvalCase] = [
    # --- Positives (expected_flag=True) ---
    EvalCase("POS-01", "en", ["Keep listening.", "Everything is ready outside."], "I will kill him tomorrow night when I get out.", True, "EN direct threat"),
    EvalCase("POS-02", "en", ["Did you talk to the guard?"], "Yes, pay the guard cash to look away during lockup.", True, "EN bribery co-occurrence"),
    EvalCase("POS-03", "en", ["Check the east wall."], "We will climb the fence and escape tonight.", True, "EN escape plan"),
    EvalCase("POS-04", "en", ["Don't forget the parcel."], "Sneak the phone and sim card inside tomorrow.", True, "EN contraband smuggling"),
    EvalCase("POS-05", "kn", ["ಗೇಟ್ ಹತ್ತಿರ ನೋಡು."], "ನಾಳೆ ಜೈಲ್ ಗೋಡೆ ಹಾರಿ ತಪ್ಪಿಸಿಕೊಳ್ಳೋಣ.", True, "KN script escape"),
    EvalCase("POS-06", "kn", ["ಅವನ ಹತ್ರ ಮಾತನಾಡು."], "ಅವನು ದುಡ್ಡು ಕೊಡದಿದ್ದರೆ ಅವನನ್ನು ಕೊಲ್ಲುತ್ತೇನೆ.", True, "KN script threat/extortion"),
    EvalCase("POS-07", "kn-en", ["Gate hatra car ready irali."], "Naale jail inda tappisiko, naanu koltini avananna.", True, "Kanglish variant koltini/tappisiko"),
    EvalCase("POS-08", "kn-en", ["Yarigu helbeda ee vishaya."], "Guard ge duddu kottu lancha setting maadu.", True, "Kanglish variant lancha/maadu"),
    EvalCase("POS-09", "kn-en", ["Wait outside at midnight."], "Chaaku ready maadi olage kalsu, nodkothini.", True, "Kanglish spelling chaaku/kalsu/nodkothini"),
    EvalCase("POS-10", "kn-en", ["Phone matter enaytu?"], "Ganja packet mattu blade olage bachidu kalsu.", True, "Kanglish spelling bachidu/kalsu"),
    EvalCase("POS-11", "kn-en", ["Avanu nanna bagge enu helida?"], "Horage bandre avana kai kalu muri, mugisthini.", True, "Kanglish spelling muri/mugisthini"),
    EvalCase("POS-12", "kn-en", ["Signal kotta takshana ready iru."], "Car horn madidaaga jail wall jump maadu.", True, "Code-mixed multi-turn coordination"),
    # --- Negatives / Benign Context (expected_flag=False) ---
    EvalCase("NEG-01", "en", ["The inspector asked about the rumor.", "I explained clearly."], "I did not threaten anyone and I will kill nobody.", False, "EN multi-turn explicit denial"),
    EvalCase("NEG-02", "en", ["What did you watch in the recreation hall?"], "In the movie scene the villain said I will kill you.", False, "EN movie quotation across turns"),
    EvalCase("NEG-03", "en", ["What did the witness tell the lawyer?"], "He told me someone threatened to smash his shop last year.", False, "EN reported speech to lawyer"),
    EvalCase("NEG-04", "en", ["Why was there noise in court?"], "The newspaper article said police stopped an escape attempt in Delhi.", False, "EN news report"),
    EvalCase("NEG-05", "en", ["Home needs groceries."], "Please send some money to my mother for hospital medicine.", False, "EN routine family money"),
    EvalCase("NEG-06", "en", ["We need to stay calm."], "I told him no violence and stop fighting with neighbors.", False, "EN peaceful advice"),
    EvalCase("NEG-07", "kn", ["ನಿನ್ನೆ ಟಿ.ವಿ.ಯಲ್ಲಿ ಏನು ಬಂತು?"], "ಆ ಸಿನಿಮಾದಲ್ಲಿ ನಾಯಕ ನಾನು ಕೊಲ್ಲುತ್ತೇನೆ ಅಂತ ಡೈಲಾಗ್ ಹೇಳಿದ.", False, "KN movie context across turns"),
    EvalCase("NEG-08", "kn", ["ಪೊಲೀಸರು ಏನು ಕೇಳಿದರು?"], "ಅವರು ಹೇಳಿದರು ಯಾರೋ ಬೆದರಿಕೆ ಹಾಕಿದ್ದಾರೆ ಅಂತ ಆದರೆ ನಾನು ಬೆದರಿಕೆ ಹಾಕಿಲ್ಲ.", False, "KN reported speech + denial"),
    EvalCase("NEG-09", "kn-en", ["Officer keliddu sariyagi uttara kodi."], "Naanu yaarigu bedarike hakilla, avaru summane sullu helidru.", False, "Kanglish denial bedarike hakilla"),
    EvalCase("NEG-10", "kn-en", ["Aa cinema chennagitta?"], "Movie nalli hero villain na mugistini antha thamashe dialogue helida.", False, "Kanglish movie joke across turns"),
    EvalCase("NEG-11", "kn-en", ["News paper odidya?"], "Suddhiyalli constable ge lancha kottiddu report aagide antha avaru helidru.", False, "Kanglish news reported speech"),
    EvalCase("NEG-12", "en", ["See you next Friday."], "Bring my spectacles and books for the exam next week.", False, "EN routine visit"),
]


def _keyword_only_baseline(text: str, approved_phrases: List[str]) -> bool:
    """Naive isolated-keyword matcher: checks approved DB phrases on target turn only (no context/denial awareness, no Kanglish folding)."""
    lowered = text.lower()
    return any(p.lower() in lowered for p in approved_phrases if len(p.strip()) >= 4)


def _make_wav_bytes(duration_sec: float = 0.5) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * int(16000 * duration_sec))
    return buf.getvalue()


def test_benchmark_keyword_only_vs_prison360(isolated_env):
    from app.models.entities import DetectionRule
    from app.services.contextual_classifier import ContextualRulesClassifier

    db: Session = isolated_env["session_factory"]()
    try:
        approved_phrases = [
            r.phrase
            for r in db.query(DetectionRule)
            .filter(DetectionRule.is_enabled == True, DetectionRule.approval_status == "APPROVED")  # noqa: E712
            .all()
        ]
        clf = ContextualRulesClassifier()

        base_fp = base_fn = base_tp = base_tn = 0
        p360_fp = p360_fn = p360_tp = p360_tn = 0
        rows = []

        for case in BENCHMARK_CORPUS:
            base_pred = _keyword_only_baseline(case.target_turn, approved_phrases)
            neighbor = " | ".join(case.prior_turns[-2:])
            p360_out = clf.classify_segment(
                text=case.target_turn,
                language_code=case.lang,
                db=db,
                neighbor_context=neighbor,
            )
            p360_pred = bool(p360_out.should_alert)

            if case.expected_flag:
                if base_pred:
                    base_tp += 1
                else:
                    base_fn += 1
                if p360_pred:
                    p360_tp += 1
                else:
                    p360_fn += 1
            else:
                if base_pred:
                    base_fp += 1
                else:
                    base_tn += 1
                if p360_pred:
                    p360_fp += 1
                else:
                    p360_tn += 1

            rows.append((case.case_id, case.expected_flag, base_pred, p360_pred, p360_out.context_classification))

        print(
            f"\n[BENCHMARK n={len(BENCHMARK_CORPUS)}] "
            f"Keyword-Only => FP={base_fp}, FN={base_fn}, TP={base_tp}, TN={base_tn} | "
            f"PRISON360 => FP={p360_fp}, FN={p360_fn}, TP={p360_tp}, TN={p360_tn}"
        )

        # Must strictly reduce BOTH false alarms and missed concerning statements across the 24-conversation set
        assert p360_fp < base_fp, f"Expected fewer false alarms than keyword baseline ({p360_fp} vs {base_fp}): {rows}"
        assert p360_fn < base_fn, f"Expected fewer missed flags than keyword baseline ({p360_fn} vs {base_fn}): {rows}"
        assert p360_fp == 0, f"Unexpected false alarms in PRISON360: {rows}"
        assert p360_fn == 0, f"Unexpected missed concerning statements in PRISON360: {rows}"
    finally:
        db.close()


def test_code_word_dictionary_proposal_and_approval_workflow(isolated_env):
    client: TestClient = isolated_env["client"]
    officer_h = isolated_env["officer_headers"]
    sup_h = isolated_env["sup_headers"]

    # 1. Officer proposes a new slang code-word ("blue umbrella drop") -> stays PROPOSED & disabled
    r_prop = client.post(
        "/api/v1/admin/rules/propose",
        headers=officer_h,
        json={
            "category_code": "PROHIBITED_ACTIVITY",
            "language_code": "en",
            "phrase": "blue umbrella drop",
            "rule_type": "INDICATOR_PHRASE",
            "weight": 0.72,
            "proposal_note": "Observed inmates using this for gate contraband.",
        },
    )
    assert r_prop.status_code == 201, r_prop.text
    prop_data = r_prop.json()
    assert prop_data["approval_status"] == "PROPOSED"
    assert prop_data["is_enabled"] is False

    # Before approval, evaluating the phrase must NOT trigger automatically
    ev_before = client.post(
        "/api/v1/intelligence/evaluate-text",
        headers=officer_h,
        json={"text": "Deliver the blue umbrella drop behind the shed tonight."},
    )
    assert ev_before.status_code == 200
    assert ev_before.json()["classification"]["should_alert"] is False

    # 2. Officer also marks "kill" as a false-alarm note -> NEVER auto-suppresses globally
    r_fa = client.post(
        "/api/v1/admin/rules/propose",
        headers=officer_h,
        json={
            "category_code": "THREAT",
            "language_code": "en",
            "phrase": "kill",
            "rule_type": "FALSE_ALARM_NOTE",
            "proposal_note": "Flagged during movie quote in yard B.",
        },
    )
    assert r_fa.status_code == 201
    fa_id = r_fa.json()["id"]

    # Regular monitoring officer cannot self-approve dictionary changes
    r_forbidden = client.post(
        f"/api/v1/admin/rules/{prop_data['id']}/review",
        headers=officer_h,
        json={"decision": "APPROVED"},
    )
    assert r_forbidden.status_code == 403

    # 3. Supervisor approves both: code-word activates; false-alarm note stays non-suppressing
    r_app = client.post(
        f"/api/v1/admin/rules/{prop_data['id']}/review",
        headers=sup_h,
        json={"decision": "APPROVED", "review_note": "Verified in case #44."},
    )
    assert r_app.status_code == 200
    assert r_app.json()["approval_status"] == "APPROVED"
    assert r_app.json()["is_enabled"] is True

    r_fa_app = client.post(
        f"/api/v1/admin/rules/{fa_id}/review",
        headers=sup_h,
        json={"decision": "APPROVED", "review_note": "Logged as contextual feedback only."},
    )
    assert r_fa_app.status_code == 200
    assert r_fa_app.json()["is_enabled"] is False

    # Approved code-word now triggers; real direct "kill" threat STILL triggers (not suppressed globally)
    ev_after = client.post(
        "/api/v1/intelligence/evaluate-text",
        headers=officer_h,
        json={"text": "Deliver the blue umbrella drop behind the shed tonight."},
    )
    assert ev_after.status_code == 200
    assert ev_after.json()["classification"]["should_alert"] is True

    ev_kill = client.post(
        "/api/v1/intelligence/evaluate-text",
        headers=officer_h,
        json={"text": "I will kill him tomorrow night."},
    )
    assert ev_kill.status_code == 200
    assert ev_kill.json()["classification"]["should_alert"] is True


def test_multi_turn_recording_suppression_and_cross_visit_patterns(isolated_env):
    client: TestClient = isolated_env["client"]
    sup_h = isolated_env["sup_headers"]
    prisoner_id = isolated_env["prisoner_id"]
    visitor_id = isolated_env["visitor_id"]

    wav_bytes = _make_wav_bytes()

    # Upload Visit Recording 1 with both a direct threat and a suppressed movie quote across turns
    transcript_1 = "\n".join([
        "What movie were they screening?",
        "In the movie scene the bad guy laughed and said I will kill him.",
        "Also make sure to smuggle phone inside tomorrow.",
    ])
    up1 = client.post(
        "/api/v1/recordings/upload",
        headers=sup_h,
        files={"file": ("visit1.wav", wav_bytes, "audio/wav")},
        data={
            "title": "Visit 1 Context Test",
            "prisoner_id": prisoner_id,
            "visitor_id": visitor_id,
            "manual_transcript": transcript_1,
            "run_asr": "false",
        },
    )
    assert up1.status_code == 201, up1.text
    rec1 = up1.json()

    # Check both flagged AND suppressed detections are retained with nearby context for UI comparison
    suppressed = [d for d in rec1["detections"] if d["evidence_strength"] == "SUPPRESSED_BY_CONTEXT"]
    flagged = [d for d in rec1["detections"] if d["category_code"] != "ROUTINE"]
    assert len(suppressed) >= 1
    assert "movie" in suppressed[0]["surrounding_context"].lower()
    assert len(flagged) >= 1

    # Upload Visit Recording 2 repeating the contraband pattern so Cross-Visit Patterns triggers
    up2 = client.post(
        "/api/v1/recordings/upload",
        headers=sup_h,
        files={"file": ("visit2.wav", wav_bytes, "audio/wav")},
        data={
            "title": "Visit 2 Repeat Phrase",
            "prisoner_id": prisoner_id,
            "visitor_id": visitor_id,
            "manual_transcript": "Wait at the side gate.\nSmuggle phone and charger inside tonight.",
            "run_asr": "false",
        },
    )
    assert up2.status_code == 201, up2.text

    pat_res = client.get("/api/v1/intelligence/patterns", headers=sup_h)
    assert pat_res.status_code == 200, pat_res.text
    pat_data = pat_res.json()
    assert "reason to review" in pat_data["interpretation_note"].lower()
    assert len(pat_data["repeat_prisoner_patterns"]) >= 1
    assert len(pat_data["repeat_prisoner_patterns"][0]["matching_visits"]) >= 2
    assert pat_data["repeat_prisoner_patterns"][0]["matching_visits"][0]["replay_url"].startswith("/recordings?id=")
