"""Real-time OpenCV CCTV frame analyzer for authorised prison facility zones.

Genuine, transparent computer-vision analytics (pure OpenCV 4.11, zero TensorFlow, zero network):
  1. Anonymous face detection (frontal + profile) -> Subject 1..6 (left-to-right).
  2. Lower-face / mouth-region motion estimate per subject (visual estimate only).
  3. Global scene motion % + localized 12x8 motion grid (drives live Heatmap overlay).
  4. Proximity / Close-Huddle / Possible Scuffle pairs (Euclidean gap between face boxes).
  5. Crowd / Gathering detection (>= 3 simultaneous subjects).
  6. Camera Tampering / Occlusion / Low-Light check (brightness + Laplacian sharpness + std dev).
  7. Dwell-time tracker (continuous presence duration in seconds).

Privacy guarantee: anonymous bounding boxes only — NEVER biometric identity recognition.
"""

from __future__ import annotations

import math
import threading
import time
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app.core.security import get_current_user
from app.models.entities import User

vision_router = APIRouter(prefix="/vision", tags=["CCTV Vision"])

_LOCK = threading.Lock()
_FRONTAL: Optional[cv2.CascadeClassifier] = None
_PROFILE: Optional[cv2.CascadeClassifier] = None
_SESSIONS: Dict[str, dict] = {}
_MAX_BYTES = 1_500_000  # 1.5 MB per JPEG frame cap


def _get_cascades() -> Tuple[cv2.CascadeClassifier, cv2.CascadeClassifier]:
    global _FRONTAL, _PROFILE
    if _FRONTAL is None:
        _FRONTAL = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    if _PROFILE is None:
        _PROFILE = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_profileface.xml")
    return _FRONTAL, _PROFILE


def _iou(a: Tuple[int, int, int, int], b: Tuple[int, int, int, int]) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    x1, y1 = max(ax, bx), max(ay, by)
    x2, y2 = min(ax + aw, bx + bw), min(ay + ah, by + bh)
    inter = max(0, x2 - x1) * max(0, y2 - y1)
    if inter == 0:
        return 0.0
    union = aw * ah + bw * bh - inter
    return inter / float(union) if union > 0 else 0.0


def _dedupe_boxes(boxes: List[Tuple[int, int, int, int]], thresh: float = 0.35) -> List[Tuple[int, int, int, int]]:
    kept: List[Tuple[int, int, int, int]] = []
    for b in sorted(boxes, key=lambda r: r[2] * r[3], reverse=True):
        if all(_iou(b, k) < thresh for k in kept):
            kept.append(b)
    return sorted(kept, key=lambda r: r[0])[:6]


def _prune_sessions(now: float) -> None:
    stale = [k for k, v in _SESSIONS.items() if now - v.get("last_ts", 0.0) > 60.0]
    for k in stale:
        _SESSIONS.pop(k, None)


def _quadrant_label(gx: int, gy: int, cols: int, rows: int) -> str:
    horiz = "Left" if gx < cols / 3 else ("Right" if gx >= (cols * 2) / 3 else "Center")
    vert = "Top" if gy < rows / 2 else "Bottom"
    return f"{vert}-{horiz}"


@vision_router.post("/analyze-frame")
async def analyze_cctv_frame(
    file: UploadFile = File(...),
    session_key: str = Form(default="default"),
    _user: User = Depends(get_current_user),
):
    """Analyze a single CCTV webcam frame across 7 real OpenCV security detectors."""
    raw = await file.read()
    if not raw or len(raw) > _MAX_BYTES:
        raise HTTPException(status_code=400, detail="Frame missing or exceeds 1.5 MB limit.")

    arr = np.frombuffer(raw, dtype=np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is None:
        raise HTTPException(status_code=400, detail="Could not decode JPEG/PNG frame.")

    h, w = bgr.shape[:2]
    target_w = 480
    scale = target_w / float(w) if w > target_w else 1.0
    small = cv2.resize(bgr, (int(w * scale), int(h * scale))) if scale < 1.0 else bgr
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    gray_blur = cv2.GaussianBlur(gray, (5, 5), 0)
    sh, sw = gray_blur.shape[:2]

    # 1. Camera Integrity / Tampering / Low-Light Check (real image statistics)
    brightness = round(float(np.mean(gray)), 1)
    contrast_std = round(float(np.std(gray)), 1)
    sharpness = round(float(cv2.Laplacian(gray, cv2.CV_64F).var()), 1)

    camera_status = "NORMAL"
    tamper_reason = None
    if brightness < 20.0 or (contrast_std < 9.5 and brightness < 45.0):
        camera_status = "OBSTRUCTED"
        tamper_reason = "Lens covered, blocked, or extreme darkness detected."
    elif contrast_std < 11.0 and brightness > 215.0:
        camera_status = "BLINDED"
        tamper_reason = "Severe glare or bright light obstruction detected."
    elif brightness < 42.0:
        camera_status = "LOW_LIGHT"
        tamper_reason = "Low ambient lighting — visual accuracy reduced."

    # 2. Multi-Angle Anonymous Face Detection (frontal + profile fallback)
    frontal, profile = _get_cascades()
    raw_boxes: List[Tuple[int, int, int, int]] = []
    if camera_status not in ("OBSTRUCTED", "BLINDED"):
        f_hits = frontal.detectMultiScale(gray, scaleFactor=1.14, minNeighbors=4, minSize=(34, 34))
        raw_boxes.extend((int(x), int(y), int(bw), int(bh)) for (x, y, bw, bh) in f_hits)
        if len(raw_boxes) < 4:
            p_hits = profile.detectMultiScale(gray, scaleFactor=1.15, minNeighbors=4, minSize=(34, 34))
            raw_boxes.extend((int(x), int(y), int(bw), int(bh)) for (x, y, bw, bh) in p_hits)
    boxes = _dedupe_boxes(raw_boxes)

    # 3. Temporal Motion, Heatmap Grid (12x8), and Dwell Tracking
    grid_cols, grid_rows = 12, 8
    now = time.monotonic()
    with _LOCK:
        _prune_sessions(now)
        sess = _SESSIONS.get(session_key) or {
            "prev_gray": None,
            "last_ts": now,
            "dwell_start": None,
            "motion_smooth": 0.0,
        }
        prev_gray = sess["prev_gray"] if sess["prev_gray"] is not None and sess["prev_gray"].shape == gray_blur.shape else None
        sess["prev_gray"] = gray_blur
        sess["last_ts"] = now
        if len(boxes) > 0:
            if sess["dwell_start"] is None:
                sess["dwell_start"] = now
            dwell_seconds = int(now - sess["dwell_start"])
        else:
            sess["dwell_start"] = None
            dwell_seconds = 0
        _SESSIONS[session_key] = sess

    global_motion_pct = 0.0
    diff_gray = None
    heatmap_cells: List[List[float]] = []
    peak_zone = None
    peak_val = 0.0

    if prev_gray is not None:
        diff_gray = cv2.absdiff(gray_blur, prev_gray)
        _, thresh = cv2.threshold(diff_gray, 18, 255, cv2.THRESH_BINARY)
        changed = int(np.count_nonzero(thresh))
        global_motion_pct = round(min(100.0, (changed / float(sh * sw)) * 100.0 * 2.2), 1)

        # Build compact 12x8 normalized motion heatmap grid
        heat_small = cv2.resize(thresh.astype(np.float32) / 255.0, (grid_cols, grid_rows), interpolation=cv2.INTER_AREA)
        heatmap_cells = [[round(float(v), 2) for v in row] for row in heat_small]
        py, px = np.unravel_index(int(np.argmax(heat_small)), heat_small.shape)
        peak_val = float(heat_small[py, px])
        if peak_val >= 0.25:
            peak_zone = _quadrant_label(int(px), int(py), grid_cols, grid_rows)

    if global_motion_pct >= 42.0:
        motion_level = "HIGH_MOTION"
    elif global_motion_pct >= 15.0:
        motion_level = "ACTIVE"
    else:
        motion_level = "CALM"

    # 4. Per-Subject Metadata + Mouth-Region Activity Estimate
    subjects = []
    max_mouth_score = 0.0
    active_idx = -1
    for idx, (x, y, bw, bh) in enumerate(boxes):
        mouth_motion = 0.0
        if diff_gray is not None:
            my1 = max(0, y + int(bh * 0.62))
            my2 = min(sh, y + bh)
            mx1 = max(0, x + int(bw * 0.2))
            mx2 = min(sw, x + int(bw * 0.8))
            if my2 > my1 and mx2 > mx1:
                mouth_motion = round(float(np.mean(diff_gray[my1:my2, mx1:mx2])), 1)
                if mouth_motion > max_mouth_score:
                    max_mouth_score = mouth_motion
                    active_idx = idx

        subjects.append(
            {
                "label": f"Subject {idx + 1}",
                "x": round(x / float(sw), 4),
                "y": round(y / float(sh), 4),
                "w": round(bw / float(sw), 4),
                "h": round(bh / float(sh), 4),
                "cx": round((x + bw / 2.0) / float(sw), 4),
                "cy": round((y + bh / 2.0) / float(sh), 4),
                "mouth_motion": mouth_motion,
                "mouth_active_est": False,
            }
        )
    if active_idx >= 0 and max_mouth_score >= 7.5:
        subjects[active_idx]["mouth_active_est"] = True

    # 5. Proximity / Close-Huddle / Possible Altercation Pairs (real Euclidean gap)
    proximity_pairs = []
    for i in range(len(subjects)):
        for j in range(i + 1, len(subjects)):
            a = subjects[i]
            b = subjects[j]
            dist = math.hypot(a["cx"] - b["cx"], a["cy"] - b["cy"])
            avg_size = max(0.08, (a["w"] + b["w"]) / 2.0)
            if dist < avg_size * 1.95:
                proximity_pairs.append(
                    {
                        "a_label": a["label"],
                        "b_label": b["label"],
                        "x1": a["cx"],
                        "y1": a["cy"],
                        "x2": b["cx"],
                        "y2": b["cy"],
                        "severity": "HIGH" if motion_level in ("HIGH_MOTION", "ACTIVE") else "MEDIUM",
                    }
                )

    # 6. Structured Visual Anomaly Flags
    anomalies = []
    if camera_status in ("OBSTRUCTED", "BLINDED"):
        anomalies.append({
            "code": "CAMERA_TAMPER",
            "level": "HIGH",
            "title": f"Camera {camera_status.title()}",
            "detail": tamper_reason,
        })
    elif camera_status == "LOW_LIGHT":
        anomalies.append({
            "code": "LOW_LIGHT",
            "level": "WARNING",
            "title": "Low Lighting Condition",
            "detail": tamper_reason,
        })

    if motion_level == "HIGH_MOTION":
        anomalies.append({
            "code": "HIGH_MOTION",
            "level": "HIGH",
            "title": f"High Motion Spike ({round(global_motion_pct)}%)",
            "detail": f"Rapid movement / possible scuffle{f' in {peak_zone}' if peak_zone else ''}.",
        })

    if proximity_pairs:
        has_active = any(p["severity"] == "HIGH" for p in proximity_pairs)
        pair_txt = ", ".join(f"{p['a_label']} ↔ {p['b_label']}" for p in proximity_pairs[:2])
        anomalies.append({
            "code": "CLOSE_HUDDLE",
            "level": "HIGH" if has_active else "WARNING",
            "title": "Possible Scuffle / Close Contact" if has_active else "Close Proximity / Huddle",
            "detail": f"Unusually close grouping: {pair_txt}.",
        })

    if len(subjects) >= 3:
        anomalies.append({
            "code": "GATHERING",
            "level": "WARNING",
            "title": f"Group Gathering ({len(subjects)} Subjects)",
            "detail": f"{len(subjects)} individuals detected simultaneously in frame.",
        })

    if dwell_seconds >= 45:
        anomalies.append({
            "code": "LOITERING",
            "level": "WARNING",
            "title": f"Extended Presence ({dwell_seconds}s)",
            "detail": "Subjects continuously present inside monitored zone.",
        })

    return {
        "engine": "opencv-suite-v2",
        "subject_count": len(subjects),
        "subjects": subjects,
        "motion_pct": global_motion_pct,
        "motion_level": motion_level,
        "peak_zone": peak_zone,
        "heatmap": heatmap_cells,
        "proximity_pairs": proximity_pairs,
        "dwell_seconds": dwell_seconds,
        "camera_status": camera_status,
        "brightness": brightness,
        "sharpness": sharpness,
        "anomalies": anomalies,
        "notice": (
            "Anonymous OpenCV visual analytics only (faces, motion heatmap, proximity, tampering, dwell) — "
            "NOT facial recognition or verified identity."
        ),
    }
