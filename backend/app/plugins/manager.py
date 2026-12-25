"""Plugin discovery, dynamic adapter loading, health checks, and environment provisioning."""

from __future__ import annotations

import importlib.util
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..config import AppConfig, preferred_conda_binary, preferred_container_binary
from .schema import PluginManifest, PluginRecord, load_manifest_file


@dataclass
class AdapterContext:
    config: AppConfig
    plugin_dir: Path
    manifest: PluginManifest


class PluginAdapter:
    """Optional Python hook interface for complex plugins."""

    def health_check(self, ctx: AdapterContext) -> tuple[bool, str]:
        return (True, "OK")

    def validate_inputs(
        self, ctx: AdapterContext, inputs: dict[str, list[Path]], params: dict[str, Any]
    ) -> list[str]:
        return []

    def build_command(
        self,
        ctx: AdapterContext,
        inputs: dict[str, list[Path]],
        params: dict[str, Any],
        out_dir: Path,
        default_argv: list[str],
    ) -> list[str]:
        return default_argv

    def run_in_process(
        self,
        ctx: AdapterContext,
        inputs: dict[str, list[Path]],
        params: dict[str, Any],
        out_dir: Path,
        log_fn: Any,
    ) -> dict[str, Any]:
        raise NotImplementedError("In-process plugins must override run_in_process")

    def parse_metrics(
        self, ctx: AdapterContext, out_dir: Path, stdout_path: Path, stderr_path: Path
    ) -> dict[str, Any]:
        return {}


class PluginManager:
    """Discovers bundled & user-installed plugins, validates FOSS licenses, and probes health."""

    def __init__(self, config: AppConfig) -> None:
        self.config = config
        self._records: dict[str, PluginRecord] = {}
        self._adapters: dict[str, PluginAdapter] = {}
        self.refresh()

    def refresh(self) -> None:
        self._records.clear()
        self._adapters.clear()
        roots: list[tuple[Path, str]] = [
            (self.config.bundled_plugins_dir, "bundled"),
            (self.config.plugins_dir, "user_installed"),
        ]
        for root, tier in roots:
            if not root.exists():
                continue
            for entry in sorted(root.iterdir()):
                if not entry.is_dir():
                    continue
                manifest_path = entry / "plugin.yaml"
                if not manifest_path.exists():
                    continue
                try:
                    manifest = load_manifest_file(manifest_path, allow_non_foss=self.config.allow_non_foss)
                except Exception:
                    continue
                record = self._evaluate_record(manifest, entry, tier)  # type: ignore[arg-type]
                self._records[manifest.id] = record

    def _find_env_bin(self, manifest: PluginManifest) -> Path | None:
        exe = manifest.runtime.executable
        if not exe:
            return None
        group = manifest.runtime.env_group or manifest.id
        candidate = self.config.envs_dir / group / "bin" / exe
        if candidate.exists() and candidate.is_file():
            return candidate
        on_path = shutil.which(exe)
        return Path(on_path) if on_path else None

    def _evaluate_record(
        self, manifest: PluginManifest, plugin_dir: Path, trust_tier: str
    ) -> PluginRecord:
        foss_ok = manifest.is_foss()
        backend = manifest.runtime.backend
        exe = manifest.runtime.executable
        health_status = "ready"
        health_message = "Ready"
        resolved_exe: str | None = None
        detected_ver: str | None = None

        if not foss_ok and not self.config.allow_non_foss:
            health_status = "invalid_license"
            health_message = f"Blocked: non-FOSS license '{manifest.license}'"
        elif backend == "in_process":
            health_status = "ready"
            health_message = "Built-in in-process Python plugin"
            detected_ver = manifest.version
        elif backend in ("subprocess_conda", "subprocess_pixi"):
            bin_path = self._find_env_bin(manifest)
            if bin_path:
                resolved_exe = str(bin_path)
                health_status = "ready"
                health_message = f"Executable found at {bin_path}"
            else:
                solver = preferred_conda_binary() if backend == "subprocess_conda" else shutil.which("pixi")
                health_status = "env_missing"
                if solver:
                    health_message = f"Not installed yet — ready to provision via {solver}"
                else:
                    health_message = "Install micromamba/mamba/conda or place binary on PATH"
        elif backend == "container":
            runtime = preferred_container_binary()
            if runtime:
                health_status = "ready"
                health_message = f"Container runtime available ({runtime})"
                resolved_exe = runtime
            else:
                health_status = "env_missing"
                health_message = "Install Apptainer, Podman, or Docker to run container plugin"
        elif backend in ("subprocess_system", "external_gui"):
            if exe:
                found = shutil.which(exe)
                if found:
                    resolved_exe = found
                    health_status = "ready"
                    health_message = f"Found at {found}"
                else:
                    health_status = "binary_missing"
                    health_message = f"'{exe}' not found on PATH (optional external tool)"
            else:
                health_status = "binary_missing"
                health_message = "No executable configured"

        return PluginRecord(
            manifest=manifest,
            plugin_dir=str(plugin_dir),
            trust_tier=trust_tier,  # type: ignore[arg-type]
            foss_compliant=foss_ok,
            installed=health_status == "ready",
            health_status=health_status,  # type: ignore[arg-type]
            health_message=health_message,
            resolved_executable=resolved_exe,
            detected_version=detected_ver,
        )

    def list_plugins(self, category: str | None = None, seq_tech: str | None = None) -> list[PluginRecord]:
        out: list[PluginRecord] = []
        for rec in self._records.values():
            if category and rec.manifest.category != category:
                continue
            if seq_tech and seq_tech != "any":
                if not rec.manifest.inputs:
                    continue
                if not any(seq_tech in inp.seq_tech or "any" in inp.seq_tech for inp in rec.manifest.inputs):
                    continue
            out.append(rec)
        return sorted(out, key=lambda r: (r.manifest.category, r.manifest.name))

    def get_plugin(self, plugin_id: str) -> PluginRecord | None:
        return self._records.get(plugin_id)

    def load_adapter(self, plugin_id: str) -> PluginAdapter | None:
        if plugin_id in self._adapters:
            return self._adapters[plugin_id]
        rec = self._records.get(plugin_id)
        if not rec or not rec.manifest.adapter:
            return None
        spec_str = rec.manifest.adapter
        rel_file, _, cls_name = spec_str.partition(":")
        adapter_path = (Path(rec.plugin_dir) / rel_file).resolve()
        if not adapter_path.exists():
            return None
        mod_name = f"entropy_plugin_{plugin_id.replace('-', '_')}"
        mod_spec = importlib.util.spec_from_file_location(mod_name, str(adapter_path))
        if not mod_spec or not mod_spec.loader:
            return None
        module = importlib.util.module_from_spec(mod_spec)
        mod_spec.loader.exec_module(module)
        cls = getattr(module, cls_name)
        adapter: PluginAdapter = cls()
        self._adapters[plugin_id] = adapter
        return adapter

    def provision_env(self, plugin_id: str) -> dict[str, Any]:
        """Return provisioning command or install an isolated conda/micromamba env for a plugin."""
        rec = self._records.get(plugin_id)
        if not rec:
            raise KeyError(f"Unknown plugin: {plugin_id}")
        manifest = rec.manifest
        if manifest.runtime.backend not in ("subprocess_conda", "subprocess_pixi"):
            return {"status": "noop", "message": "Plugin does not require a managed environment"}
        env_file = Path(rec.plugin_dir) / (manifest.runtime.env_file or "env.yml")
        group = manifest.runtime.env_group or manifest.id
        target_prefix = self.config.envs_dir / group
        solver = preferred_conda_binary()
        if not solver:
            cmd_hint = f"micromamba create -y -p {target_prefix} -f {env_file}"
            return {
                "status": "solver_missing",
                "message": "No micromamba/mamba/conda found on PATH. Install Miniforge or micromamba, then run the command below.",
                "command": cmd_hint,
                "env_file": str(env_file),
            }
        if not env_file.exists():
            return {"status": "missing_env_file", "message": f"Missing {env_file}"}
        cmd = [solver, "env", "create", "-p", str(target_prefix), "-f", str(env_file)]
        if solver == "micromamba":
            cmd = [solver, "create", "-y", "-p", str(target_prefix), "-f", str(env_file)]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
        self.refresh()
        return {
            "status": "ok" if proc.returncode == 0 else "error",
            "returncode": proc.returncode,
            "command": " ".join(cmd),
            "stdout": proc.stdout[-4000:],
            "stderr": proc.stderr[-4000:],
        }

    def launch_external_gui(self, plugin_id: str, file_paths: list[Path]) -> dict[str, Any]:
        """Launch an external desktop GUI viewer hook (e.g., IGV, JBrowse 2, AliView, Artemis)."""
        rec = self._records.get(plugin_id)
        if not rec or rec.manifest.runtime.backend != "external_gui":
            raise ValueError(f"Plugin '{plugin_id}' is not an external_gui launcher")
        if not rec.resolved_executable:
            raise RuntimeError(rec.health_message)
        argv = [rec.resolved_executable, *rec.manifest.runtime.desktop_args, *[str(p) for p in file_paths]]
        subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        return {"launched": True, "argv": argv}
