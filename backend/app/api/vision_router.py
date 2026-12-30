"""Lightweight real-time OpenCV CCTV frame analyzer for live facility monitoring.

Computes genuine, transparent computer-vision signals (zero TensorFlow, zero network):
  - Anonymous frontal face bounding boxes (Subject 1..N, ordered left-to-right).
  - Lower-face / mouth-region temporal motion estimate per visible subject (visual movement
    indicator ONLY — NEVER biometric identity recognition or legal proof of who spoke).
  - Global scene motion / agitation level (0-100%) to flag sudden scuffles or running.
"""

from __future__ import annotations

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
_FACE_CASCADE: Optional[cv2.CascadeClassifier] = None
_PREV_FRAMES: Dict[str, Tuple[np.ndarray, float]] = {}
_MAX_BYTES = 1_500_000  # 1.5 MB per JPEG frame cap


def _get_face_cascade() -> cv2.CascadeClassifier:
    global _FACE_CASCADE
    if _FACE_CASCADE is None:
        _FACE_CASCADE = cv2.CascadeClassifier(
            cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
        )
    return _FACE_CASCADE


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
    # Order left-to-right for stable anonymous labels
    return sorted(kept, key=lambda r: r[0])[:6]


def _prune_old_sessions(now: float) -> None:
    stale = [k for k, (_, ts) in _PREV_FRAMES.items() if now - ts > 60.0]
    for k in stale:
        _PREV_FRAMES.pop(k, None)


@vision_router.post("/analyze-frame")
async def analyze_cctv_frame(
    file: UploadFile = File(...),
    session_key: str = Form(default="default"),
    _user: User = Depends(get_current_user),
):
    """Analyze a single webcam JPEG frame for anonymous subjects & motion activity."""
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

    cascade = _get_face_cascade()
    raw_faces = cascade.detectMultiScale(
        gray,
        scaleFactor=1.15,
        minNeighbors=4,
        minSize=(36, 36),
    )
    boxes = _dedupe_boxes([(int(x), int(y), int(bw), int(bh)) for (x, y, bw, bh) in raw_faces])

    now = time.monotonic()
    with _LOCK:
        _prune_old_sessions(now)
        prev_entry = _PREV_FRAMES.get(session_key)
        prev_gray = prev_entry[0] if prev_entry and prev_entry[0].shape == gray_blur.shape else None
        _PREV_FRAMES[session_key] = (gray_blur, now)

    global_motion_pct = 0.0
    diff_gray = None
    if prev_gray is not None:
        diff_gray = cv2.absdiff(gray_blur, prev_gray)
        _, thresh = cv2.threshold(diff_gray, 18, 255, cv2.THRESH_BINARY)
        changed = int(np.count_nonzero(thresh))
        global_motion_pct = round(min(100.0, (changed / float(sh * sw)) * 100.0 * 2.2), 1)

    if global_motion_pct >= 42.0:
        motion_level = "HIGH_MOTION"
    elif global_motion_pct >= 16.0:
        motion_level = "ACTIVE"
    else:
        motion_level = "CALM"

    subjects = []
    max_mouth_score = 0.0
    active_idx = -1

    for idx, (x, y, bw, bh) in enumerate(boxes):
        mouth_motion = 0.0
        if diff_gray is not None:
            # Lower 38% of detected face box approximates mouth/jaw movement ROI
            my1 = max(0, y + int(bh * 0.62))
            my2 = min(sh, y + bh)
            mx1 = max(0, x + int(bw * 0.2))
            mx2 = min(sw, x + int(bw * 0.8))
            if my2 > my1 and mx2 > mx1:
                roi = diff_gray[my1:my2, mx1:mx2]
                mouth_motion = round(float(np.mean(roi)), 1)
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
                "mouth_motion": mouth_motion,
                "mouth_active_est": False,
            }
        )

    # Mark one visible face as having notable mouth-region movement (clear estimate only)
    if active_idx >= 0 and max_mouth_score >= 7.5:
        subjects[active_idx]["mouth_active_est"] = True

    return {
        "engine": "opencv-haar-motion-v1",
        "subject_count": len(subjects),
        "subjects": subjects,
        "motion_pct": global_motion_pct,
        "motion_level": motion_level,
        "notice": (
            "Anonymous visual detections and lower-face motion estimates only — "
            "NOT facial recognition or verified speaker identity."
        ),
    }
