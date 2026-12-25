"""Pydantic validation schema for plugin.yaml manifests with FOSS SPDX license & path safety enforcement."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, Field, field_validator

from ..config import FOSS_SPDX_ALLOWLIST

PluginBackend = Literal[
    "in_process",
    "subprocess_conda",
    "subprocess_pixi",
    "subprocess_system",
    "container",
    "external_gui",
]

ViewerHint = Literal[
    "sequence",
    "sanger_trace",
    "msa",
    "phylotree",
    "igv",
    "jbrowse2",
    "html_report",
    "table",
    "de_dashboard",
    "structure_3d",
    "none",
]

SeqTech = Literal["illumina", "ont", "pacbio_hifi", "pacbio_clr", "sanger", "any"]

_SAFE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_SAFE_EXE_RE = re.compile(r"^[A-Za-z0-9._+-]{1,64}$")
_SAFE_IMAGE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/:@-]{1,255}$")
_SAFE_ADAPTER_RE = re.compile(r"^[A-Za-z0-9_.-]+\.py:[A-Za-z_][A-Za-z0-9_]*$")


class RuntimeSpec(BaseModel):
    backend: PluginBackend
    env_group: str | None = None
    env_file: str | None = None
    container_image: str | None = None
    container_network: bool = False
    executable: str | None = None
    allowed_executables: list[str] = Field(default_factory=list)
    version_args: list[str] = Field(default_factory=lambda: ["--version"])
    desktop_args: list[str] = Field(default_factory=list)

    @field_validator("env_group")
    @classmethod
    def _validate_env_group(cls, value: str | None) -> str | None:
        if value is not None and not _SAFE_ID_RE.match(value):
            raise ValueError(f"Unsafe env_group '{value}': must match ^[a-z0-9][a-z0-9_-]{{0,63}}$")
        return value

    @field_validator("env_file")
    @classmethod
    def _validate_env_file(cls, value: str | None) -> str | None:
        if value is None:
            return None
        p = Path(value)
        if p.is_absolute() or ".." in p.parts or len(p.parts) > 2:
            raise ValueError(f"Unsafe env_file '{value}': must be a relative path inside plugin directory")
        return value

    @field_validator("executable")
    @classmethod
    def _validate_executable(cls, value: str | None) -> str | None:
        if value is not None and (not _SAFE_EXE_RE.match(value) or value.startswith("-")):
            raise ValueError(f"Unsafe executable name '{value}'")
        return value

    @field_validator("allowed_executables")
    @classmethod
    def _validate_allowed_executables(cls, values: list[str]) -> list[str]:
        for v in values:
            if not _SAFE_EXE_RE.match(v) or v.startswith("-"):
                raise ValueError(f"Unsafe allowed_executable '{v}'")
        return values

    @field_validator("container_image")
    @classmethod
    def _validate_container_image(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not _SAFE_IMAGE_RE.match(value) or ".." in value:
            raise ValueError(f"Unsafe container_image reference '{value}'")
        return value


class InputSpec(BaseModel):
    name: str
    label: str
    artifact_types: list[str]
    extensions: list[str] = Field(default_factory=list)
    seq_tech: list[SeqTech] = Field(default_factory=lambda: ["any"])
    cardinality: Literal["single", "pair", "list"] = "single"
    required: bool = True


class OutputSpec(BaseModel):
    name: str
    artifact_type: str
    glob: str
    required: bool = True
    viewer_hint: ViewerHint = "none"

    @field_validator("glob")
    @classmethod
    def _validate_glob(cls, value: str) -> str:
        p = Path(value)
        if not value or p.is_absolute() or ".." in p.parts:
            raise ValueError(f"Unsafe output glob '{value}': must stay within job output directory")
        return value


class ResourceSpec(BaseModel):
    default_threads: int = Field(default=2, ge=1, le=256)
    default_memory_gb: int = Field(default=4, ge=1, le=512)
    gpu_optional: bool = False
    est_disk_multiplier: float = 1.5


class PluginManifest(BaseModel):
    api_version: str = "1.0"
    id: str
    name: str
    version: str
    description: str = ""
    category: str
    license: str
    license_note: str | None = None
    homepage: str | None = None
    maintainers: list[str] = Field(default_factory=list)
    runtime: RuntimeSpec
    inputs: list[InputSpec] = Field(default_factory=list)
    params_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object", "properties": {}})
    command: list[str] = Field(default_factory=list)
    adapter: str | None = None
    outputs: list[OutputSpec] = Field(default_factory=list)
    resources: ResourceSpec = Field(default_factory=ResourceSpec)

    @field_validator("id")
    @classmethod
    def _validate_id(cls, value: str) -> str:
        if not _SAFE_ID_RE.match(value):
            raise ValueError(f"Invalid plugin id '{value}': use lowercase letters, digits, '-', '_'")
        return value

    @field_validator("adapter")
    @classmethod
    def _validate_adapter(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if not _SAFE_ADAPTER_RE.match(value) or ".." in value:
            raise ValueError(f"Unsafe adapter spec '{value}': must be 'file.py:ClassName' inside plugin dir")
        return value

    def is_foss(self) -> bool:
        return self.license in FOSS_SPDX_ALLOWLIST

    def permitted_executables(self) -> set[str]:
        allowed = set(self.runtime.allowed_executables)
        if self.runtime.executable:
            allowed.add(self.runtime.executable)
        return allowed


class PluginRecord(BaseModel):
    """Manifest enriched with runtime location, trust tier, and health status."""

    manifest: PluginManifest
    plugin_dir: str
    trust_tier: Literal["bundled", "user_installed"]
    foss_compliant: bool
    installed: bool
    health_status: Literal["ready", "env_missing", "binary_missing", "invalid_license", "untrusted_blocked", "error"]
    health_message: str
    resolved_executable: str | None = None
    detected_version: str | None = None


def load_manifest_file(path: Path, *, allow_non_foss: bool = False) -> PluginManifest:
    """Parse and validate a plugin.yaml manifest file."""
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"Manifest {path} must be a YAML mapping")
    manifest = PluginManifest.model_validate(raw)
    if not manifest.is_foss() and not allow_non_foss:
        raise ValueError(
            f"Plugin '{manifest.id}' declares non-allowlisted SPDX license '{manifest.license}'. "
            "Set ENTROPY_ALLOW_NON_FOSS=1 only if you explicitly accept it."
        )
    return manifest
