"""SQLite persistence layer for projects, folders, artifacts, annotations, and provenance DAG."""

from __future__ import annotations

import hashlib
import json
import shlex
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

SCHEMA_SQL = """
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS artifacts (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    artifact_type TEXT NOT NULL,
    seq_tech TEXT NOT NULL DEFAULT 'any',
    storage_mode TEXT NOT NULL DEFAULT 'managed',
    file_path TEXT NOT NULL,
    sha256 TEXT NOT NULL DEFAULT '',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    viewer_hint TEXT NOT NULL DEFAULT 'none',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS annotation_edits (
    id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    op_type TEXT NOT NULL,
    feature_patch TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT 'local-user',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    plugin_id TEXT NOT NULL,
    plugin_version TEXT NOT NULL,
    status TEXT NOT NULL,
    resolved_params TEXT NOT NULL DEFAULT '{}',
    argv_json TEXT NOT NULL DEFAULT '[]',
    env_snapshot TEXT NOT NULL DEFAULT '',
    metrics_json TEXT NOT NULL DEFAULT '{}',
    error_message TEXT NOT NULL DEFAULT '',
    stdout_path TEXT NOT NULL DEFAULT '',
    stderr_path TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS job_inputs (
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    input_name TEXT NOT NULL,
    PRIMARY KEY (job_id, artifact_id, input_name)
);

CREATE TABLE IF NOT EXISTS job_outputs (
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
    output_name TEXT NOT NULL,
    PRIMARY KEY (job_id, artifact_id, output_name)
);

CREATE INDEX IF NOT EXISTS idx_artifacts_project ON artifacts(project_id);
CREATE INDEX IF NOT EXISTS idx_folders_project ON folders(project_id);
CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs(project_id);
CREATE INDEX IF NOT EXISTS idx_annotation_artifact ON annotation_edits(artifact_id);
"""


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return uuid.uuid4().hex[:12]


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


class Database:
    """Thin SQLite wrapper storing Entropy projects and provenance DAG."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as conn:
            conn.executescript(SCHEMA_SQL)

    @contextmanager
    def connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    # ── Projects & Folders ────────────────────────────────────────────────
    def list_projects(self) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute("SELECT * FROM projects ORDER BY created_at DESC").fetchall()
            return [dict(r) for r in rows]

    def get_project(self, project_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
            return dict(row) if row else None

    def create_project(self, name: str, description: str = "") -> dict[str, Any]:
        pid = new_id()
        ts = utc_now()
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO projects (id, name, description, created_at) VALUES (?, ?, ?, ?)",
                (pid, name, description, ts),
            )
        return {"id": pid, "name": name, "description": description, "created_at": ts}

    def delete_project(self, project_id: str) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
            return cur.rowcount > 0

    def create_folder(
        self, project_id: str, name: str, parent_id: str | None = None
    ) -> dict[str, Any]:
        fid = new_id()
        ts = utc_now()
        with self.connect() as conn:
            conn.execute(
                "INSERT INTO folders (id, project_id, parent_id, name, created_at) VALUES (?, ?, ?, ?, ?)",
                (fid, project_id, parent_id, name, ts),
            )
        return {
            "id": fid,
            "project_id": project_id,
            "parent_id": parent_id,
            "name": name,
            "created_at": ts,
        }

    def list_folders(self, project_id: str) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM folders WHERE project_id = ? ORDER BY name ASC", (project_id,)
            ).fetchall()
            return [dict(r) for r in rows]

    # ── Artifacts ─────────────────────────────────────────────────────────
    def _decode_artifact(self, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["metadata"] = json.loads(d.pop("metadata_json") or "{}")
        return d

    def list_artifacts(self, project_id: str) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM artifacts WHERE project_id = ? ORDER BY created_at DESC",
                (project_id,),
            ).fetchall()
            return [self._decode_artifact(r) for r in rows]

    def get_artifact(self, artifact_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM artifacts WHERE id = ?", (artifact_id,)).fetchone()
            return self._decode_artifact(row) if row else None

    def create_artifact(
        self,
        *,
        project_id: str,
        name: str,
        artifact_type: str,
        file_path: Path,
        folder_id: str | None = None,
        seq_tech: str = "any",
        storage_mode: str = "managed",
        viewer_hint: str = "none",
        metadata: dict[str, Any] | None = None,
        compute_hash: bool = True,
    ) -> dict[str, Any]:
        aid = new_id()
        ts = utc_now()
        size = file_path.stat().st_size if file_path.exists() else 0
        digest = sha256_file(file_path) if (compute_hash and file_path.exists() and size < 256 * 1024 * 1024) else ""
        meta = metadata or {}
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO artifacts (
                    id, project_id, folder_id, name, artifact_type, seq_tech,
                    storage_mode, file_path, sha256, size_bytes, viewer_hint,
                    metadata_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    aid,
                    project_id,
                    folder_id,
                    name,
                    artifact_type,
                    seq_tech,
                    storage_mode,
                    str(file_path.resolve()),
                    digest,
                    size,
                    viewer_hint,
                    json.dumps(meta),
                    ts,
                ),
            )
        return {
            "id": aid,
            "project_id": project_id,
            "folder_id": folder_id,
            "name": name,
            "artifact_type": artifact_type,
            "seq_tech": seq_tech,
            "storage_mode": storage_mode,
            "file_path": str(file_path.resolve()),
            "sha256": digest,
            "size_bytes": size,
            "viewer_hint": viewer_hint,
            "metadata": meta,
            "created_at": ts,
        }

    def delete_artifact(self, artifact_id: str) -> bool:
        with self.connect() as conn:
            cur = conn.execute("DELETE FROM artifacts WHERE id = ?", (artifact_id,))
            return cur.rowcount > 0

    def update_artifact_metadata(self, artifact_id: str, metadata: dict[str, Any]) -> None:
        with self.connect() as conn:
            conn.execute(
                "UPDATE artifacts SET metadata_json = ? WHERE id = ?",
                (json.dumps(metadata), artifact_id),
            )

    # ── Annotations ───────────────────────────────────────────────────────
    def list_annotation_edits(self, artifact_id: str) -> list[dict[str, Any]]:
        with self.connect() as conn:
            rows = conn.execute(
                "SELECT * FROM annotation_edits WHERE artifact_id = ? ORDER BY revision ASC",
                (artifact_id,),
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["feature_patch"] = json.loads(d["feature_patch"])
                out.append(d)
            return out

    def append_annotation_edit(
        self,
        artifact_id: str,
        op_type: str,
        feature_patch: dict[str, Any],
        author: str = "local-user",
    ) -> dict[str, Any]:
        eid = new_id()
        ts = utc_now()
        with self.connect() as conn:
            row = conn.execute(
                "SELECT COALESCE(MAX(revision), 0) AS rev FROM annotation_edits WHERE artifact_id = ?",
                (artifact_id,),
            ).fetchone()
            rev = int(row["rev"]) + 1
            conn.execute(
                """
                INSERT INTO annotation_edits (
                    id, artifact_id, revision, op_type, feature_patch, author, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (eid, artifact_id, rev, op_type, json.dumps(feature_patch), author, ts),
            )
        return {
            "id": eid,
            "artifact_id": artifact_id,
            "revision": rev,
            "op_type": op_type,
            "feature_patch": feature_patch,
            "author": author,
            "created_at": ts,
        }

    # ── Jobs & Provenance DAG ─────────────────────────────────────────────
    def _decode_job(self, row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["resolved_params"] = json.loads(d["resolved_params"] or "{}")
        d["argv"] = json.loads(d.pop("argv_json") or "[]")
        d["command_str"] = shlex.join(str(a) for a in d["argv"]) if d["argv"] else ""
        d["metrics"] = json.loads(d.pop("metrics_json") or "{}")
        return d

    def create_job(
        self,
        *,
        project_id: str,
        plugin_id: str,
        plugin_version: str,
        resolved_params: dict[str, Any],
        inputs: list[tuple[str, str]],
        stdout_path: Path,
        stderr_path: Path,
    ) -> dict[str, Any]:
        jid = new_id()
        ts = utc_now()
        with self.connect() as conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, project_id, plugin_id, plugin_version, status,
                    resolved_params, stdout_path, stderr_path, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    jid,
                    project_id,
                    plugin_id,
                    plugin_version,
                    "queued",
                    json.dumps(resolved_params),
                    str(stdout_path),
                    str(stderr_path),
                    ts,
                ),
            )
            for input_name, artifact_id in inputs:
                conn.execute(
                    "INSERT INTO job_inputs (job_id, artifact_id, input_name) VALUES (?, ?, ?)",
                    (jid, artifact_id, input_name),
                )
        return self.get_job(jid)  # type: ignore[return-value]

    _UPDATABLE_JOB_COLUMNS: frozenset[str] = frozenset(
        {
            "status",
            "resolved_params",
            "argv",
            "env_snapshot",
            "metrics",
            "error_message",
            "stdout_path",
            "stderr_path",
            "started_at",
            "finished_at",
        }
    )

    def update_job(self, job_id: str, **fields: Any) -> None:
        if not fields:
            return
        mapping = {
            "argv": ("argv_json", json.dumps),
            "metrics": ("metrics_json", json.dumps),
            "resolved_params": ("resolved_params", json.dumps),
        }
        cols: list[str] = []
        vals: list[Any] = []
        for k, v in fields.items():
            if k not in self._UPDATABLE_JOB_COLUMNS:
                raise ValueError(f"Disallowed job column update: '{k}'")
            if k in mapping:
                col, fn = mapping[k]
                cols.append(f"{col} = ?")
                vals.append(fn(v))
            else:
                cols.append(f"{k} = ?")
                vals.append(v)
        vals.append(job_id)
        with self.connect() as conn:
            conn.execute(f"UPDATE jobs SET {', '.join(cols)} WHERE id = ?", vals)

    def link_job_output(self, job_id: str, output_name: str, artifact_id: str) -> None:
        with self.connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO job_outputs (job_id, artifact_id, output_name) VALUES (?, ?, ?)",
                (job_id, artifact_id, output_name),
            )

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self.connect() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            if not row:
                return None
            job = self._decode_job(row)
            in_rows = conn.execute(
                """
                SELECT ji.input_name, a.id, a.name, a.artifact_type
                FROM job_inputs ji JOIN artifacts a ON a.id = ji.artifact_id
                WHERE ji.job_id = ?
                """,
                (job_id,),
            ).fetchall()
            out_rows = conn.execute(
                """
                SELECT jo.output_name, a.id, a.name, a.artifact_type, a.viewer_hint
                FROM job_outputs jo JOIN artifacts a ON a.id = jo.artifact_id
                WHERE jo.job_id = ?
                """,
                (job_id,),
            ).fetchall()
            job["inputs"] = [dict(r) for r in in_rows]
            job["outputs"] = [dict(r) for r in out_rows]
            return job

    def list_jobs(self, project_id: str | None = None) -> list[dict[str, Any]]:
        with self.connect() as conn:
            if project_id:
                rows = conn.execute(
                    "SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC",
                    (project_id,),
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM jobs ORDER BY created_at DESC").fetchall()
            return [self.get_job(r["id"]) for r in rows if r]  # type: ignore[misc]

    def get_artifact_lineage(self, artifact_id: str) -> dict[str, Any]:
        """Return upstream/downstream provenance DAG neighborhood for an artifact."""
        nodes: dict[str, dict[str, Any]] = {}
        edges: list[dict[str, str]] = []

        def add_artifact(aid: str, conn: sqlite3.Connection) -> None:
            key = f"art:{aid}"
            if key in nodes:
                return
            r = conn.execute(
                "SELECT id, name, artifact_type, seq_tech FROM artifacts WHERE id = ?", (aid,)
            ).fetchone()
            if r:
                nodes[key] = {"id": key, "kind": "artifact", "ref_id": r["id"], "label": r["name"], "meta": r["artifact_type"]}

        def add_job(jid: str, conn: sqlite3.Connection) -> None:
            key = f"job:{jid}"
            if key in nodes:
                return
            r = conn.execute(
                "SELECT id, plugin_id, plugin_version, status FROM jobs WHERE id = ?", (jid,)
            ).fetchone()
            if r:
                nodes[key] = {
                    "id": key,
                    "kind": "job",
                    "ref_id": r["id"],
                    "label": f"{r['plugin_id']} v{r['plugin_version']}",
                    "meta": r["status"],
                }

        visited_art: set[str] = set()
        queue = [artifact_id]
        with self.connect() as conn:
            while queue:
                curr = queue.pop(0)
                if curr in visited_art:
                    continue
                visited_art.add(curr)
                add_artifact(curr, conn)

                # Upstream jobs that produced curr
                up_jobs = conn.execute(
                    "SELECT job_id FROM job_outputs WHERE artifact_id = ?", (curr,)
                ).fetchall()
                for uj in up_jobs:
                    jid = uj["job_id"]
                    add_job(jid, conn)
                    edges.append({"from": f"job:{jid}", "to": f"art:{curr}"})
                    in_arts = conn.execute(
                        "SELECT artifact_id FROM job_inputs WHERE job_id = ?", (jid,)
                    ).fetchall()
                    for ia in in_arts:
                        add_artifact(ia["artifact_id"], conn)
                        edges.append({"from": f"art:{ia['artifact_id']}", "to": f"job:{jid}"})
                        if ia["artifact_id"] not in visited_art:
                            queue.append(ia["artifact_id"])

                # Downstream jobs that consumed curr
                dn_jobs = conn.execute(
                    "SELECT job_id FROM job_inputs WHERE artifact_id = ?", (curr,)
                ).fetchall()
                for dj in dn_jobs:
                    jid = dj["job_id"]
                    add_job(jid, conn)
                    edges.append({"from": f"art:{curr}", "to": f"job:{jid}"})
                    out_arts = conn.execute(
                        "SELECT artifact_id FROM job_outputs WHERE job_id = ?", (jid,)
                    ).fetchall()
                    for oa in out_arts:
                        add_artifact(oa["artifact_id"], conn)
                        edges.append({"from": f"job:{jid}", "to": f"art:{oa['artifact_id']}"})
                        if oa["artifact_id"] not in visited_art:
                            queue.append(oa["artifact_id"])

        return {"focus": f"art:{artifact_id}", "nodes": list(nodes.values()), "edges": edges}
