"""Entropy FastAPI server: REST API, SSE job stream, public data pulls, and static UI host."""

from __future__ import annotations

import hmac
import json
import mimetypes
import os
import shutil
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__
from .config import (
    AppConfig,
    detect_host_backends,
    is_path_within,
    is_sensitive_host_path,
    sanitize_filename,
)
from .db import Database
from .parsers.sanger import parse_ab1
from .parsers.sequences import (
    detect_artifact_format,
    export_genbank,
    export_gff3,
    parse_sequence_file,
    parse_structure_file,
)
from .parsers.tables import parse_deg_table, parse_msa_file, parse_table_file
from .plugins.manager import PluginManager
from .plugins.runner import JobRunner
from .public_data import fetch_public_record, search_public_db
from .seed import DEMO_PROJECT_NAME, ensure_demo_project


class ProjectCreate(BaseModel):
    name: str
    description: str = ""


class FolderCreate(BaseModel):
    name: str
    parent_id: str | None = None


class LinkArtifactRequest(BaseModel):
    file_path: str
    name: str | None = None
    folder_id: str | None = None
    seq_tech: str | None = None


class TextArtifactCreate(BaseModel):
    name: str
    content: str
    folder_name: str | None = None
    artifact_type: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class AnnotationEditRequest(BaseModel):
    op_type: str = Field(pattern="^(add|update|delete)$")
    feature_patch: dict[str, Any]


class JobSubmitRequest(BaseModel):
    plugin_id: str
    inputs: dict[str, list[str]] = Field(default_factory=dict)
    params: dict[str, Any] = Field(default_factory=dict)


class ViewerLaunchRequest(BaseModel):
    plugin_id: str
    artifact_ids: list[str]


class PublicFetchRequest(BaseModel):
    project_id: str
    source: str
    accession: str
    fmt: str = "fasta"
    folder_id: str | None = None


def create_app(config: AppConfig | None = None) -> FastAPI:
    cfg = config or AppConfig()
    db_path = cfg.data_dir / "workbench.sqlite"
    db = Database(db_path)
    pm = PluginManager(cfg)
    runner = JobRunner(cfg, db, pm)
    ensure_demo_project(cfg, db)

    app = FastAPI(title="Entropy API", version=__version__)
    app.state.config = cfg
    app.state.db = db
    app.state.pm = pm
    app.state.runner = runner

    _ALLOWED_HOSTS = {"127.0.0.1", "localhost", "::1", "testserver"}

    def _host_hostname(host_header: str) -> str:
        h = host_header.strip().lower()
        if not h:
            return ""
        if h.startswith("["):
            end = h.find("]")
            return h[1:end] if end != -1 else h
        return h.split(":", 1)[0]

    def _is_authenticated(request: Request) -> bool:
        if not cfg.require_auth:
            return True
        path = request.url.path
        candidate = request.headers.get("X-Entropy-Token") or request.cookies.get("entropy_token")
        # Restrict query-string token strictly to SSE streams (EventSource cannot set custom headers)
        if not candidate and path.startswith("/api/v1/jobs/") and path.endswith("/events"):
            candidate = request.query_params.get("token")
        if not candidate:
            return False
        return hmac.compare_digest(candidate, cfg.session_token)

    @app.middleware("http")
    async def security_and_auth_middleware(request: Request, call_next: Any) -> Any:
        # 1. Anti-DNS-rebinding: reject non-loopback Host headers
        host_hdr = request.headers.get("host", "")
        if host_hdr and _host_hostname(host_hdr) not in _ALLOWED_HOSTS:
            return JSONResponse(status_code=403, content={"detail": "Rejected non-loopback Host header"})

        path = request.url.path
        method = request.method.upper()

        # 2. CSRF / Fetch-Metadata guard on state-changing API requests
        if path.startswith("/api/") and method not in ("GET", "HEAD", "OPTIONS"):
            sec_site = request.headers.get("sec-fetch-site", "").lower()
            if sec_site == "cross-site":
                return JSONResponse(status_code=403, content={"detail": "Rejected cross-site API request"})
            origin = request.headers.get("origin", "")
            if origin:
                orig_host = (urlparse(origin).hostname or "").lower()
                if orig_host not in _ALLOWED_HOSTS:
                    return JSONResponse(status_code=403, content={"detail": "Rejected untrusted Origin header"})

        # 3. Constant-time session authentication
        if cfg.require_auth and path.startswith("/api/") and path != "/api/v1/health":
            if not _is_authenticated(request):
                return JSONResponse(status_code=401, content={"detail": "Invalid or missing session token"})

        response = await call_next(request)

        # 4. Baseline security headers on every response
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        if "sandbox" not in response.headers.get("Content-Security-Policy", ""):
            response.headers.setdefault("X-Frame-Options", "DENY")
        return response

    # ── System & Health ───────────────────────────────────────────────────
    @app.get("/api/v1/health")
    def health(request: Request) -> dict[str, Any]:
        base: dict[str, Any] = {
            "status": "ok",
            "version": __version__,
            "auth_required": cfg.require_auth,
            "foss_strict": not cfg.allow_non_foss,
            "plugin_count": len(pm.list_plugins()),
        }
        # Only expose host paths & backend details to authenticated callers
        if _is_authenticated(request):
            base["backends"] = detect_host_backends()
            base["data_dir"] = str(cfg.data_dir)
        return base

    # ── Projects & Folders ────────────────────────────────────────────────
    @app.get("/api/v1/projects")
    def list_projects() -> list[dict[str, Any]]:
        out = []
        for p in db.list_projects():
            p["is_demo"] = p["name"] == DEMO_PROJECT_NAME
            out.append(p)
        return out

    @app.post("/api/v1/projects")
    def create_project(body: ProjectCreate) -> dict[str, Any]:
        name = body.name.strip()[:120] or "Untitled Project"
        if name == DEMO_PROJECT_NAME:
            raise HTTPException(400, f"'{DEMO_PROJECT_NAME}' is reserved for the built-in demo workspace")
        proj = db.create_project(name, body.description.strip()[:500])
        (cfg.projects_dir / proj["id"] / "artifacts").mkdir(parents=True, exist_ok=True)
        (cfg.projects_dir / proj["id"] / "logs").mkdir(parents=True, exist_ok=True)
        proj["is_demo"] = False
        return proj

    @app.delete("/api/v1/projects/{pid}")
    def delete_project(pid: str) -> dict[str, Any]:
        proj = db.get_project(pid)
        if not proj:
            raise HTTPException(404, "Project not found")
        if proj["name"] == DEMO_PROJECT_NAME:
            raise HTTPException(400, "Cannot delete the built-in Demo Lab Project")
        db.delete_project(pid)
        proj_dir = (cfg.projects_dir / pid).resolve()
        if proj_dir.exists() and is_path_within(proj_dir, [cfg.projects_dir]):
            shutil.rmtree(proj_dir, ignore_errors=True)
        return {"deleted": True, "id": pid}

    @app.get("/api/v1/projects/{pid}/tree")
    def get_project_tree(pid: str) -> dict[str, Any]:
        proj = db.get_project(pid)
        if not proj:
            raise HTTPException(404, "Project not found")
        return {
            "project": proj,
            "folders": db.list_folders(pid),
            "artifacts": db.list_artifacts(pid),
        }

    @app.post("/api/v1/projects/{pid}/folders")
    def create_folder(pid: str, body: FolderCreate) -> dict[str, Any]:
        if not db.get_project(pid):
            raise HTTPException(404, "Project not found")
        return db.create_folder(pid, body.name.strip() or "New Folder", body.parent_id)

    # ── Artifacts ─────────────────────────────────────────────────────────
    @app.post("/api/v1/projects/{pid}/artifacts/import")
    async def import_artifact(
        pid: str,
        file: UploadFile = File(...),
        folder_id: str | None = Form(None),
        seq_tech: str | None = Form(None),
    ) -> dict[str, Any]:
        if not db.get_project(pid):
            raise HTTPException(404, "Project not found")
        safe_name = sanitize_filename(file.filename or "upload.bin", fallback="upload.bin")
        art_dir = (cfg.projects_dir / pid / "artifacts").resolve()
        art_dir.mkdir(parents=True, exist_ok=True)
        dest = art_dir / safe_name
        counter = 1
        while dest.exists():
            dest = art_dir / f"{dest.stem}_{counter}{dest.suffix}"
            counter += 1
        if not is_path_within(dest, [art_dir]):
            raise HTTPException(400, "Invalid destination filename")

        written = 0
        try:
            with dest.open("wb") as fh:
                while True:
                    chunk = file.file.read(1024 * 1024)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > cfg.max_upload_bytes:
                        raise HTTPException(413, f"Upload exceeds maximum size ({cfg.max_upload_bytes // (1024 * 1024)} MiB)")
                    fh.write(chunk)
        except Exception:
            dest.unlink(missing_ok=True)
            raise

        art_type, hint, default_tech = detect_artifact_format(dest.name)
        return db.create_artifact(
            project_id=pid,
            folder_id=folder_id or None,
            name=dest.name,
            artifact_type=art_type,
            seq_tech=seq_tech or default_tech,
            file_path=dest,
            viewer_hint=hint,
            storage_mode="managed",
        )

    @app.post("/api/v1/projects/{pid}/artifacts/link")
    def link_artifact(pid: str, body: LinkArtifactRequest) -> dict[str, Any]:
        if not db.get_project(pid):
            raise HTTPException(404, "Project not found")
        if not cfg.link_allowed_roots:
            raise HTTPException(
                403,
                "Linking external host files is disabled by default. Set ENTROPY_LINK_ROOTS=/path/to/data to allowlist directories.",
            )
        p = Path(body.file_path).expanduser().resolve()
        if is_sensitive_host_path(p) or not is_path_within(p, cfg.link_allowed_roots):
            raise HTTPException(403, "Path is outside ENTROPY_LINK_ROOTS allowlist or targets a protected directory")
        if not p.exists() or not p.is_file():
            raise HTTPException(404, f"File not found: {p.name}")
        art_type, hint, default_tech = detect_artifact_format(p.name)
        return db.create_artifact(
            project_id=pid,
            folder_id=body.folder_id,
            name=sanitize_filename(body.name or p.name, fallback=p.name),
            artifact_type=art_type,
            seq_tech=body.seq_tech or default_tech,
            file_path=p,
            viewer_hint=hint,
            storage_mode="linked",
            compute_hash=False,
        )

    def _get_safe_artifact(pid: str, aid: str) -> tuple[dict[str, Any], Path]:
        art = db.get_artifact(aid)
        if not art or art["project_id"] != pid:
            raise HTTPException(404, "Artifact not found")
        p = Path(art["file_path"]).resolve()
        if not p.exists() or not p.is_file():
            raise HTTPException(404, "Underlying file missing on disk")
        if art["storage_mode"] == "managed":
            if not is_path_within(p, [cfg.projects_dir]):
                raise HTTPException(403, "Path containment violation")
        else:
            if is_sensitive_host_path(p) or (cfg.link_allowed_roots and not is_path_within(p, cfg.link_allowed_roots)):
                raise HTTPException(403, "Linked artifact violates path boundary")
        return art, p

    @app.delete("/api/v1/projects/{pid}/artifacts/{aid}")
    def delete_artifact(pid: str, aid: str) -> dict[str, Any]:
        art = db.get_artifact(aid)
        if not art or art["project_id"] != pid:
            raise HTTPException(404, "Artifact not found")
        db.delete_artifact(aid)
        return {"deleted": True, "id": aid}

    @app.post("/api/v1/projects/{pid}/artifacts/text")
    def create_text_artifact(pid: str, body: TextArtifactCreate) -> dict[str, Any]:
        if not db.get_project(pid):
            raise HTTPException(404, "Project not found")
        raw_bytes = body.content.encode("utf-8")
        if len(raw_bytes) > cfg.max_text_artifact_bytes:
            raise HTTPException(413, "Text artifact exceeds size limit")
        safe_name = sanitize_filename(body.name, fallback="table.tsv")
        art_dir = (cfg.projects_dir / pid / "artifacts").resolve()
        art_dir.mkdir(parents=True, exist_ok=True)
        dest = art_dir / safe_name
        counter = 1
        while dest.exists():
            dest = art_dir / f"{dest.stem}_{counter}{dest.suffix}"
            counter += 1
        if not is_path_within(dest, [art_dir]):
            raise HTTPException(400, "Invalid artifact filename")
        dest.write_bytes(raw_bytes)
        folder_id = None
        if body.folder_name:
            existing = [f for f in db.list_folders(pid) if f["name"] == body.folder_name]
            folder_id = existing[0]["id"] if existing else db.create_folder(pid, body.folder_name)["id"]
        detected_type, hint, tech = detect_artifact_format(dest.name)
        return db.create_artifact(
            project_id=pid,
            folder_id=folder_id,
            name=dest.name,
            artifact_type=body.artifact_type or detected_type,
            seq_tech=tech,
            file_path=dest,
            viewer_hint=hint,
            storage_mode="managed",
            metadata=body.metadata,
        )

    def _find_companion_index(p: Path) -> Path | None:
        parent = p.parent.resolve()
        for suffix in (".bai", ".crai", ".tbi", ".csi", ".fai"):
            for cand in (Path(f"{p}{suffix}"), p.with_suffix(suffix)):
                if cand.exists() and not cand.is_symlink() and cand.is_file() and is_path_within(cand, [parent]):
                    return cand.resolve()
        return None

    @app.get("/api/v1/projects/{pid}/artifacts/{aid}/data")
    def download_artifact_data(
        pid: str, aid: str, download: bool = Query(False)
    ) -> FileResponse:
        art, p = _get_safe_artifact(pid, aid)
        media_type, _ = mimetypes.guess_type(p.name)
        headers: dict[str, str] = {"Accept-Ranges": "bytes"}
        disposition = "attachment"
        if art["artifact_type"] == "html_report":
            media_type = "text/html; charset=utf-8"
            disposition = "attachment" if download else "inline"
            # Prevent inline report HTML from accessing parent session cookies/DOM or exfiltrating over network
            headers["Content-Security-Policy"] = (
                "sandbox allow-scripts; default-src 'none'; connect-src 'none'; "
                "img-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'"
            )
        return FileResponse(
            p,
            media_type=media_type or "application/octet-stream",
            filename=art["name"],
            content_disposition_type=disposition,
            headers=headers,
        )

    @app.get("/api/v1/projects/{pid}/artifacts/{aid}/index")
    def download_artifact_index(pid: str, aid: str) -> FileResponse:
        _, p = _get_safe_artifact(pid, aid)
        idx = _find_companion_index(p)
        if not idx:
            raise HTTPException(404, "No companion index (.bai/.crai/.tbi/.fai) found")
        return FileResponse(idx, media_type="application/octet-stream", filename=idx.name, headers={"Accept-Ranges": "bytes"})

    @app.get("/api/v1/projects/{pid}/artifacts/{aid}/view")
    def view_artifact_structured(pid: str, aid: str) -> dict[str, Any]:
        art, p = _get_safe_artifact(pid, aid)
        hint = art["viewer_hint"]
        if hint == "sequence":
            edits = db.list_annotation_edits(aid)
            payload = parse_sequence_file(p, edits=edits)
            return {"kind": "sequence", "artifact": art, "data": payload, "edit_count": len(edits)}
        if hint == "sanger_trace":
            try:
                payload = parse_ab1(p)
            except Exception as exc:
                raise HTTPException(422, f"Unable to parse Sanger trace: {exc}") from exc
            return {"kind": "sanger_trace", "artifact": art, "data": payload}
        if hint == "msa":
            return {"kind": "msa", "artifact": art, "data": parse_msa_file(p)}
        if hint == "phylotree":
            nwk = p.read_text(encoding="utf-8", errors="replace").strip()
            return {"kind": "phylotree", "artifact": art, "data": {"newick": nwk}}
        if hint == "de_dashboard":
            return {"kind": "de_dashboard", "artifact": art, "data": parse_deg_table(p)}
        if hint == "structure_3d":
            return {"kind": "structure_3d", "artifact": art, "data": parse_structure_file(p)}
        if hint == "igv":
            idx = _find_companion_index(p)
            refs = [
                {
                    "id": a["id"],
                    "name": a["name"],
                    "data_url": f"/api/v1/projects/{pid}/artifacts/{a['id']}/data",
                    "has_index": _find_companion_index(Path(a["file_path"])) is not None,
                    "index_url": f"/api/v1/projects/{pid}/artifacts/{a['id']}/index",
                }
                for a in db.list_artifacts(pid)
                if a["artifact_type"] == "fasta"
            ]
            return {
                "kind": "igv",
                "artifact": art,
                "data": {
                    "format": art["artifact_type"],
                    "data_url": f"/api/v1/projects/{pid}/artifacts/{aid}/data",
                    "has_index": idx is not None,
                    "index_url": f"/api/v1/projects/{pid}/artifacts/{aid}/index" if idx else None,
                    "references": refs,
                },
            }
        if hint == "html_report":
            max_inline_bytes = 5 * 1024 * 1024
            raw_html = (
                p.read_text(encoding="utf-8", errors="replace")
                if p.stat().st_size <= max_inline_bytes
                else None
            )
            return {
                "kind": "html_report",
                "artifact": art,
                "data": {
                    "url": f"/api/v1/projects/{pid}/artifacts/{aid}/data",
                    "download_url": f"/api/v1/projects/{pid}/artifacts/{aid}/data?download=1",
                    "html": raw_html,
                },
            }
        if hint == "table":
            return {"kind": "table", "artifact": art, "data": parse_table_file(p)}
        return {"kind": "raw", "artifact": art, "data": {"size_bytes": art["size_bytes"], "path": art["file_path"]}}

    @app.get("/api/v1/projects/{pid}/artifacts/{aid}/lineage")
    def artifact_lineage(pid: str, aid: str) -> dict[str, Any]:
        _get_safe_artifact(pid, aid)
        return db.get_artifact_lineage(aid)

    # ── Annotations (Non-Destructive Patch Log + Export) ──────────────────
    @app.post("/api/v1/projects/{pid}/artifacts/{aid}/annotations")
    def add_annotation_edit(pid: str, aid: str, body: AnnotationEditRequest) -> dict[str, Any]:
        art, p = _get_safe_artifact(pid, aid)
        edit = db.append_annotation_edit(aid, body.op_type, body.feature_patch)
        edits = db.list_annotation_edits(aid)
        rec = parse_sequence_file(p, edits=edits)
        return {"edit": edit, "features": rec["features"]}

    @app.get("/api/v1/projects/{pid}/artifacts/{aid}/export")
    def export_annotated_sequence(
        pid: str, aid: str, fmt: str = Query("gff3", pattern="^(gff3|genbank)$")
    ) -> PlainTextResponse:
        art, p = _get_safe_artifact(pid, aid)
        edits = db.list_annotation_edits(aid)
        rec = parse_sequence_file(p, edits=edits)
        if fmt == "genbank":
            content = export_genbank(rec)
            fname = f"{Path(art['name']).stem}.annotated.gbk"
        else:
            content = export_gff3(rec)
            fname = f"{Path(art['name']).stem}.gff3"
        return PlainTextResponse(
            content,
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )

    # ── Plugins ───────────────────────────────────────────────────────────
    @app.get("/api/v1/plugins")
    def list_plugins(category: str | None = None, seq_tech: str | None = None) -> list[dict[str, Any]]:
        return [r.model_dump() for r in pm.list_plugins(category=category, seq_tech=seq_tech)]

    @app.post("/api/v1/plugins/refresh")
    def refresh_plugins() -> dict[str, Any]:
        pm.refresh()
        return {"count": len(pm.list_plugins())}

    @app.post("/api/v1/plugins/{plugin_id}/env/setup")
    def setup_plugin_env(plugin_id: str) -> dict[str, Any]:
        try:
            return pm.provision_env(plugin_id)
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc

    # ── Jobs & SSE Streaming ──────────────────────────────────────────────
    @app.get("/api/v1/jobs")
    def list_jobs(project_id: str | None = None) -> list[dict[str, Any]]:
        return db.list_jobs(project_id=project_id)

    @app.get("/api/v1/jobs/{jid}")
    def get_job(jid: str) -> dict[str, Any]:
        job = db.get_job(jid)
        if not job:
            raise HTTPException(404, "Job not found")
        return job

    @app.get("/api/v1/jobs/{jid}/logs")
    def get_job_logs(jid: str) -> dict[str, Any]:
        job = db.get_job(jid)
        if not job:
            raise HTTPException(404, "Job not found")
        stdout_p = Path(job["stdout_path"]) if job.get("stdout_path") else None
        stderr_p = Path(job["stderr_path"]) if job.get("stderr_path") else None
        stdout = stdout_p.read_text(encoding="utf-8", errors="replace")[-100_000:] if (stdout_p and stdout_p.exists()) else ""
        stderr = stderr_p.read_text(encoding="utf-8", errors="replace")[-50_000:] if (stderr_p and stderr_p.exists()) else ""
        return {
            "job_id": job["id"],
            "plugin_id": job["plugin_id"],
            "plugin_version": job["plugin_version"],
            "status": job["status"],
            "argv": job.get("argv") or [],
            "command_str": job.get("command_str") or "",
            "env_snapshot": job.get("env_snapshot") or "",
            "resolved_params": job.get("resolved_params") or {},
            "stdout": stdout,
            "stderr": stderr,
            "error_message": job.get("error_message") or "",
            "started_at": job.get("started_at"),
            "finished_at": job.get("finished_at"),
        }

    @app.post("/api/v1/projects/{pid}/jobs")
    async def submit_job(pid: str, body: JobSubmitRequest) -> dict[str, Any]:
        if not db.get_project(pid):
            raise HTTPException(404, "Project not found")
        try:
            return runner.submit(
                project_id=pid,
                plugin_id=body.plugin_id,
                input_map=body.inputs,
                params=body.params,
            )
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.get("/api/v1/jobs/{jid}/events")
    async def stream_job_events(jid: str) -> StreamingResponse:
        if not db.get_job(jid):
            raise HTTPException(404, "Job not found")

        async def event_gen() -> Any:
            async for ev in runner.subscribe(jid):
                yield f"data: {json.dumps(ev)}\n\n"

        return StreamingResponse(event_gen(), media_type="text/event-stream")

    @app.post("/api/v1/jobs/{jid}/cancel")
    def cancel_job(jid: str) -> dict[str, Any]:
        ok = runner.cancel(jid)
        return {"cancelled": ok, "job_id": jid}

    @app.post("/api/v1/viewers/launch")
    def launch_viewer(body: ViewerLaunchRequest) -> dict[str, Any]:
        paths: list[Path] = []
        for aid in body.artifact_ids:
            art = db.get_artifact(aid)
            if not art:
                raise HTTPException(404, f"Artifact '{aid}' not found")
            paths.append(Path(art["file_path"]).resolve())
        try:
            return pm.launch_external_gui(body.plugin_id, paths)
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(400, str(exc)) from exc

    # ── Public Database Search & Fetch ────────────────────────────────────
    @app.get("/api/v1/public/search")
    async def api_public_search(
        source: str = Query(..., description="ncbi_nuccore|ncbi_protein|ncbi_gene|ncbi_geo|ncbi_genomes|uniprot|ena"),
        q: str = Query(..., min_length=1),
        limit: int = Query(15, ge=1, le=50),
    ) -> dict[str, Any]:
        try:
            hits = await search_public_db(source, q, limit=limit)
            return {"source": source, "query": q, "results": hits}
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, f"Upstream database query failed: {exc}") from exc

    @app.post("/api/v1/public/fetch")
    async def api_public_fetch(body: PublicFetchRequest) -> dict[str, Any]:
        if not db.get_project(body.project_id):
            raise HTTPException(404, "Project not found")
        try:
            filename, content, art_type, viewer_hint, url = await fetch_public_record(
                body.source, body.accession, fmt=body.fmt
            )
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(502, f"Upstream download failed: {exc}") from exc

        art_dir = cfg.projects_dir / body.project_id / "artifacts"
        art_dir.mkdir(parents=True, exist_ok=True)
        dest = art_dir / filename
        dest.write_bytes(content)
        folder_id = body.folder_id
        if not folder_id:
            existing = [f for f in db.list_folders(body.project_id) if f["name"] == "Public Data"]
            folder_id = existing[0]["id"] if existing else db.create_folder(body.project_id, "Public Data")["id"]

        art = db.create_artifact(
            project_id=body.project_id,
            folder_id=folder_id,
            name=filename,
            artifact_type=art_type,
            seq_tech="any",
            file_path=dest,
            viewer_hint=viewer_hint,
            storage_mode="managed",
            metadata={"source_db": body.source, "accession": body.accession, "source_url": url},
        )
        return {"artifact": art}

    # ── Built Frontend Static Serving ─────────────────────────────────────
    if cfg.frontend_dist_dir.exists():
        assets_dir = cfg.frontend_dist_dir / "assets"
        if assets_dir.exists():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

        @app.get("/{full_path:path}")
        def serve_spa(full_path: str) -> Any:
            if full_path.startswith("api/"):
                raise HTTPException(404, "API route not found")
            if full_path:
                candidate = (cfg.frontend_dist_dir / full_path).resolve()
                if is_path_within(candidate, [cfg.frontend_dist_dir]) and candidate.exists() and candidate.is_file():
                    return FileResponse(candidate)
            index_html = cfg.frontend_dist_dir / "index.html"
            if index_html.exists():
                resp = HTMLResponse(index_html.read_text(encoding="utf-8"))
                if cfg.require_auth:
                    resp.set_cookie("entropy_token", cfg.session_token, httponly=True, samesite="strict")
                return resp
            return HTMLResponse("<h1>Entropy frontend not built yet. Run <code>npm run build</code> in frontend/.</h1>")
    else:
        @app.get("/")
        def root_placeholder() -> dict[str, Any]:
            return {"app": "Entropy API", "version": __version__, "docs": "/docs"}

    return app


app = create_app() if os.environ.get("ENTROPY_SKIP_DEFAULT_APP") != "1" else None  # type: ignore[assignment]
