"""Sarvam AI Speech-to-Text REST adapter (native Indian-language script, zero translation).

Sends audio to Sarvam AI's REST endpoint (`POST /speech-to-text`, model `saaras:v4`).
IMPORTANT GOVERNANCE NOTE: Cloud STT transmits audio outside the facility. Only enable
with consented hackathon demo audio or legally approved institutional deployments.
Never hardcode API keys — supply `SARVAM_API_KEY` via environment / `.env`.
"""

from __future__ import annotations

import tempfile
import wave
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import httpx

from app.core.logging import get_logger
from app.services.asr_adapter import ASRResult, ASRSegment, BaseASRAdapter, decode_to_16k_mono_wav

logger = get_logger("prison360.asr.sarvam")

_ALLOWED_NATIVE_MODES = {"transcribe", "codemix", "verbatim"}

# Short ISO code -> Sarvam BCP-47 language_code
_TO_SARVAM_BCP47: Dict[str, str] = {
    "kn": "kn-IN",
    "hi": "hi-IN",
    "en": "en-IN",
    "ta": "ta-IN",
    "te": "te-IN",
    "ml": "ml-IN",
    "mr": "mr-IN",
    "bn": "bn-IN",
    "gu": "gu-IN",
    "pa": "pa-IN",
    "od": "od-IN",
    "or": "od-IN",
}


def _map_language_hint(language: Optional[str]) -> str:
    if not language or language.lower() in ("auto", "und", "unknown"):
        return "unknown"
    short = language.lower().split("-")[0]
    return _TO_SARVAM_BCP47.get(short, "unknown")


def _bcp47_to_short(bcp47: Optional[str]) -> str:
    if not bcp47 or bcp47.lower() == "unknown":
        return "und"
    return bcp47.lower().split("-")[0]


def _split_wav_chunks(wav_path: Path, max_chunk_sec: float = 28.0) -> Tuple[List[Tuple[Path, float, float]], float]:
    """Split a 16kHz mono PCM16 WAV into <= max_chunk_sec temp WAV files.

    Returns ([(chunk_path, start_offset_sec, end_offset_sec), ...], total_duration_sec).
    Caller is responsible for deleting any created chunk temp files (except wav_path itself).
    """
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate() or 16000
        ch = wf.getnchannels() or 1
        sw = wf.getsampwidth() or 2
        total_frames = wf.getnframes()
        total_dur = total_frames / float(sr)

        if total_dur <= max_chunk_sec:
            return [(wav_path, 0.0, total_dur)], total_dur

        chunk_frames = max(int(max_chunk_sec * sr), sr)
        chunks: List[Tuple[Path, float, float]] = []
        offset_frames = 0
        while offset_frames < total_frames:
            frames_to_read = min(chunk_frames, total_frames - offset_frames)
            raw = wf.readframes(frames_to_read)
            if not raw:
                break
            tmp = tempfile.NamedTemporaryFile(delete=False, suffix=".wav")
            cpath = Path(tmp.name)
            tmp.close()
            with wave.open(str(cpath), "wb") as cwf:
                cwf.setnchannels(ch)
                cwf.setsampwidth(sw)
                cwf.setframerate(sr)
                cwf.writeframes(raw)
            start_sec = offset_frames / float(sr)
            end_sec = (offset_frames + frames_to_read) / float(sr)
            chunks.append((cpath, start_sec, end_sec))
            offset_frames += frames_to_read
        return chunks, total_dur


def _group_words_into_segments(
    words: list,
    transcript_fallback: str,
    offset_sec: float,
    chunk_dur: float,
    src_lang: str,
    lang_prob: Optional[float],
    max_words_per_seg: int = 24,
    pause_break_sec: float = 1.1,
) -> List[ASRSegment]:
    """Group Sarvam word-level timestamps into readable phrase segments preserving exact offsets."""
    parsed = []
    for w in words or []:
        if not isinstance(w, dict):
            continue
        w_text = str(w.get("text") or w.get("word") or "").strip()
        if not w_text:
            continue
        try:
            w_start = float(w.get("start", 0.0))
            w_end = float(w.get("end", w_start))
        except (TypeError, ValueError):
            continue
        parsed.append((w_text, w_start, max(w_start, w_end)))

    conf = round(max(0.05, min(0.99, float(lang_prob))), 2) if isinstance(lang_prob, (int, float)) else None

    if not parsed:
        clean = (transcript_fallback or "").strip()
        if not clean:
            return []
        return [
            ASRSegment(
                start_time_sec=round(offset_sec, 2),
                end_time_sec=round(offset_sec + max(0.2, chunk_dur), 2),
                text=clean,
                confidence=conf,
                detected_language=src_lang,
                speaker_label="Speaker 1",
                speaker_uncertainty=True,
                text_mode="ORIGINAL",
                translated_text=None,
            )
        ]

    groups: List[list] = []
    cur: list = []
    for item in parsed:
        w_text, w_start, w_end = item
        if cur:
            prev_text, _, prev_end = cur[-1]
            ends_sentence = prev_text.endswith((".", "?", "!", "।"))
            long_pause = (w_start - prev_end) >= pause_break_sec
            if ends_sentence or long_pause or len(cur) >= max_words_per_seg:
                groups.append(cur)
                cur = []
        cur.append(item)
    if cur:
        groups.append(cur)

    segments: List[ASRSegment] = []
    for grp in groups:
        text = " ".join(x[0] for x in grp).strip()
        if not text:
            continue
        segments.append(
            ASRSegment(
                start_time_sec=round(offset_sec + grp[0][1], 2),
                end_time_sec=round(offset_sec + grp[-1][2], 2),
                text=text,
                confidence=conf,
                detected_language=src_lang,
                speaker_label="Speaker 1",
                speaker_uncertainty=True,
                text_mode="ORIGINAL",
                translated_text=None,
            )
        )
    return segments


class SarvamASRAdapter(BaseASRAdapter):
    """Sarvam AI REST Speech-to-Text adapter (`saaras:v4`)."""

    def __init__(
        self,
        api_key: Optional[str],
        api_url: str = "https://api.sarvam.ai/speech-to-text",
        model: str = "saaras:v4",
        mode: str = "transcribe",
        timeout_seconds: float = 45.0,
        max_chunk_seconds: float = 28.0,
    ):
        self.api_key = (api_key or "").strip()
        self.api_url = api_url.strip()
        self.model = (model or "saaras:v4").strip()
        # Hard guard: never allow automatic English translation unless explicitly changed in code
        norm_mode = (mode or "transcribe").strip().lower()
        self.mode = norm_mode if norm_mode in _ALLOWED_NATIVE_MODES else "transcribe"
        self.timeout_seconds = max(5.0, float(timeout_seconds))
        self.max_chunk_seconds = max(5.0, min(29.0, float(max_chunk_seconds)))

    @property
    def is_configured(self) -> bool:
        return bool(self.api_key)

    def status_info(self) -> dict:
        configured = self.is_configured
        return {
            "provider": "sarvam",
            "package_installed": True,
            "api_key_configured": configured,
            "model_loaded": configured,
            "model_size": self.model,
            "mode": self.mode,
            "is_cloud_api": True,
            "privacy_notice": (
                "Audio is transmitted to Sarvam AI cloud API (https://api.sarvam.ai) for transcription. "
                "Use ONLY for consented hackathon demo audio or legally approved deployments."
            ),
            "note": (
                f"Sarvam AI ({self.model}, mode={self.mode}) configured for native-script Indian-language "
                "transcription (Kannada, Hindi, English, code-mixed). No English translation."
                if configured
                else "SARVAM_API_KEY is not set in backend/.env. Add your key to enable Sarvam AI Speech-to-Text."
            ),
        }

    def _post_chunk(self, chunk_path: Path, language_hint: str, max_retries: int = 2) -> dict:
        import time

        headers = {"api-subscription-key": self.api_key}
        data = {
            "model": self.model,
            "mode": self.mode,
            "language_code": language_hint,
            "timestamp_granularity": "word",
        }
        last_err: Optional[Exception] = None
        for attempt in range(max_retries + 1):
            try:
                with chunk_path.open("rb") as fh:
                    files = {"file": (chunk_path.name, fh, "audio/wav")}
                    with httpx.Client(timeout=self.timeout_seconds) as client:
                        resp = client.post(self.api_url, headers=headers, files=files, data=data)
            except (httpx.TimeoutException, httpx.ConnectError, httpx.ReadError) as exc:
                last_err = exc
                if attempt < max_retries:
                    time.sleep(min(2.0 ** attempt, 4.0))
                    continue
                raise RuntimeError(f"Sarvam AI network/timeout error after {attempt + 1} attempt(s): {type(exc).__name__}") from exc

            if resp.status_code == 200:
                try:
                    parsed = resp.json()
                except Exception as exc:
                    raise RuntimeError(f"Sarvam AI returned malformed JSON: {exc}") from exc
                if not isinstance(parsed, dict):
                    raise RuntimeError("Sarvam AI returned unexpected non-object JSON response.")
                return parsed
            if resp.status_code in (401, 403):
                # Never retry authentication errors
                raise PermissionError(f"Sarvam AI rejected API key (HTTP {resp.status_code}). Check SARVAM_API_KEY.")
            if resp.status_code == 429 or resp.status_code >= 500:
                retry_after_raw = resp.headers.get("Retry-After")
                try:
                    wait_s = min(float(retry_after_raw), 5.0) if retry_after_raw else min(2.0 ** attempt, 4.0)
                except ValueError:
                    wait_s = min(2.0 ** attempt, 4.0)
                if attempt < max_retries:
                    time.sleep(wait_s)
                    continue
                if resp.status_code == 429:
                    raise RuntimeError("Sarvam AI rate limit exceeded (HTTP 429).")
                raise RuntimeError(f"Sarvam AI server error (HTTP {resp.status_code}).")
            if resp.status_code == 402:
                raise RuntimeError("Sarvam AI credit quota exceeded (HTTP 402).")
            detail = resp.text[:220].replace(self.api_key, "[REDACTED]") if self.api_key else resp.text[:220]
            raise RuntimeError(f"Sarvam AI API error (HTTP {resp.status_code}): {detail}")
        raise RuntimeError(f"Sarvam AI request failed: {last_err}")

    def transcribe_file(self, audio_path: Path, language: Optional[str] = None) -> ASRResult:
        engine_label = f"sarvam ({self.model})"
        if not self.is_configured:
            return ASRResult(
                status="TRANSCRIPTION_PENDING",
                engine=f"{engine_label} [no key]",
                note="SARVAM_API_KEY is missing. Set it in .env to enable Sarvam AI transcription.",
            )
        if not audio_path.exists():
            return ASRResult(status="FAILED", engine=engine_label, note="Audio file does not exist on disk.")
        if audio_path.stat().st_size < 100:
            return ASRResult(
                status="FAILED",
                engine=engine_label,
                note="Audio file is empty or too small to contain speech.",
            )

        wav_path: Optional[Path] = None
        chunk_paths: List[Path] = []
        try:
            try:
                wav_path = decode_to_16k_mono_wav(audio_path)
            except Exception as exc:
                return ASRResult(
                    status="FAILED",
                    engine=engine_label,
                    note=f"Audio decoding failed (corrupted or unsupported format): {str(exc)[:180]}",
                )
            if wav_path is None:
                return ASRResult(
                    status="FAILED",
                    engine=engine_label,
                    note="No decodable audio stream found in file (empty or unsupported container).",
                )

            chunks, total_dur = _split_wav_chunks(wav_path, max_chunk_sec=self.max_chunk_seconds)
            chunk_paths = [p for (p, _, _) in chunks if p != wav_path]

            if total_dur < 0.2:
                return ASRResult(
                    status="COMPLETED",
                    engine=engine_label,
                    note=f"Audio duration ({total_dur:.2f}s) is too short to transcribe speech.",
                    segments=[],
                )

            lang_hint = _map_language_hint(language)
            all_segments: List[ASRSegment] = []
            detected_langs: List[str] = []

            for cpath, start_off, end_off in chunks:
                payload = self._post_chunk(cpath, language_hint=lang_hint)
                raw_lang = payload.get("language_code") or (lang_hint if lang_hint != "unknown" else "und")
                short_lang = _bcp47_to_short(raw_lang)
                if short_lang != "und" and short_lang not in detected_langs:
                    detected_langs.append(short_lang)
                lang_prob = payload.get("language_probability")
                words = payload.get("words") or []
                transcript_text = payload.get("transcript") or ""
                segs = _group_words_into_segments(
                    words=words,
                    transcript_fallback=transcript_text,
                    offset_sec=start_off,
                    chunk_dur=(end_off - start_off),
                    src_lang=short_lang,
                    lang_prob=lang_prob,
                )
                all_segments.extend(segs)

            if all_segments and wav_path is not None:
                from app.services.diarization_adapter import get_diarization_adapter
                get_diarization_adapter().assign_turns(wav_path, all_segments)

            lang_summary = ", ".join(detected_langs) if detected_langs else (language or "auto")
            chunk_note = f" across {len(chunks)} chunk(s)" if len(chunks) > 1 else ""
            return ASRResult(
                status="COMPLETED",
                engine=engine_label,
                note=(
                    f"Transcribed {len(all_segments)} segment(s){chunk_note} via Sarvam AI "
                    f"({self.model}, mode={self.mode}, native script only, no translation). "
                    f"Detected language: {lang_summary}."
                ),
                segments=all_segments,
            )
        except Exception as exc:
            err_msg = str(exc)
            if self.api_key:
                err_msg = err_msg.replace(self.api_key, "[REDACTED]")
            logger.warning("sarvam_asr_failed", error=err_msg, audio_path=str(audio_path))
            return ASRResult(
                status="FAILED",
                engine=engine_label,
                note=f"Sarvam AI transcription failed: {err_msg[:260]}",
            )
        finally:
            for cp in chunk_paths:
                try:
                    if cp.exists():
                        cp.unlink()
                except Exception:
                    pass
            if wav_path and wav_path.exists():
                try:
                    wav_path.unlink()
                except Exception:
                    pass


class HybridASRAdapter(BaseASRAdapter):
    """Primary Sarvam AI cloud adapter with explicit fallback to local Faster-Whisper."""

    def __init__(self, primary: SarvamASRAdapter, fallback: BaseASRAdapter):
        self.primary = primary
        self.fallback = fallback

    def status_info(self) -> dict:
        info = self.primary.status_info()
        fb_info = self.fallback.status_info()
        info["fallback_provider"] = fb_info.get("provider")
        info["fallback_ready"] = bool(fb_info.get("weights_cached") or fb_info.get("model_loaded"))
        info["note"] = (
            f"{info['note']} Automatic fallback to local {fb_info.get('provider')} "
            f"({fb_info.get('model_size', 'local')}) if API is unreachable."
        )
        return info

    def transcribe_file(self, audio_path: Path, language: Optional[str] = None) -> ASRResult:
        res = self.primary.transcribe_file(audio_path, language=language)
        if res.status == "COMPLETED":
            return res
        # Do not silently mask invalid local audio files as fallback failures
        if "Audio decoding failed" in res.note or "No decodable audio stream" in res.note or "does not exist" in res.note:
            return res
        fb_res = self.fallback.transcribe_file(audio_path, language=language)
        return ASRResult(
            status=fb_res.status,
            engine=f"{fb_res.engine} [fallback]",
            note=f"Sarvam unavailable ({res.note[:140]}). Used local fallback — {fb_res.note}",
            segments=fb_res.segments,
        )

