"""Pydantic validation schema for plugin.yaml manifests with FOSS SPDX license enforcement."""

from __future__ import annotations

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


class RuntimeSpec(BaseModel):
    backend: PluginBackend
    env_group: str | None = None
    env_file: str | None = None
    container_image: str | None = None
    executable: str | None = None
    version_args: list[str] = Field(default_factory=lambda: ["--version"])
    desktop_args: list[str] = Field(default_factory=list)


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


class ResourceSpec(BaseModel):
    default_threads: int = Field(default=2, ge=1)
    default_memory_gb: int = Field(default=4, ge=1)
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
        allowed = set("abcdefghijklmnopqrstuvwxyz0123456789-_")
        if not value or any(ch not in allowed for ch in value):
            raise ValueError(f"Invalid plugin id '{value}': use lowercase letters, digits, '-', '_'")
        return value

    def is_foss(self) -> bool:
        return self.license in FOSS_SPDX_ALLOWLIST


class PluginRecord(BaseModel):
    """Manifest enriched with runtime location, trust tier, and health status."""

    manifest: PluginManifest
    plugin_dir: str
    trust_tier: Literal["bundled", "user_installed"]
    foss_compliant: bool
    installed: bool
    health_status: Literal["ready", "env_missing", "binary_missing", "invalid_license", "error"]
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
