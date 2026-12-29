"""Audio metadata inspection and waveform peak extraction without requiring external ffmpeg."""

from __future__ import annotations

import struct
import wave
from pathlib import Path
from typing import List, Optional, Tuple


def validate_audio_bytes(data: bytes, filename: str) -> Tuple[bool, str, float, Optional[int], Optional[int], List[float]]:
    """Validate actual container & decodable audio stream via stdlib wave / PyAV.

    Rejects fake extensions, empty payloads, truncated/corrupt headers, and files without an audio stream.
    Returns (is_valid, error_message, duration_sec, sample_rate, channels, peaks).
    """
    import tempfile

    if not data or len(data) < 32:
        return False, "Uploaded file is empty or too small to be a valid audio recording.", 0.0, None, None, []

    ext = Path(filename or "audio.wav").suffix.lower() or ".wav"
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=ext) as tmp:
            tmp.write(data)
            tmp_path = Path(tmp.name)

        # Quick check for uncompressed WAV header + non-truncated data
        if ext == ".wav":
            if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
                return False, "Invalid WAV container header (expected RIFF/WAVE).", 0.0, None, None, []
            try:
                with wave.open(str(tmp_path), "rb") as wf:
                    sr = wf.getframerate()
                    ch = wf.getnchannels()
                    n_frames = wf.getnframes()
                    if sr <= 0 or ch <= 0 or n_frames <= 0:
                        return False, "WAV file contains no decodable audio frames.", 0.0, None, None, []
                    duration = round(n_frames / float(sr), 2)
                    peaks = _extract_wav_peaks(wf, n_frames, ch, wf.getsampwidth(), bars=72)
                    return True, "", duration, sr, ch, peaks
            except Exception as exc:
                return False, f"Corrupt or truncated WAV file: {str(exc)[:140]}", 0.0, None, None, []

        # General container & codec probe via PyAV (MP3, M4A, OGG, WebM, FLAC)
        try:
            import av

            with av.open(str(tmp_path)) as container:
                audio_stream = next((s for s in container.streams if s.type == "audio"), None)
                if audio_stream is None:
                    return False, "No audio stream found inside uploaded container.", 0.0, None, None, []
                sr = audio_stream.rate
                ch = audio_stream.channels
                duration = 0.0
                if container.duration:
                    duration = round(float(container.duration) / av.time_base, 2)
                elif audio_stream.duration and audio_stream.time_base:
                    duration = round(float(audio_stream.duration * audio_stream.time_base), 2)
                peaks, decoded_dur = _extract_av_peaks(container, audio_stream, bars=72)
                if decoded_dur <= 0.0 and not peaks:
                    return False, "Audio stream could not be decoded (corrupt or unsupported codec).", 0.0, None, None, []
                if duration <= 0.0:
                    duration = decoded_dur
                return True, "", duration, sr, ch, peaks
        except Exception as exc:
            return False, f"Corrupt or unsupported audio file: {str(exc)[:140]}", 0.0, None, None, []
    finally:
        if tmp_path and tmp_path.exists():
            try:
                tmp_path.unlink()
            except Exception:
                pass


def inspect_audio_metadata(audio_path: Path) -> Tuple[float, Optional[int], Optional[int], List[float]]:
    """Return (duration_sec, sample_rate, channels, waveform_peaks[<=80])."""
    ext = audio_path.suffix.lower()

    # 1. Fast path for uncompressed WAV via stdlib
    if ext == ".wav":
        try:
            with wave.open(str(audio_path), "rb") as wf:
                channels = wf.getnchannels()
                sample_rate = wf.getframerate()
                n_frames = wf.getnframes()
                sampwidth = wf.getsampwidth()
                duration = round(n_frames / float(sample_rate), 2) if sample_rate > 0 else 0.0
                peaks = _extract_wav_peaks(wf, n_frames, channels, sampwidth, bars=72)
                return duration, sample_rate, channels, peaks
        except Exception:
            pass

    # 2. General path via PyAV (ships with faster-whisper)
    try:
        import av

        with av.open(str(audio_path)) as container:
            audio_stream = next((s for s in container.streams if s.type == "audio"), None)
            if audio_stream is None:
                return 0.0, None, None, []
            sample_rate = audio_stream.rate
            channels = audio_stream.channels
            duration = 0.0
            if container.duration:
                duration = round(float(container.duration) / av.time_base, 2)
            elif audio_stream.duration and audio_stream.time_base:
                duration = round(float(audio_stream.duration * audio_stream.time_base), 2)

            peaks, decoded_duration = _extract_av_peaks(container, audio_stream, bars=72)
            if duration <= 0.0 and decoded_duration > 0.0:
                duration = decoded_duration
            return duration, sample_rate, channels, peaks
    except Exception:
        return 0.0, None, None, []


def _extract_wav_peaks(wf: wave.Wave_read, n_frames: int, channels: int, sampwidth: int, bars: int = 72) -> List[float]:
    if n_frames <= 0 or sampwidth not in (1, 2):
        return []
    raw = wf.readframes(min(n_frames, 48000 * 60 * 5))
    if not raw:
        return []
    if sampwidth == 2:
        total_samples = len(raw) // 2
        fmt = f"<{total_samples}h"
        samples = struct.unpack(fmt, raw[: total_samples * 2])
        denom = 32768.0
    else:
        samples = [b - 128 for b in raw]
        denom = 128.0

    step = max(1, len(samples) // bars)
    peaks: List[float] = []
    for i in range(0, len(samples), step):
        chunk = samples[i : i + step]
        if not chunk:
            continue
        peak = max(abs(x) for x in chunk) / denom
        peaks.append(round(min(1.0, peak), 3))
        if len(peaks) >= bars:
            break
    return peaks


def _extract_av_peaks(container, audio_stream, bars: int = 72) -> Tuple[List[float], float]:
    import numpy as np

    bucket_peaks: List[float] = []
    total_samples = 0
    sample_rate = audio_stream.rate or 0
    for frame in container.decode(audio_stream):
        arr = frame.to_ndarray()
        if arr.size == 0:
            continue
        total_samples += getattr(frame, "samples", 0) or 0
        if getattr(frame, "sample_rate", None):
            sample_rate = frame.sample_rate
        peak = float(np.max(np.abs(arr)))
        # Normalize int16-like arrays vs float arrays
        if arr.dtype.kind == "i":
            peak = peak / 32768.0
        bucket_peaks.append(min(1.0, peak))
        if len(bucket_peaks) >= 40000:
            break

    decoded_duration = round(total_samples / float(sample_rate), 2) if (sample_rate > 0 and total_samples > 0) else 0.0

    if not bucket_peaks:
        return [], decoded_duration
    step = max(1, len(bucket_peaks) // bars)
    result: List[float] = []
    for i in range(0, len(bucket_peaks), step):
        chunk = bucket_peaks[i : i + step]
        result.append(round(max(chunk), 3))
        if len(result) >= bars:
            break
    return result, decoded_duration

