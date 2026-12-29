FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Install minimal runtime deps for audio decoding/PyAV and psycopg2 wheels
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libpq5 \
    && rm -rf /var/lib/apt/lists/*

# Set INSTALL_LOCAL_WHISPER=true to include offline faster-whisper on larger servers/VPS
ARG INSTALL_LOCAL_WHISPER=false
COPY requirements.txt requirements-cloud.txt ./
RUN if [ "$INSTALL_LOCAL_WHISPER" = "true" ]; then \
      pip install -r requirements.txt; \
    else \
      pip install -r requirements-cloud.txt; \
    fi

COPY app ./app
COPY alembic ./alembic
COPY alembic.ini ./

RUN mkdir -p /app/data/evidence_vault

EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]

