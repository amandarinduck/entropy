"""Hardened asynchronous job execution engine: strict schema validation, container sandboxing, scrubbed env, and SSE streaming."""

from __future__ import annotations

import asyncio
import ctypes
import os
import re
import resource
import shlex
import signal
import subprocess
import sys
import threading
from collections import defaultdict
from pathlib import Path
from typing import Any, AsyncIterator

from ..config import AppConfig, is_path_within
from ..db import Database, utc_now
from ..parsers.sequences import detect_artifact_format
from .manager import AdapterContext, PluginManager
from .schema import PluginManifest

_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")
_PR_SET_NO_NEW_PRIVS = 38


def _safe_str(val: Any) -> str:
    s = str(val)
    if _CONTROL_CHAR_RE.search(s):
        raise ValueError(f"Rejected unsafe control character in command argument: {s!r}")
    return s


def validate_params_against_schema(schema: dict[str, Any], raw_params: dict[str, Any]) -> dict[str, Any]:
    """Strictly validate and coerce caller parameters against manifest.params_schema."""
    props: dict[str, dict[str, Any]] = schema.get("properties") or {}
    unknown = set(raw_params.keys()) - set(props.keys())
    if unknown:
        raise ValueError(f"Unknown plugin parameter(s): {', '.join(sorted(unknown))}")

    resolved: dict[str, Any] = {}
    for key, prop in props.items():
        if key in raw_params and raw_params[key] is not None:
            val = raw_params[key]
        elif "default" in prop:
            val = prop["default"]
        else:
            continue

        expected = prop.get("type")
        if expected == "boolean":
            if not isinstance(val, bool):
                raise ValueError(f"Parameter '{key}' must be a boolean")
        elif expected == "integer":
            if isinstance(val, bool) or not isinstance(val, int):
                raise ValueError(f"Parameter '{key}' must be an integer")
            if "minimum" in prop and val < prop["minimum"]:
                raise ValueError(f"Parameter '{key}' must be >= {prop['minimum']}")
            if "maximum" in prop and val > prop["maximum"]:
                raise ValueError(f"Parameter '{key}' must be <= {prop['maximum']}")
        elif expected == "number":
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                raise ValueError(f"Parameter '{key}' must be a number")
            val = float(val)
            if val != val or val in (float("inf"), float("-inf")):
                raise ValueError(f"Parameter '{key}' must be finite")
            if "minimum" in prop and val < prop["minimum"]:
                raise ValueError(f"Parameter '{key}' must be >= {prop['minimum']}")
            if "maximum" in prop and val > prop["maximum"]:
                raise ValueError(f"Parameter '{key}' must be <= {prop['maximum']}")
        elif expected == "string":
            if not isinstance(val, str):
                raise ValueError(f"Parameter '{key}' must be a string")
            if _CONTROL_CHAR_RE.search(val):
                raise ValueError(f"Parameter '{key}' contains disallowed control characters")
            max_len = int(prop.get("maxLength", 512))
            if len(val) > max_len:
                raise ValueError(f"Parameter '{key}' exceeds max length {max_len}")
            if "pattern" in prop and not re.fullmatch(prop["pattern"], val):
                raise ValueError(f"Parameter '{key}' does not match required pattern")

        if "enum" in prop and val not in prop["enum"]:
            raise ValueError(f"Parameter '{key}' value {val!r} is not in allowed enum {prop['enum']}")

        resolved[key] = val

    return resolved


def build_sanitized_env(
    *,
    env_bin_dir: Path | None,
    job_tmp_dir: Path,
    threads: int,
) -> dict[str, str]:
    """Construct a minimal, secret-free environment for plugin subprocesses."""
    base_path = "/usr/local/bin:/usr/bin:/bin"
    path_val = f"{env_bin_dir}:{base_path}" if env_bin_dir else base_path
    return {
        "PATH": path_val,
        "HOME": str(job_tmp_dir),
        "TMPDIR": str(job_tmp_dir),
        "TEMP": str(job_tmp_dir),
        "TMP": str(job_tmp_dir),
        "LANG": "C.UTF-8",
        "LC_ALL": "C.UTF-8",
        "OMP_NUM_THREADS": str(max(1, threads)),
        "OPENBLAS_NUM_THREADS": str(max(1, threads)),
        "MKL_NUM_THREADS": str(max(1, threads)),
        "PYTHONNOUSERSITE": "1",
    }


def _apply_linux_child_hardening() -> None:
    """Apply PR_SET_NO_NEW_PRIVS and disable core dumps inside forked plugin child processes."""
    try:
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    except (OSError, ValueError):
        pass
    if sys.platform.startswith("linux"):
        try:
            libc = ctypes.CDLL("libc.so.6", use_errno=True)
            libc.prctl(_PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)
        except Exception:
            pass


def build_container_command(
    *,
    runtime_exe: str,
    manifest: PluginManifest,
    inner_argv: list[str],
    path_inputs: dict[str, list[Path]],
    out_dir: Path,
    plugin_dir: Path,
    max_threads: int,
) -> list[str]:
    """Wrap inner_argv inside a hardened Apptainer, Singularity, Podman, or Docker sandbox."""
    image = manifest.runtime.container_image
    if not image:
        raise RuntimeError(f"Container plugin '{manifest.id}' has no container_image configured")

    runtime_name = Path(runtime_exe).name.lower()
    threads = min(manifest.resources.default_threads, max_threads)
    mem_gb = manifest.resources.default_memory_gb

    # Map every input file strictly read-only into /inputs/<i>/<name> and out_dir into /output
    host_to_container: list[tuple[Path, str, bool]] = [(out_dir.resolve(), "/output", False)]
    idx = 0
    for paths in path_inputs.values():
        for hp in paths:
            rp = hp.resolve()
            cpath = f"/inputs/f{idx}_{rp.name}"
            host_to_container.append((rp, cpath, True))
            idx += 1

    # Mount plugin_dir read-only only if referenced in inner_argv
    pdir_res = plugin_dir.resolve()
    if any(str(pdir_res) in tok for tok in inner_argv):
        host_to_container.append((pdir_res, "/plugin", True))

    remapped_inner: list[str] = []
    for tok in inner_argv:
        updated = tok
        for host_p, cont_p, _ in host_to_container:
            updated = updated.replace(str(host_p), cont_p)
        remapped_inner.append(_safe_str(updated))

    if runtime_name in ("apptainer", "singularity"):
        cmd = [
            runtime_exe,
            "exec",
            "--containall",
            "--cleanenv",
            "--no-home",
            "--pwd",
            "/output",
        ]
        if not manifest.runtime.container_network:
            cmd.extend(["--net", "--network", "none"])
        for host_p, cont_p, readonly in host_to_container:
            mode = "ro" if readonly else "rw"
            cmd.extend(["--bind", f"{host_p}:{cont_p}:{mode}"])
        cmd.append(image)
        cmd.extend(remapped_inner)
        return cmd

    if runtime_name in ("podman", "docker"):
        uid = os.getuid()
        gid = os.getgid()
        cmd = [
            runtime_exe,
            "run",
            "--rm",
            "--init",
            "--read-only",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges:true",
            "--pids-limit=256",
            f"--memory={mem_gb}g",
            f"--cpus={threads}",
            f"--user={uid}:{gid}",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,size=512m",
            "--workdir",
            "/output",
        ]
        if not manifest.runtime.container_network:
            cmd.append("--network=none")
        for host_p, cont_p, readonly in host_to_container:
            mode = "ro" if readonly else "rw"
            cmd.extend(["--volume", f"{host_p}:{cont_p}:{mode}"])
        cmd.append(image)
        cmd.extend(remapped_inner)
        return cmd

    raise RuntimeError(f"Unsupported container runtime '{runtime_exe}'")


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
    """Runs Entropy plugin jobs asynchronously with strict isolation and live SSE streaming."""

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
        """Validate inputs & params strictly, create DB job record, and schedule async execution."""
        rec = self.pm.get_plugin(plugin_id)
        if not rec:
            raise KeyError(f"Unknown plugin '{plugin_id}'")
        manifest = rec.manifest
        if rec.health_status in ("invalid_license", "untrusted_blocked"):
            raise ValueError(rec.health_message)

        # Strictly validate parameters against JSON Schema (prevents enum/type/argv[0] injection)
        resolved_params = validate_params_against_schema(manifest.params_schema, params)

        # Resolve artifact IDs to canonical filesystem paths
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
                ap = Path(art["file_path"]).resolve()
                if art["storage_mode"] == "managed" and not is_path_within(ap, [self.config.projects_dir]):
                    raise ValueError(f"Artifact '{aid}' fails path containment check")
                resolved_paths.append(ap)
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
            loop.create_task(
                self._execute_job(
                    jid,
                    project_id,
                    manifest,
                    Path(rec.plugin_dir),
                    path_inputs,
                    resolved_params,
                    out_dir,
                    stdout_path,
                    stderr_path,
                )
            )
        except RuntimeError:
            pass
        return job

    def _terminate_proc_group(self, proc: subprocess.Popen[str]) -> None:
        """Send SIGTERM to the entire process group, escalating to SIGKILL after 3s."""
        try:
            pgid = os.getpgid(proc.pid)
            os.killpg(pgid, signal.SIGTERM)
        except ProcessLookupError:
            return

        def _force_kill() -> None:
            if proc.poll() is None:
                try:
                    os.killpg(pgid, signal.SIGKILL)
                except ProcessLookupError:
                    pass

        threading.Timer(3.0, _force_kill).start()

    def cancel(self, job_id: str) -> bool:
        """Cancel a running job and cleanly terminate its entire process group."""
        self._cancelled.add(job_id)
        proc = self._active_procs.get(job_id)
        if proc and proc.poll() is None:
            self._terminate_proc_group(proc)
            self.db.update_job(job_id, status="cancelled", finished_at=utc_now())
            self._emit(job_id, {"type": "status", "status": "cancelled"})
            return True
        job = self.db.get_job(job_id)
        if job and job["status"] in ("queued", "resolving_env"):
            self.db.update_job(job_id, status="cancelled", finished_at=utc_now())
            self._emit(job_id, {"type": "status", "status": "cancelled"})
            return True
        return False

    def _pin_executable(self, manifest: PluginManifest, argv: list[str], fallback_exe: str | None) -> tuple[list[str], Path | None]:
        """Ensure argv[0] is strictly allowlisted by the manifest and resolved safely."""
        if not argv:
            raise ValueError(f"Plugin '{manifest.id}' rendered an empty command")
        permitted = manifest.permitted_executables()
        exe_token = Path(argv[0]).name
        if permitted and exe_token not in permitted:
            raise PermissionError(
                f"Blocked disallowed executable '{argv[0]}' for plugin '{manifest.id}' (allowed: {sorted(permitted)})"
            )
        resolved = self.pm.resolve_env_executable(manifest, exe_token)
        if resolved:
            argv[0] = str(resolved)
            env_bin = resolved.parent if is_path_within(resolved, [self.config.envs_dir]) else None
            return argv, env_bin
        if fallback_exe and Path(fallback_exe).name in permitted:
            argv[0] = fallback_exe
            fb_p = Path(fallback_exe)
            env_bin = fb_p.parent if is_path_within(fb_p, [self.config.envs_dir]) else None
            return argv, env_bin
        raise RuntimeError(f"Allowed executable '{exe_token}' could not be resolved for plugin '{manifest.id}'")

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

            rec = self.pm.get_plugin(manifest.id)
            ctx = AdapterContext(config=self.config, plugin_dir=plugin_dir, manifest=manifest)

            try:
                adapter = self.pm.load_adapter(manifest.id)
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

                    job_tmp_dir = self.config.projects_dir / project_id / "tmp" / f"job_{job_id}"
                    job_tmp_dir.mkdir(parents=True, exist_ok=True)
                    env_bin_dir: Path | None = None

                    if manifest.runtime.backend == "container":
                        if not rec.resolved_executable:
                            raise RuntimeError("No isolated container runtime available")
                        argv = build_container_command(
                            runtime_exe=rec.resolved_executable,
                            manifest=manifest,
                            inner_argv=argv,
                            path_inputs=path_inputs,
                            out_dir=out_dir,
                            plugin_dir=plugin_dir,
                            max_threads=self.config.max_threads,
                        )
                        env_snap = f"container:{Path(rec.resolved_executable).name}:{manifest.runtime.container_image}"
                    else:
                        argv, env_bin_dir = self._pin_executable(manifest, argv, rec.resolved_executable)
                        env_snap = f"{manifest.runtime.backend}:{manifest.runtime.env_group or 'host'}"

                    safe_env = build_sanitized_env(
                        env_bin_dir=env_bin_dir,
                        job_tmp_dir=job_tmp_dir,
                        threads=min(manifest.resources.default_threads, self.config.max_threads),
                    )
                    cmd_str = shlex.join(str(a) for a in argv)
                    self.db.update_job(job_id, argv=argv, env_snapshot=env_snap)
                    self._emit(job_id, {"type": "command", "argv": argv, "command_str": cmd_str, "env": env_snap})
                    rc = await asyncio.to_thread(
                        self._run_subprocess_sync, job_id, argv, out_dir, stdout_path, stderr_path, safe_env
                    )
                    if job_id in self._cancelled:
                        return
                    if rc != 0:
                        err_tail = (
                            stdout_path.read_text(encoding="utf-8", errors="replace")[-1000:]
                            if stdout_path.exists()
                            else ""
                        )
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
        self,
        job_id: str,
        argv: list[str],
        cwd: Path,
        stdout_path: Path,
        stderr_path: Path,
        env: dict[str, str],
    ) -> int:
        timed_out = False
        with stdout_path.open("w", encoding="utf-8") as fout, stderr_path.open("w", encoding="utf-8") as ferr:
            proc = subprocess.Popen(
                argv,
                cwd=str(cwd),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                env=env,
                shell=False,
                start_new_session=True,
                preexec_fn=_apply_linux_child_hardening,
            )
            self._active_procs[job_id] = proc

            def _on_timeout() -> None:
                nonlocal timed_out
                if proc.poll() is None:
                    timed_out = True
                    self._terminate_proc_group(proc)

            timer = threading.Timer(self.config.job_timeout_seconds, _on_timeout)
            timer.daemon = True
            timer.start()
            try:
                assert proc.stdout is not None
                for line in proc.stdout:
                    fout.write(line)
                    fout.flush()
                    self._emit_threadsafe(job_id, {"type": "log", "stream": "stdout", "line": line.rstrip("\n")})
                    if job_id in self._cancelled:
                        break
                proc.wait()
            finally:
                timer.cancel()
            if timed_out:
                ferr.write(f"Job exceeded timeout of {self.config.job_timeout_seconds}s and was terminated.\n")
                return 124
            ferr.write("")
            return proc.returncode

    def _register_outputs(
        self, job_id: str, project_id: str, manifest: PluginManifest, out_dir: Path
    ) -> None:
        out_root = out_dir.resolve()
        for out_spec in manifest.outputs:
            matches = sorted(out_root.glob(out_spec.glob))
            safe_matches: list[Path] = []
            for path in matches:
                # Reject symlinks and any path escaping out_dir (prevents host file exfiltration)
                if path.is_symlink():
                    continue
                resolved = path.resolve()
                if not is_path_within(resolved, [out_root]) or not resolved.is_file():
                    continue
                safe_matches.append(resolved)

            if out_spec.required and not safe_matches:
                raise RuntimeError(
                    f"Required output '{out_spec.name}' matching '{out_spec.glob}' was not produced"
                )
            for path in safe_matches:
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
