"""Application configuration loaded from environment variables."""

from functools import lru_cache
from pathlib import Path
from typing import List, Optional

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parents[2]
PROJECT_ROOT = BACKEND_ROOT.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(str(PROJECT_ROOT / ".env"), str(BACKEND_ROOT / ".env")),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    app_name: str = "PRISON360"
    app_env: str = "production"
    app_debug: bool = False
    api_v1_prefix: str = "/api/v1"

    # Security
    secret_key: str = Field(
        default="replace-with-strong-random-secret-key-before-deployment"
    )
    access_token_expire_minutes: int = 480
    jwt_algorithm: str = "HS256"

    # Database (PostgreSQL in production, SQLite fallback for local deployment)
    database_url: str = Field(
        default=f"sqlite:///{(BACKEND_ROOT / 'data' / 'prison360.db').as_posix()}"
    )

    # Storage & Encryption at Rest (AES-256-GCM envelope; leave blank only for legacy dev plaintext mode)
    storage_backend: str = "local"
    local_storage_path: str = str(BACKEND_ROOT / "data" / "evidence_vault")
    evidence_encryption_key: Optional[str] = None
    evidence_encryption_legacy_keys: Optional[str] = None  # comma-separated previous keys for rotation
    max_upload_size_mb: int = 100
    retention_days_default: int = 365

    # Login Rate Limiting
    login_rate_limit_max_attempts: int = 5
    login_rate_limit_window_seconds: int = 300

    # CORS
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"
    cors_origin_regex: str = r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.\d+\.\d+\.\d+|.*\.workers\.dev|.*\.pages\.dev)(:\d+)?$"

    # AI / Speech Recognition
    asr_provider: str = "auto"  # auto | sarvam | faster_whisper | unavailable
    whisper_model_size: str = "small"
    whisper_device: str = "cpu"
    whisper_compute_type: str = "int8"

    # Sarvam AI Cloud Speech-to-Text (opt-in via SARVAM_API_KEY; consented demo audio only)
    sarvam_api_key: Optional[str] = None
    sarvam_api_url: str = "https://api.sarvam.ai/speech-to-text"
    sarvam_model: str = "saaras:v4"
    sarvam_mode: str = "codemix"  # codemix | transcribe | verbatim (never automatic translate)
    sarvam_timeout_seconds: float = 45.0
    sarvam_chunk_seconds: float = 28.0  # Sarvam REST API limit is 30s per request
    sarvam_fallback_to_local: bool = True

    # Sarvam AI Full-Context Conversation Investigator (reuses SARVAM_API_KEY)
    sarvam_llm_enabled: bool = True
    sarvam_llm_url: str = "https://api.sarvam.ai/v2/chat/completions"
    sarvam_llm_model: str = "sarvam-105b-conversations"
    sarvam_llm_timeout_seconds: float = 20.0

    # Contextual Classifier
    classifier_provider: str = "contextual_rules"
    auto_incident_min_confidence: float = 0.55
    auto_incident_min_priority: str = "MEDIUM"

    # Live Audio
    live_audio_sample_rate: int = 16000
    live_audio_chunk_seconds: float = 3.0
    max_concurrent_live_sessions: int = 10

    # Optional one-time administrator bootstrap (never hardcoded)
    bootstrap_admin_email: Optional[str] = None
    bootstrap_admin_password: Optional[str] = None
    bootstrap_admin_name: str = "System Administrator"

    # External team integration API key
    integration_api_key: str = Field(default="dev-integration-key-change-me")

    # WebRTC ICE / TURN (add TURN credentials for strict 4G/5G carrier NAT)
    stun_urls: str = "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302,stun:stun2.l.google.com:19302"
    turn_urls: str = ""
    turn_username: str = ""
    turn_credential: str = ""

    def ice_server_list(self) -> List[dict]:
        servers: List[dict] = []
        stuns = [u.strip() for u in self.stun_urls.split(",") if u.strip()]
        if stuns:
            servers.append({"urls": stuns})
        turns = [u.strip() for u in self.turn_urls.split(",") if u.strip()]
        if turns:
            entry: dict = {"urls": turns}
            if self.turn_username:
                entry["username"] = self.turn_username
            if self.turn_credential:
                entry["credential"] = self.turn_credential
            servers.append(entry)
        return servers

    @property
    def cors_origin_list(self) -> List[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")

    @property
    def storage_dir(self) -> Path:
        path = Path(self.local_storage_path)
        if not path.is_absolute():
            path = (BACKEND_ROOT / path).resolve()
        path.mkdir(parents=True, exist_ok=True)
        return path


_INSECURE_SECRET_DEFAULT = "replace-with-strong-random-secret-key-before-deployment"
_INSECURE_INTEGRATION_DEFAULT = "dev-integration-key-change-me"


@lru_cache
def get_settings() -> Settings:
    settings = Settings()
    if (settings.app_env or "").strip().lower() == "production":
        if not settings.secret_key or settings.secret_key == _INSECURE_SECRET_DEFAULT or len(settings.secret_key) < 32:
            raise RuntimeError(
                "Refusing to start in production with missing/default/weak SECRET_KEY. "
                "Set a strong random SECRET_KEY (>=32 chars) in the environment."
            )
        if not settings.integration_api_key or settings.integration_api_key == _INSECURE_INTEGRATION_DEFAULT:
            raise RuntimeError(
                "Refusing to start in production with default INTEGRATION_API_KEY. "
                "Set a strong random INTEGRATION_API_KEY in the environment."
            )
    if settings.is_sqlite:
        db_path_str = settings.database_url.replace("sqlite:///", "", 1)
        db_path = Path(db_path_str)
        if db_path.parent:
            db_path.parent.mkdir(parents=True, exist_ok=True)
    _ = settings.storage_dir
    return settings
