"""Asynchronous job execution engine with strict argv safety, process-group cancel, and SSE pub/sub."""

from __future__ import annotations

import asyncio
import os
import re
import shlex
import signal
import subprocess
from collections import defaultdict
from pathlib import Path
from typing import Any, AsyncIterator

from ..config import AppConfig
from ..db import Database, utc_now
from ..parsers.sequences import detect_artifact_format
from .manager import AdapterContext, PluginManager
from .schema import PluginManifest

_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")


def _safe_str(val: Any) -> str:
    s = str(val)
    if _CONTROL_CHAR_RE.search(s):
        raise ValueError(f"Rejected unsafe control character in command argument: {s!r}")
    return s


def _render_command_template(
    template: list[str],
    inputs: dict[str, list[Path]],
    params: dict[str, Any],
    out_dir: Path,
    plugin_dir: Path | None = None,
) -> list[str]:
    """Substitute {inputs.X}, {inputs.X.stem}, {params.Y}, {out_dir}, and {plugin_dir} safely into argv list."""
    ctx: dict[str, str] = {"out_dir": str(out_dir)}
    if plugin_dir is not None:
        ctx["plugin_dir"] = str(plugin_dir)
    for k, paths in inputs.items():
        if paths:
            ctx[f"inputs.{k}"] = str(paths[0])
            stem = paths[0].name
            for suffix in (".fastq.gz", ".fq.gz", ".fasta.gz", ".fa.gz", ".vcf.gz"):
                if stem.lower().endswith(suffix):
                    stem = stem[: -len(suffix)]
                    break
            else:
                stem = paths[0].stem
            ctx[f"inputs.{k}.stem"] = stem
            ctx[f"inputs.{k}.dir"] = str(paths[0].parent)
    for k, v in params.items():
        ctx[f"params.{k}"] = str(v)

    def replace_token(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in ctx:
            raise ValueError(f"Unknown template placeholder '{{{key}}}'")
        return ctx[key]

    argv: list[str] = []
    for token in template:
        rendered = re.sub(r"\{([a-zA-Z0-9_.-]+)\}", replace_token, token)
        argv.append(_safe_str(rendered))
    return argv


class JobRunner:
    """Runs Entropy plugin jobs asynchronously with live SSE event streaming."""

    def __init__(self, config: AppConfig, db: Database, plugin_manager: PluginManager) -> None:
        self.config = config
        self.db = db
        self.pm = plugin_manager
        self._semaphore = asyncio.Semaphore(config.max_concurrent_jobs)
        self._active_procs: dict[str, subprocess.Popen[str]] = {}
        self._cancelled: set[str] = set()
        self._subscribers: dict[str, list[asyncio.Queue[dict[str, Any]]]] = defaultdict(list)
        self._loop: asyncio.AbstractEventLoop | None = None

    def _emit(self, job_id: str, event: dict[str, Any]) -> None:
        queues = list(self._subscribers.get(job_id, []))
        for q in queues:
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass

    def _emit_threadsafe(self, job_id: str, event: dict[str, Any]) -> None:
        if self._loop and self._loop.is_running():
            self._loop.call_soon_threadsafe(self._emit, job_id, event)

    async def subscribe(self, job_id: str) -> AsyncIterator[dict[str, Any]]:
        """Yield live job status/log events as SSE messages."""
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=500)
        self._subscribers[job_id].append(q)
        try:
            current = self.db.get_job(job_id)
            if current:
                yield {"type": "status", "status": current["status"], "job": current}
                if current["status"] in ("succeeded", "failed", "cancelled"):
                    return
            while True:
                ev = await asyncio.wait_for(q.get(), timeout=15.0)
                yield ev
                if ev.get("type") == "status" and ev.get("status") in ("succeeded", "failed", "cancelled"):
                    return
        except asyncio.TimeoutError:
            yield {"type": "heartbeat"}
        finally:
            if q in self._subscribers.get(job_id, []):
                self._subscribers[job_id].remove(q)

    def submit(
        self,
        *,
        project_id: str,
        plugin_id: str,
        input_map: dict[str, list[str]],
        params: dict[str, Any],
    ) -> dict[str, Any]:
        """Validate inputs, create DB job record, and schedule async execution."""
        rec = self.pm.get_plugin(plugin_id)
        if not rec:
            raise KeyError(f"Unknown plugin '{plugin_id}'")
        manifest = rec.manifest

        # Merge schema defaults
        resolved_params: dict[str, Any] = {}
        props = manifest.params_schema.get("properties") or {}
        for key, prop in props.items():
            if key in params:
                resolved_params[key] = params[key]
            elif "default" in prop:
                resolved_params[key] = prop["default"]
        for key, val in params.items():
            resolved_params.setdefault(key, val)

        # Resolve artifact IDs to filesystem paths
        flat_inputs: list[tuple[str, str]] = []
        path_inputs: dict[str, list[Path]] = {}
        for inp in manifest.inputs:
            ids = input_map.get(inp.name) or []
            if inp.required and not ids:
                raise ValueError(f"Missing required input '{inp.label}' ({inp.name})")
            resolved_paths: list[Path] = []
            for aid in ids:
                art = self.db.get_artifact(aid)
                if not art or art["project_id"] != project_id:
                    raise ValueError(f"Artifact '{aid}' not found in project '{project_id}'")
                resolved_paths.append(Path(art["file_path"]))
                flat_inputs.append((inp.name, aid))
            if resolved_paths:
                path_inputs[inp.name] = resolved_paths

        proj_dir = self.config.projects_dir / project_id
        logs_dir = proj_dir / "logs"
        logs_dir.mkdir(parents=True, exist_ok=True)
        temp_stdout = logs_dir / "pending.out"
        temp_stderr = logs_dir / "pending.err"

        job = self.db.create_job(
            project_id=project_id,
            plugin_id=plugin_id,
            plugin_version=manifest.version,
            resolved_params=resolved_params,
            inputs=flat_inputs,
            stdout_path=temp_stdout,
            stderr_path=temp_stderr,
        )
        jid = job["id"]
        stdout_path = logs_dir / f"{jid}.stdout.log"
        stderr_path = logs_dir / f"{jid}.stderr.log"
        out_dir = proj_dir / "artifacts" / f"job_{jid}"
        out_dir.mkdir(parents=True, exist_ok=True)
        self.db.update_job(jid, stdout_path=str(stdout_path), stderr_path=str(stderr_path))
        job["stdout_path"] = str(stdout_path)
        job["stderr_path"] = str(stderr_path)

        try:
            loop = asyncio.get_running_loop()
            self._loop = loop
            loop.create_task(self._execute_job(jid, project_id, manifest, Path(rec.plugin_dir), path_inputs, resolved_params, out_dir, stdout_path, stderr_path))
        except RuntimeError:
            pass
        return job

    def cancel(self, job_id: str) -> bool:
        """Cancel a running job and cleanly terminate its entire process group."""
        self._cancelled.add(job_id)
        proc = self._active_procs.get(job_id)
        if proc and proc.poll() is None:
            try:
                pgid = os.getpgid(proc.pid)
                os.killpg(pgid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            self.db.update_job(job_id, status="cancelled", finished_at=utc_now())
            self._emit(job_id, {"type": "status", "status": "cancelled"})
            return True
        job = self.db.get_job(job_id)
        if job and job["status"] in ("queued", "resolving_env"):
            self.db.update_job(job_id, status="cancelled", finished_at=utc_now())
            self._emit(job_id, {"type": "status", "status": "cancelled"})
            return True
        return False

    async def _execute_job(
        self,
        job_id: str,
        project_id: str,
        manifest: PluginManifest,
        plugin_dir: Path,
        path_inputs: dict[str, list[Path]],
        params: dict[str, Any],
        out_dir: Path,
        stdout_path: Path,
        stderr_path: Path,
    ) -> None:
        async with self._semaphore:
            if job_id in self._cancelled:
                return
            self.db.update_job(job_id, status="resolving_env", started_at=utc_now())
            self._emit(job_id, {"type": "status", "status": "resolving_env"})

            adapter = self.pm.load_adapter(manifest.id)
            ctx = AdapterContext(config=self.config, plugin_dir=plugin_dir, manifest=manifest)
            rec = self.pm.get_plugin(manifest.id)

            try:
                if adapter:
                    errs = adapter.validate_inputs(ctx, path_inputs, params)
                    if errs:
                        raise ValueError("; ".join(errs))

                self.db.update_job(job_id, status="running")
                self._emit(job_id, {"type": "status", "status": "running"})

                if manifest.runtime.backend == "in_process":
                    if not adapter:
                        raise RuntimeError(f"In-process plugin '{manifest.id}' has no adapter")
                    metrics = await asyncio.to_thread(
                        self._run_in_process_sync,
                        job_id,
                        adapter,
                        ctx,
                        path_inputs,
                        params,
                        out_dir,
                        stdout_path,
                    )
                else:
                    if not rec or rec.health_status != "ready":
                        msg = rec.health_message if rec else "Plugin environment missing"
                        raise RuntimeError(msg)
                    base_argv = _render_command_template(
                        manifest.command, path_inputs, params, out_dir, plugin_dir=plugin_dir
                    )
                    argv = (
                        adapter.build_command(ctx, path_inputs, params, out_dir, base_argv)
                        if adapter
                        else base_argv
                    )
                    if rec.resolved_executable and argv and argv[0] == manifest.runtime.executable:
                        argv[0] = rec.resolved_executable
                    env_snap = f"{manifest.runtime.backend}:{manifest.runtime.env_group or 'host'}"
                    cmd_str = shlex.join(str(a) for a in argv)
                    self.db.update_job(job_id, argv=argv, env_snapshot=env_snap)
                    self._emit(job_id, {"type": "command", "argv": argv, "command_str": cmd_str, "env": env_snap})
                    rc = await asyncio.to_thread(
                        self._run_subprocess_sync, job_id, argv, out_dir, stdout_path, stderr_path
                    )
                    if job_id in self._cancelled:
                        return
                    if rc != 0:
                        err_tail = stderr_path.read_text(encoding="utf-8", errors="replace")[-1000:] if stderr_path.exists() else ""
                        raise RuntimeError(f"Process exited with code {rc}. {err_tail}")
                    metrics = adapter.parse_metrics(ctx, out_dir, stdout_path, stderr_path) if adapter else {}

                self.db.update_job(job_id, status="parsing_outputs")
                self._emit(job_id, {"type": "status", "status": "parsing_outputs"})

                self._register_outputs(job_id, project_id, manifest, out_dir)
                self.db.update_job(job_id, status="succeeded", metrics=metrics, finished_at=utc_now())
                self._emit(job_id, {"type": "status", "status": "succeeded", "metrics": metrics})
            except Exception as exc:
                if job_id not in self._cancelled:
                    self.db.update_job(
                        job_id, status="failed", error_message=str(exc), finished_at=utc_now()
                    )
                    self._emit(job_id, {"type": "log", "stream": "stderr", "line": str(exc)})
                    self._emit(job_id, {"type": "status", "status": "failed", "error": str(exc)})
            finally:
                self._active_procs.pop(job_id, None)
                self._cancelled.discard(job_id)

    def _run_in_process_sync(
        self,
        job_id: str,
        adapter: Any,
        ctx: AdapterContext,
        path_inputs: dict[str, list[Path]],
        params: dict[str, Any],
        out_dir: Path,
        stdout_path: Path,
    ) -> dict[str, Any]:
        log_lines: list[str] = []

        def log_fn(line: str) -> None:
            log_lines.append(line)
            self._emit_threadsafe(job_id, {"type": "log", "stream": "stdout", "line": line})

        argv = [f"in_process:{ctx.manifest.id}"]
        env_snap = "in_process:core"
        self.db.update_job(job_id, argv=argv, env_snapshot=env_snap)
        self._emit_threadsafe(job_id, {"type": "command", "argv": argv, "command_str": shlex.join(argv), "env": env_snap})
        metrics = adapter.run_in_process(ctx, path_inputs, params, out_dir, log_fn) or {}
        stdout_path.write_text("\n".join(log_lines) + "\n", encoding="utf-8")
        return metrics

    def _run_subprocess_sync(
        self, job_id: str, argv: list[str], cwd: Path, stdout_path: Path, stderr_path: Path
    ) -> int:
        with stdout_path.open("w", encoding="utf-8") as fout, stderr_path.open("w", encoding="utf-8") as ferr:
            proc = subprocess.Popen(
                argv,
                cwd=str(cwd),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                shell=False,
                start_new_session=True,
            )
            self._active_procs[job_id] = proc
            assert proc.stdout is not None
            for line in proc.stdout:
                fout.write(line)
                fout.flush()
                self._emit_threadsafe(job_id, {"type": "log", "stream": "stdout", "line": line.rstrip("\n")})
                if job_id in self._cancelled:
                    break
            proc.wait()
            ferr.write("")
            return proc.returncode

    def _register_outputs(
        self, job_id: str, project_id: str, manifest: PluginManifest, out_dir: Path
    ) -> None:
        for out_spec in manifest.outputs:
            matches = sorted(out_dir.glob(out_spec.glob))
            if out_spec.required and not matches:
                raise RuntimeError(
                    f"Required output '{out_spec.name}' matching '{out_spec.glob}' was not produced"
                )
            for path in matches:
                if not path.is_file():
                    continue
                detected_type, detected_hint, tech = detect_artifact_format(path.name)
                art_type = out_spec.artifact_type or detected_type
                hint = out_spec.viewer_hint if out_spec.viewer_hint != "none" else detected_hint
                art = self.db.create_artifact(
                    project_id=project_id,
                    name=path.name,
                    artifact_type=art_type,
                    seq_tech=tech,
                    file_path=path,
                    viewer_hint=hint,
                    metadata={"produced_by_job": job_id, "plugin_id": manifest.id},
                )
                self.db.link_job_output(job_id, out_spec.name, art["id"])
