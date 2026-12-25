"""Runtime configuration, XDG directory layout, and host backend discovery."""

from __future__ import annotations

import os
import secrets
import shutil
from dataclasses import dataclass, field
from pathlib import Path

APP_NAME = "entropy"

# Strictly OSI/FSF-approved open-source SPDX identifiers accepted by default
# without requiring an explicit user override.
FOSS_SPDX_ALLOWLIST: frozenset[str] = frozenset(
    {
        "MIT",
        "Apache-2.0",
        "BSD-2-Clause",
        "BSD-3-Clause",
        "ISC",
        "0BSD",
        "Unlicense",
        "CC0-1.0",
        "GPL-2.0-only",
        "GPL-2.0-or-later",
        "GPL-2.0",
        "GPL-3.0-only",
        "GPL-3.0-or-later",
        "GPL-3.0",
        "LGPL-2.1-only",
        "LGPL-2.1-or-later",
        "LGPL-3.0-only",
        "LGPL-3.0-or-later",
        "AGPL-3.0-only",
        "AGPL-3.0-or-later",
        "MPL-2.0",
        "Artistic-2.0",
        "Zlib",
        "Biopython",
        "AFL-3.0",
        "EPL-2.0",
        "Python-2.0",
    }
)


def _xdg_dir(env_var: str, default_rel: str) -> Path:
    base = os.environ.get(env_var)
    if base:
        return Path(base).expanduser().resolve() / APP_NAME
    return (Path.home() / default_rel / APP_NAME).resolve()


@dataclass
class AppConfig:
    """Resolved runtime configuration for the Entropy daemon."""

    app_root: Path = field(default_factory=lambda: Path(__file__).resolve().parents[2])
    config_dir: Path = field(default_factory=lambda: _xdg_dir("XDG_CONFIG_HOME", ".config"))
    data_dir: Path = field(default_factory=lambda: _xdg_dir("XDG_DATA_HOME", ".local/share"))
    cache_dir: Path = field(default_factory=lambda: _xdg_dir("XDG_CACHE_HOME", ".cache"))
    host: str = "127.0.0.1"
    port: int = 8765
    session_token: str = field(
        default_factory=lambda: os.environ.get("ENTROPY_TOKEN") or secrets.token_urlsafe(32)
    )
    require_auth: bool = field(
        default_factory=lambda: os.environ.get("ENTROPY_DISABLE_AUTH", "0") != "1"
    )
    allow_non_foss: bool = field(
        default_factory=lambda: os.environ.get("ENTROPY_ALLOW_NON_FOSS", "0") == "1"
    )
    max_concurrent_jobs: int = 2
    max_threads: int = field(default_factory=lambda: max(1, os.cpu_count() or 2))

    def __post_init__(self) -> None:
        env_data = os.environ.get("ENTROPY_DATA_DIR")
        if env_data:
            self.data_dir = Path(env_data).expanduser().resolve()
        self.plugins_dir = self.data_dir / "plugins"
        self.bundled_plugins_dir = self.app_root / "plugins"
        self.envs_dir = self.data_dir / "envs"
        self.containers_dir = self.data_dir / "containers"
        self.projects_dir = self.data_dir / "projects"
        self.indexes_dir = self.cache_dir / "indexes"
        self.downloads_dir = self.cache_dir / "downloads"
        self.frontend_dist_dir = self.app_root / "frontend" / "dist"
        self.ensure_dirs()

    def ensure_dirs(self) -> None:
        for path in (
            self.config_dir,
            self.data_dir,
            self.cache_dir,
            self.plugins_dir,
            self.envs_dir,
            self.containers_dir,
            self.projects_dir,
            self.indexes_dir,
            self.downloads_dir,
        ):
            path.mkdir(parents=True, exist_ok=True)


def detect_host_backends() -> dict[str, dict[str, str | bool | None]]:
    """Probe available isolated execution backends on the local Linux host."""
    candidates = [
        "micromamba",
        "mamba",
        "conda",
        "pixi",
        "apptainer",
        "singularity",
        "podman",
        "docker",
        "Rscript",
        "python3",
    ]
    found: dict[str, dict[str, str | bool | None]] = {}
    for cmd in candidates:
        path = shutil.which(cmd)
        found[cmd] = {"available": path is not None, "path": path}
    return found


def preferred_conda_binary() -> str | None:
    """Return the fastest available conda-compatible solver on PATH."""
    for cmd in ("micromamba", "mamba", "conda"):
        if shutil.which(cmd):
            return cmd
    return None


def preferred_container_binary() -> str | None:
    """Return the preferred rootless container runtime on PATH."""
    for cmd in ("apptainer", "singularity", "podman", "docker"):
        if shutil.which(cmd):
            return cmd
    return None


def is_path_within(candidate: Path, allowed_roots: list[Path]) -> bool:
    """Verify that canonicalized candidate resides inside one of allowed_roots."""
    try:
        resolved = candidate.resolve(strict=False)
    except OSError:
        return False
    for root in allowed_roots:
        try:
            root_resolved = root.resolve(strict=False)
            resolved.relative_to(root_resolved)
            return True
        except ValueError:
            continue
    return False
