"""Idempotent five-record synthetic demo loader for Visitor & Conversation History.

All records created here are clearly marked with is_demo_data=True and '[DEMO]' labels
for jury demonstration. Audio files are synthesized locally as valid 16 kHz mono WAV
recordings (no real prisoner data and no fabricated cloud inference).
"""

from __future__ import annotations

import io
import math
import secrets
import struct
import wave
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy.orm import Session

from app.core.security import hash_password
from app.core.storage import get_storage_backend
from app.db_seed import seed_database
from app.models.entities import (
    Alert,
    Assignment,
    AssignmentHistory,
    Constable,
    Detection,
    Prison,
    Prisoner,
    Recording,
    Role,
    Room,
    TranscriptSegment,
    User,
    Visitor,
)
from app.services.audio_utils import inspect_audio_metadata


def _synthesize_wav_bytes(duration_sec: float, segment_freqs: List[tuple[float, float, float]]) -> bytes:
    """Create a valid 16 kHz mono 16-bit PCM WAV with soft speech-like cadence tones."""
    sample_rate = 16000
    n_frames = int(duration_sec * sample_rate)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(n_frames):
            t = i / sample_rate
            freq = 220.0
            amp = 0.08
            for s_t, e_t, f_hz in segment_freqs:
                if s_t <= t <= e_t:
                    freq = f_hz
                    # Gentle syllabic pulse envelope
                    pulse = 0.5 + 0.5 * math.sin(2.0 * math.pi * 2.5 * t)
                    amp = 0.18 + 0.22 * pulse
                    break
            val = int(32767.0 * amp * math.sin(2.0 * math.pi * freq * t))
            frames.extend(struct.pack("<h", max(-32767, min(32767, val))))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


def _get_or_create_demo_admin(db: Session) -> User:
    admin = (
        db.query(User)
        .join(Role, User.role_id == Role.id)
        .filter(Role.code.in_(["SUPER_ADMIN", "ADMIN"]), User.is_active == True)  # noqa: E712
        .first()
    )
    if admin:
        return admin
    raise RuntimeError(
        "No active SUPER_ADMIN/ADMIN account exists. Run 'python -m app.cli create-super-admin' first."
    )


def seed_visitor_history_demo(db: Session, actor: Optional[User] = None) -> Dict[str, Any]:
    """Load 1 demo prisoner, 3 demo visitors, 5 dated visits, and 5 authorised WAV recordings."""
    seed_database(db)
    admin = actor or _get_or_create_demo_admin(db)
    storage = get_storage_backend()

    prison = db.query(Prison).order_by(Prison.created_at.asc()).first()
    if not prison:
        prison = Prison(
            code="KP-BLR-HQ",
            name="Parappana Agrahara Central Prison",
            location="Bengaluru, Karnataka",
            is_active=True,
        )
        db.add(prison)
        db.flush()

    prisoner = db.query(Prisoner).filter(Prisoner.prisoner_code == "KPR-DEMO-501").first()
    if not prisoner:
        prisoner = Prisoner(
            prisoner_code="KPR-DEMO-501",
            official_ref="KPR/DEMO/2026/501",
            full_name="Karthik Gowda [DEMO]",
            prison_id=prison.id,
            block_ward="Block D (Demo)",
            cell_number="Cell 09",
            age=31,
            gender="Male",
            record_status="ACTIVE",
            is_active=True,
            calling_allowed=True,
            admin_notes="FICTIONAL DEMO PRISONER for Visitor & Conversation History jury demonstration.",
            created_by_id=admin.id,
        )
        db.add(prisoner)
        db.flush()

    visitors_spec = [
        ("VIS-DEMO-A", "Raghavendra K [DEMO]", "9845099001", "Brother", "Aadhaar", "DEMO-1101"),
        ("VIS-DEMO-B", "Suma Devi [DEMO]", "9845099002", "Mother", "Aadhaar", "DEMO-2202"),
        ("VIS-DEMO-C", "Mohan Shetty [DEMO]", "9845099003", "Friend", "Voter ID", "DEMO-3303"),
    ]
    visitor_map: Dict[str, Visitor] = {}
    for code, name, phone, rel, id_t, id_n in visitors_spec:
        v = db.query(Visitor).filter(Visitor.visitor_code == code).first()
        if not v:
            v = Visitor(
                visitor_code=code,
                full_name=name,
                phone=phone,
                relationship_type=rel,
                id_proof_type=id_t,
                id_proof_number=id_n,
                is_active=True,
            )
            db.add(v)
            db.flush()
        visitor_map[code] = v

    constable = db.query(Constable).filter(Constable.constable_code == "CON-VH-DEMO").first()
    if not constable:
        con_role = db.query(Role).filter(Role.code == "CONSTABLE").first()
        con_user = db.query(User).filter(User.email == "demo.escort@karnataka.gov.in").first()
        if not con_user and con_role:
            con_user = User(
                email="demo.escort@karnataka.gov.in",
                full_name="Demo Escort Constable [DEMO]",
                badge_number="KPR-DEMO-C1",
                facility=prison.name,
                prison_id=prison.id,
                password_hash=hash_password(secrets.token_urlsafe(18)),
                role_id=con_role.id,
                is_active=True,
            )
            db.add(con_user)
            db.flush()
        constable = Constable(
            constable_code="CON-VH-DEMO",
            user_id=con_user.id,
            full_name="Demo Escort Constable [DEMO]",
            badge_number="KPR-DEMO-C1",
            phone="9845099099",
            is_active=True,
        )
        db.add(constable)
        db.flush()

    room = db.query(Room).filter(Room.room_number == "MR-DEMO-01").first()
    if not room:
        room = Room(room_number="MR-DEMO-01", location="Demo Authorised Booth A", is_active=True)
        db.add(room)
        db.flush()

    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)

    # 5 visits within last 1 year:
    # - Visits 1 & 2 are older than 6 months (305d, 220d ago)
    # - Visits 3, 4, 5 are within last 6 months (125d, 62d, 14d ago)
    # - Last 1 year => 5 visits, 3 unique visitors (A, B, C)
    # - Last 6 months => 3 visits, 2 unique visitors (A, B)
    visits_spec = [
        {
            "assignment_code": "ASN-VH-DEMO-01",
            "idempotency_key": "vh-demo-visit-01",
            "visitor_code": "VIS-DEMO-A",
            "days_ago": 305,
            "rec_code": "REC-VH-DEMO-01",
            "rec_title": "[DEMO] Visit Call — Raghavendra K (Health Check-In)",
            "duration": 18.0,
            "langs": ["en", "kn"],
            "segments": [
                (0.0, 6.0, "Speaker 1 (Visitor)", "en", "English", "Brother, how is your health in Block D this month?", False),
                (6.0, 13.0, "Speaker 2 (Prisoner)", "kn", "Kannada", "ಅಣ್ಣ ನಾನು ಚೆನ್ನಾಗಿದ್ದೇನೆ, ಮನೆಯವರೆಲ್ಲಾ ಹೇಗಿದ್ದಾರೆ?", False),
                (13.0, 18.0, "Speaker 1 (Visitor)", "en", "English", "Everyone at home is fine, we sent warm clothes.", False),
            ],
            "flag": None,
        },
        {
            "assignment_code": "ASN-VH-DEMO-02",
            "idempotency_key": "vh-demo-visit-02",
            "visitor_code": "VIS-DEMO-C",
            "days_ago": 220,
            "rec_code": "REC-VH-DEMO-02",
            "rec_title": "[DEMO] Visit Call — Mohan Shetty (Court Papers)",
            "duration": 18.0,
            "langs": ["en"],
            "segments": [
                (0.0, 7.0, "Speaker 1 (Visitor)", "en", "English", "Hey Karthik, your bail lawyer asked for the court papers.", False),
                (7.0, 13.0, "Speaker 2 (Prisoner)", "en", "English", "Check the property receipt stored in Mysuru.", False),
                (13.0, 18.0, "Speaker 1 (Visitor)", "en", "English", "I will send the copy through the office clerk next week.", False),
            ],
            "flag": None,
        },
        {
            "assignment_code": "ASN-VH-DEMO-03",
            "idempotency_key": "vh-demo-visit-03",
            "visitor_code": "VIS-DEMO-A",
            "days_ago": 125,
            "rec_code": "REC-VH-DEMO-03",
            "rec_title": "[DEMO] Visit Call — Raghavendra K (Store Key Reference)",
            "duration": 20.0,
            "langs": ["kn-en", "en"],
            "segments": [
                (0.0, 7.0, "Speaker 1 (Visitor)", "en", "English", "Did the canteen money reach your account properly?", False),
                (7.0, 14.0, "Speaker 2 (Prisoner)", "kn-en", "Kannada-English", "ಆ store guard ಹತ್ತಿರ night key ಇರುತ್ತೆ, ಬೇಗ ಬಾ", True),
                (14.0, 20.0, "Speaker 1 (Visitor)", "en", "English", "Remember to bring the pass slip next Tuesday.", False),
            ],
            "flag": {
                "seg_idx": 1,
                "category_code": "COORDINATED",
                "category_name": "Coordinated / Guard Key Mention",
                "priority": "HIGH",
                "context": "DIRECT_INDICATOR",
                "confidence": 0.78,
                "explanation": "[DEMO] Mentions guard night key transfer; flagged for human verification.",
                "det_review": "CONFIRMED",
                "alert_code": "ALT-VH-DEMO-03",
                "alert_status": "RESOLVED",
                "remarks": "[DEMO] Reviewed with duty supervisor; verified routine canteen locker audit.",
            },
        },
        {
            "assignment_code": "ASN-VH-DEMO-04",
            "idempotency_key": "vh-demo-visit-04",
            "visitor_code": "VIS-DEMO-B",
            "days_ago": 62,
            "rec_code": "REC-VH-DEMO-04",
            "rec_title": "[DEMO] Visit Call — Suma Devi (Witness Caution)",
            "duration": 20.0,
            "langs": ["kn", "en"],
            "segments": [
                (0.0, 6.0, "Speaker 2 (Prisoner)", "kn", "Kannada", "ಅಮ್ಮಾ ಆರೋಗ್ಯ ನೋಡಿಕೋ, ನಾನು ಮುಂದಿನ ತಿಂಗಳು ಬರುತ್ತೇನೆ", False),
                (6.0, 13.0, "Speaker 2 (Prisoner)", "en", "English", "Tell the witness near the market to stay silent before Friday hearing.", True),
                (13.0, 20.0, "Speaker 1 (Visitor)", "en", "English", "Do not call anyone from the old phone number again.", False),
            ],
            "flag": {
                "seg_idx": 1,
                "category_code": "INTIMIDATION",
                "category_name": "Intimidation / Witness Pressure",
                "priority": "HIGH",
                "context": "DIRECT_INDICATOR",
                "confidence": 0.84,
                "explanation": "[DEMO] Direct instruction to silence a witness before court hearing.",
                "det_review": "PENDING_REVIEW",
                "alert_code": "ALT-VH-DEMO-04",
                "alert_status": "UNDER_REVIEW",
                "remarks": "[DEMO] Assigned to Case Officer for corroboration.",
            },
        },
        {
            "assignment_code": "ASN-VH-DEMO-05",
            "idempotency_key": "vh-demo-visit-05",
            "visitor_code": "VIS-DEMO-B",
            "days_ago": 14,
            "rec_code": "REC-VH-DEMO-05",
            "rec_title": "[DEMO] Visit Call — Suma Devi (West Gate Parcel)",
            "duration": 20.0,
            "langs": ["en", "kn-en"],
            "segments": [
                (0.0, 8.0, "Speaker 2 (Prisoner)", "en", "English", "Mother, did anyone deliver the parcel outside the west gate?", False),
                (8.0, 15.0, "Speaker 2 (Prisoner)", "kn-en", "Kannada-English", "ರಾತ್ರಿ ಗೋಡೆ ಹತ್ತಿರ ಪ್ಯಾಕೆಟ್ ಎಸೆಯಲು ಹೇಳು, ಯಾರಿಗೂ ಗೊತ್ತಾಗಬಾರದು", True),
                (15.0, 20.0, "Speaker 1 (Visitor)", "en", "English", "Keep your voice low until the bell rings.", False),
            ],
            "flag": {
                "seg_idx": 1,
                "category_code": "CONTRABAND",
                "category_name": "Prohibited Activity / Contraband Drop",
                "priority": "CRITICAL",
                "context": "DIRECT_INDICATOR",
                "confidence": 0.91,
                "explanation": "[DEMO] Mentions throwing a concealed parcel near the perimeter wall at night.",
                "det_review": "PENDING_REVIEW",
                "alert_code": "ALT-VH-DEMO-05",
                "alert_status": "NEW",
                "remarks": "",
            },
        },
    ]

    created_visits = 0
    created_recordings = 0

    for idx, spec in enumerate(visits_spec, start=1):
        start_dt = now - timedelta(days=spec["days_ago"])
        end_dt = start_dt + timedelta(minutes=30)
        visitor = visitor_map[spec["visitor_code"]]

        asn = db.query(Assignment).filter(Assignment.assignment_code == spec["assignment_code"]).first()
        if not asn:
            asn = Assignment(
                assignment_code=spec["assignment_code"],
                prisoner_id=prisoner.id,
                visitor_id=visitor.id,
                constable_id=constable.id,
                room_id=room.id,
                start_time=start_dt,
                end_time=end_dt,
                status="COMPLETED",
                idempotency_key=spec["idempotency_key"],
                created_by_id=admin.id,
                created_at=start_dt,
                updated_at=end_dt,
            )
            db.add(asn)
            db.flush()
            db.add(
                AssignmentHistory(
                    assignment_id=asn.id,
                    actor_id=admin.id,
                    actor_name=admin.full_name,
                    actor_role="SUPER_ADMIN",
                    action="DEMO_SEEDED",
                    old_value={},
                    new_value={"status": "COMPLETED", "is_demo_data": True},
                    reason="[DEMO] Synthetic historical visit for Visitor & Conversation History",
                    created_at=start_dt,
                )
            )
            created_visits += 1

        rec = db.query(Recording).filter(Recording.reference_code == spec["rec_code"]).first()
        if not rec:
            # Synthesize distinct tone per segment so audio seeking is clearly audible
            freqs = [
                (seg[0], seg[1], 240.0 + (i * 95.0) + (idx * 25.0))
                for i, seg in enumerate(spec["segments"])
            ]
            wav_bytes = _synthesize_wav_bytes(spec["duration"], freqs)
            fname = f"{spec['rec_code'].lower()}.wav"
            storage_key, sha_hex, size_bytes = storage.save_bytes(wav_bytes, fname, prefix="recordings")
            saved_path = storage.get_path(storage_key)
            dur, sr, ch, peaks = inspect_audio_metadata(saved_path)

            rec = Recording(
                reference_code=spec["rec_code"],
                title=spec["rec_title"],
                original_filename=fname,
                storage_key=storage_key,
                content_type="audio/wav",
                file_size_bytes=size_bytes,
                duration_seconds=dur or spec["duration"],
                sample_rate=sr or 16000,
                channels=ch or 1,
                integrity_hash_sha256=sha_hex,
                facility_zone=prisoner.block_ward,
                prison_id=prison.id,
                prisoner_id=prisoner.id,
                visitor_id=visitor.id,
                assignment_id=asn.id,
                participant_label=f"{prisoner.full_name} & {visitor.full_name}",
                consent_status="AUTHORISED_RECORDING",
                processing_status="COMPLETED",
                processing_progress=100,
                processing_stage="COMPLETED",
                processing_note="[DEMO] Authorised synthetic visit recording.",
                asr_engine_used="synthetic-demo-fixture",
                detected_languages=spec["langs"],
                waveform_peaks=peaks,
                is_demo_data=True,
                uploaded_by_id=admin.id,
                recorded_at=start_dt,
                created_at=start_dt,
                analyzed_at=start_dt + timedelta(minutes=2),
            )
            db.add(rec)
            db.flush()
            created_recordings += 1

            seg_objs: List[TranscriptSegment] = []
            for s_idx, (st, en, spk, lcode, llabel, txt, is_flg) in enumerate(spec["segments"]):
                seg = TranscriptSegment(
                    recording_id=rec.id,
                    segment_index=s_idx,
                    start_time_sec=st,
                    end_time_sec=en,
                    speaker_label=spk,
                    speaker_uncertainty=True,
                    language_code=lcode,
                    language_label=llabel,
                    text_mode="ORIGINAL",
                    text=txt,
                    asr_confidence=0.95,
                    is_flagged=is_flg,
                    created_at=start_dt,
                )
                db.add(seg)
                db.flush()
                seg_objs.append(seg)

            flag = spec["flag"]
            if flag:
                target_seg = seg_objs[flag["seg_idx"]]
                det = Detection(
                    recording_id=rec.id,
                    segment_id=target_seg.id,
                    category_code=flag["category_code"],
                    category_name=flag["category_name"],
                    priority=flag["priority"],
                    context_classification=flag["context"],
                    transcript_excerpt=target_seg.text,
                    surrounding_context=" ".join(s.text for s in seg_objs),
                    start_time_sec=target_seg.start_time_sec,
                    end_time_sec=target_seg.end_time_sec,
                    language_code=target_seg.language_code,
                    confidence=flag["confidence"],
                    evidence_strength="SYNTHETIC_DEMO",
                    explanation=flag["explanation"],
                    matched_signals=["[DEMO]"],
                    model_name="synthetic-demo-fixture",
                    review_status=flag["det_review"],
                    is_demo_data=True,
                    created_at=start_dt,
                )
                db.add(det)
                db.flush()

                if not db.query(Alert).filter(Alert.alert_code == flag["alert_code"]).first():
                    db.add(
                        Alert(
                            alert_code=flag["alert_code"],
                            detection_id=det.id,
                            recording_id=rec.id,
                            category_code=flag["category_code"],
                            category_name=flag["category_name"],
                            priority=flag["priority"],
                            status=flag["alert_status"],
                            summary=f"[DEMO] {flag['category_name']} — {visitor.full_name}",
                            excerpt=target_seg.text,
                            timestamp_sec=target_seg.start_time_sec,
                            officer_remarks=flag["remarks"],
                            history=[
                                {
                                    "action": flag["alert_status"],
                                    "actor": admin.email,
                                    "note": flag["remarks"] or "Flagged during demo screening.",
                                    "timestamp": start_dt.isoformat(),
                                }
                            ],
                            is_demo_data=True,
                            created_at=start_dt,
                        )
                    )

    db.commit()
    return {
        "prisoner_id": prisoner.id,
        "prisoner_code": prisoner.prisoner_code,
        "prisoner_name": prisoner.full_name,
        "visitors_count": len(visitor_map),
        "created_visits": created_visits,
        "created_recordings": created_recordings,
        "message": (
            f"Demo ready for {prisoner.full_name} ({prisoner.prisoner_code}): "
            f"5 visits across 3 unique visitors ({created_visits} newly created, {created_recordings} recordings synthesized)."
        ),
    }


def seed_prisoners_showcase(db: Session, actor: Optional[User] = None) -> Dict[str, Any]:
    """Idempotently push 10 prisoner records ONLY (no static visitors, visits, or recordings)."""
    from app.models.entities import PrisonerHistoryEvent

    seed_database(db)
    admin = actor or _get_or_create_demo_admin(db)

    prison = db.query(Prison).order_by(Prison.created_at.asc()).first()
    if not prison:
        prison = Prison(
            code="KP-BLR-HQ",
            name="Parappana Agrahara Central Prison",
            location="Bengaluru, Karnataka",
            is_active=True,
        )
        db.add(prison)
        db.flush()

    showcase_specs = [
        ("KPR-201", "KPR/BLR/2025/201", "Darshan Hegde", 29, "Male", "Block A", "Cell 02", "2025-03-14", "Under-trial", "Property / Theft", "IPC 379, 411", "STANDARD", "Under-trial — IPC 379, 411 [DEMO]"),
        ("KPR-202", "KPR/BLR/2025/202", "Imran Pasha", 35, "Male", "Block A", "Cell 08", "2025-01-22", "Convicted", "Assault / Hurt", "IPC 324", "MEDIUM", "Convicted — IPC 324 [DEMO]"),
        ("KPR-203", "KPR/SHV/2025/203", "Mahesh Nayak", 41, "Male", "Block B", "Cell 05", "2024-11-08", "Under-trial", "Violent Offense", "IPC 307", "HIGH", "Under-trial — IPC 307 [DEMO]"),
        ("KPR-204", "KPR/MYS/2025/204", "Praveen Gowda", 27, "Male", "Block B", "Cell 14", "2025-06-03", "Remand", "Fraud / Cheating", "IPC 420", "STANDARD", "Remand — IPC 420 [DEMO]"),
        ("KPR-205", "KPR/BLR/2025/205", "Suresh Poojary", 46, "Male", "Block C", "Cell 01", "2024-08-19", "High-Security", "Violent Offense", "IPC 302", "CRITICAL", "High-Security — IPC 302 [DEMO]"),
        ("KPR-206", "KPR/BLR/2025/206", "Aravind Kulkarni", 33, "Male", "Block C", "Cell 10", "2025-04-11", "Under-trial", "Narcotics", "NDPS Act Sec 20(b)", "HIGH", "Under-trial — NDPS Act [DEMO]"),
        ("KPR-207", "KPR/MYS/2025/207", "Vinod Kamble", 38, "Male", "Block D", "Cell 03", "2025-02-27", "Convicted", "Robbery", "IPC 392", "HIGH", "Convicted — IPC 392 [DEMO]"),
        ("KPR-208", "KPR/SHV/2025/208", "Chetan Shetty", 25, "Male", "Block D", "Cell 12", "2025-07-09", "Under-trial", "Grievous Hurt", "IPC 326", "MEDIUM", "Under-trial — IPC 326 [DEMO]"),
        ("KPR-209", "KPR/BLR/2025/209", "Nikhil Reddy", 31, "Male", "Block A", "Cell 19", "2025-05-18", "Remand", "Economic Offense", "IPC 406, 420", "STANDARD", "Remand — IPC 406, 420 [DEMO]"),
        ("KPR-2010", "KPR/BLR/2025/210", "Yogesh Acharya", 44, "Male", "Block B", "Cell 09", "2024-12-01", "Convicted", "Culpable Homicide", "IPC 304", "HIGH", "Convicted — IPC 304 [DEMO]"),
    ]

    created_prisoners = 0
    for p_code, off_ref, p_name, age, gender, block, cell, adm_date, custody, cat, ipc, risk, notes in showcase_specs:
        # Handle KPR-210 compatibility cleanly
        lookup_code = "KPR-210" if p_code == "KPR-2010" else p_code
        prisoner = db.query(Prisoner).filter(Prisoner.prisoner_code == lookup_code).first()
        if not prisoner:
            prisoner = Prisoner(
                prisoner_code=lookup_code,
                official_ref=off_ref,
                full_name=p_name,
                prison_id=prison.id,
                block_ward=block,
                cell_number=cell,
                age=age,
                gender=gender,
                admission_date=adm_date,
                crime_category=cat,
                ipc_sections=ipc,
                case_number=off_ref,
                custody_type=custody,
                risk_level=risk,
                record_status="ACTIVE",
                is_active=True,
                calling_allowed=True,
                admin_notes=notes,
                created_by_id=admin.id,
            )
            db.add(prisoner)
            db.flush()
            db.add(
                PrisonerHistoryEvent(
                    prisoner_id=prisoner.id,
                    actor_id=admin.id,
                    actor_email=admin.email,
                    actor_role="SUPER_ADMIN",
                    event_type="PRISONER_REGISTERED",
                    summary=f"Registered {p_name} ({lookup_code}) — {custody} ({ipc}) in {block} / {cell}.",
                    new_values={"prisoner_code": lookup_code, "block_ward": block, "cell_number": cell, "ipc_sections": ipc},
                )
            )
            created_prisoners += 1
        else:
            if not prisoner.ipc_sections:
                prisoner.crime_category = cat
                prisoner.ipc_sections = ipc
                prisoner.case_number = off_ref
                prisoner.custody_type = custody
                prisoner.risk_level = risk

    db.commit()
    return {
        "created_prisoners": created_prisoners,
        "total_prisoners": db.query(Prisoner).count(),
    }
