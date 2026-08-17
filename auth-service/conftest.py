"""
Sets DATABASE_URL (and other env-derived config) to an isolated temp SQLite
file *before* `database.py` / `main.py` are ever imported anywhere in the
test session — both read their config from the environment at import time,
so this has to run before pytest collects/imports any test module. conftest.py
is guaranteed to load first for files in this directory, which is exactly why
this logic lives here instead of in a fixture.
"""

import os
import tempfile

_tmp_dir = tempfile.mkdtemp(prefix="auth-service-test-")
os.environ["DATABASE_URL"] = f"sqlite:///{os.path.join(_tmp_dir, 'test_auth.db')}"
os.environ.setdefault("JWT_SECRET", "test-jwt-secret")
os.environ.setdefault("ADVISOR_CREATION_SECRET", "test-advisor-secret")
