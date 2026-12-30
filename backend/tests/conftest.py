"""Global pytest safety fixture: isolate DATABASE_URL before any app module imports it.

Without this, test modules that import `app.core.database.engine` at module scope
can cause subsequent fixtures calling `Base.metadata.drop_all(bind=engine)` to wipe
the live local SQLite database at `backend/data/prison360.db`.
"""

from __future__ import annotations

import atexit
import os
import shutil
import tempfile
from pathlib import Path

_PYTEST_TMP_DIR = Path(tempfile.mkdtemp(prefix="prison360_pytest_"))
_PYTEST_DB_PATH = _PYTEST_TMP_DIR / "pytest_isolated.db"
os.environ["DATABASE_URL"] = f"sqlite:///{_PYTEST_DB_PATH.as_posix()}"


def _cleanup_pytest_tmp() -> None:
    shutil.rmtree(_PYTEST_TMP_DIR, ignore_errors=True)


atexit.register(_cleanup_pytest_tmp)

