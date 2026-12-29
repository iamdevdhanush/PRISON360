# PRISON360 — Phase 2 Server-Side AI Speech-to-Text QA Report

**Audit date:** 2026-12-30 IST  
**All audio tests used synthetic speech generated via Sarvam TTS (`bulbul:v3`) — zero real prisoner audio used.**

## 1. Provider & Model Configuration (Verified From Source)
- **Adapter:** `backend/app/services/sarvam_asr_adapter.py` (`SarvamASRAdapter` + `HybridASRAdapter`)
- **Provider:** Sarvam AI Cloud REST API
- **Endpoint:** `https://api.sarvam.ai/speech-to-text`
- **Model:** `saaras:v4`
- **Mode:** `codemix` (native script preserved; `translate` mode hard-blocked by `_ALLOWED_NATIVE_MODES`)
- **Chunking:** `<= 28s` WAV split with preserved offsets (`_split_wav_chunks`)
- **Audio decoding:** `PyAV 17.1.0` → 16 kHz mono PCM16 WAV with gentle peak normalization for quiet microphones (`decode_to_16k_mono_wav`)
- **Credentials:** Loaded from gitignored `backend/.env` (`SARVAM_API_KEY`). **Zero secrets exposed** in git history or frontend `.next/static/` bundles (`BUNDLE_SECRET_HITS=0`).
- **Fallback:** `faster-whisper (small, int8)` when `SARVAM_FALLBACK_TO_LOCAL=true`

## 2. Real Synthetic Audio Accuracy & Latency Measurements

> Note: WER/CER computed strictly via normalized Levenshtein distance against the TTS input text. Formatting differences (e.g., `"ten thirty"` vs `"10:30"`, `"15th December"` vs `"15thDecember"`, romanized input vs Devanagari output) inflate surface WER/CER even when meaning is identical.

| Test Condition | Status | Latency | WER | CER | Detected Lang | Actual Transcript |
|---|---|---:|---:|---:|---|---|
| **EN clean** (`ten thirty` → `10:30`) | COMPLETED | 647ms | 18.2% | 17.6% | `en` | `Please bring my lawyer papers on Monday at 10:30 morning.` |
| **KN clean** (`ಹತ್ತು` → `10:00`) | COMPLETED | 464ms | 25.0% | 10.6% | `kn` | `ನಮಸ್ಕಾರ, ನಾಳೆ ಬೆಳಗ್ಗೆ 10:00 ಗಂಟೆಗೆ ನನ್ನ ವಕೀಲರನ್ನು ಕರೆಸಿ.` |
| **HI clean** (`दस` → `10:00`) | COMPLETED | 385ms | 20.0% | 11.4% | `hi` | `कृपया कल सुबह 10:00 बजे मेरे वकील को बुला दीजिए।` |
| **KN-EN code-mix** | COMPLETED | 334ms | **0.0%** | **0.0%** | `kn` | `Hello, ನಾನು ನಾಳೆ jail-ಇಂದ escape ಆಗ್ತೀನಿ.` |
| **HI-EN code-mix (Devanagari ref)** | COMPLETED | 298ms | **0.0%** | **0.0%** | `hi` | `कल सुबह gate के पास car ready रखना भाई।` |
| **HI-EN code-mix (romanized ref)** | COMPLETED | 330ms | 66.7%* | 66.7%* | `hi` | `कल सुबह gate के पास car ready रखना भाई।` *(script mismatch vs romanized ref)* |
| **EN numbers & dates** | COMPLETED | 840ms | 20.0% | **0.0%** | `en` | `Meeting number 427 is on 15thDecember at 2:45.` |
| **KN repeated words & pause** | COMPLETED | 323ms | 16.7% | 12.1% | `kn` | `ಹೌದು, ಹೌದು, ನಾನು ಬರುತ್ತೇನೆ, ಸ್ವಲ್ಪ ಐರಿ.` *(`ಕಾಯಿರಿ` → `ಐರಿ` minor miss)* |
| **EN quiet (0.08× gain)** | COMPLETED | 379ms | **0.0%** | **0.0%** | `en` | `Do not tell anyone about the plan tomorrow night at the gate.` |
| **EN noisy (+2500 amp white noise)** | COMPLETED | 356ms | **0.0%** | **0.0%** | `en` | `Do not tell anyone about the plan tomorrow night at the gate.` |
| **EN +3s trailing silence** | COMPLETED | 566ms | **0.0%** | **0.0%** | `en` | `Do not tell anyone about the plan tomorrow night at the gate.` |

## 3. End-to-End Real Audio Pipeline Timing
- **Module 1 (4.86s synthetic Kannada WAV upload → Sarvam STT → ESCAPE/CRITICAL detection → vault save):** `HTTP 201 in 854ms` (`sha256_match=True`, `214,546` bytes).
- **Live Call (`POST /api/v1/calls/{id}/chunk` with signed booth JWT → Sarvam STT → ESCAPE/CRITICAL alert):** `HTTP 200 in 494ms` + officer acknowledge `26.2ms`.
- **Worst-case live booth alert delay:** `~6.5s` (`6000ms` mobile `MediaRecorder` chunk cycle + `494ms` Sarvam/backend processing + network/tunnel RTT).

## 4. Original Script Preservation & Search
- Native Kannada & Devanagari scripts are preserved verbatim without forced English translation.
- Spoken word search verified on actual Sarvam output:
  - `'ಗೋಡೆ'` → `recordings=1 | transcript_segments=1`
  - `'jail'` → `recordings=1 | transcript_segments=1`
  - `'ತಪ್ಪಿಸಿಕೊಳ್ಳುತ್ತೇನೆ'` → `recordings=1 | transcript_segments=1`
  - `'ಜೈಲ್'` → `0` matches when `codemix` emits Latin `'jail'` (expected script normalization limitation).

## 5. Failure Handling Verification
| Failure Case | Result | Evidence |
|---|---|---|
| Invalid API key | `FAILED`, key redacted | `redacted=True`, `HTTP 403` cleanly surfaced |
| Empty file (`0` bytes) | `FAILED` | Clean message, no crash |
| Corrupt WAV (`RIFFGARBAGE...`) | `FAILED` | `Audio decoding failed: Invalid data found when processing input` |
| Tiny live chunk (`b"abc"`) | `200 SKIPPED` | Ignored without calling Sarvam |
| Missing API key | `TRANSCRIPTION_PENDING` | Covered by `test_sarvam_asr.py::test_missing_api_key_is_honest` |
| Primary outage with fallback | `[fallback]` label | Covered by `test_sarvam_asr.py::test_hybrid_fallback_is_explicit` |

## 6. Multi-Format Live Round-Trip & Hardening (Post-Closure Sprint, 2026-12-30)
> Disclaimer: Results below come from **synthetic TTS audio (`bulbul:v3`)**, NOT real-world noisy multi-speaker prison recordings. **Do not claim general 0% WER.**

| Format | Bytes | Duration | Validated | Sarvam Status | Latency | Actual Transcript |
|---|---:|---:|---|---|---:|---|
| **FLAC** | 55,627 | 3.07s | `True` | `COMPLETED` | 399ms | `ನಾಳೆ court hearing ಇದೆ. ವಕೀಲರನ್ನು ಕರೆಸಿ.` |
| **MP3** | 9,729 | 3.07s | `True` | `COMPLETED` | 351ms | `ನಾಳೆ court hearing ಇದೆ. ವಕೀಲರನ್ನು ಕರೆಸಿ.` |
| **M4A (AAC)** | 28,927 | 3.07s | `True` | `COMPLETED` | 376ms | `ನಾಳೆ court hearing ಇದೆ. ವಕೀಲರನ್ನು ಕರೆಸಿ.` |

- **Retry & error hardening verified (`test_sarvam_retry_and_malformed_response_handling`):**
  - Bounded exponential-backoff retry (`max_retries=2`) on `TimeoutException`, `ConnectError`, `ReadError`, `429`, and `5xx` (respecting `Retry-After` capped at `5s`).
  - Zero retry on `401`/`403` authentication errors; API key redacted from logs & messages.
  - Malformed JSON / non-object JSON responses fail cleanly as `FAILED`.
- **Cross-script search:** Non-destructive query-time term expansion (`search_utils.py`) resolves `'ಜೈಲ್'` ↔ `'jail'`/`'prison'`, `'wall'` ↔ `'ಗೋಡೆ'` without altering stored transcript text.

## 7. Untested / Known Limitations
- Multi-speaker overlapping real-world phone audio, strong regional dialects, and human-verified reference prison recordings were **NOT TESTED** against Sarvam in this run.
- **Speaker diarization** is an anonymous acoustic heuristic (`speaker_uncertainty=True`), NOT neural identity verification.
- **Cloud privacy:** Consented demo audio is sent to `https://api.sarvam.ai`. Air-gapped prisons must run local ASR only.
- **No labeled prison benchmark dataset:** Real-world precision/recall/F1 remains `PENDING_LABELLED_DATASET`.

