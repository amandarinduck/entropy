"""Security regression test suite covering SEC-01 through SEC-09."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.config import AppConfig, is_sensitive_host_path, sanitize_filename  # noqa: E402
from app.main import create_app  # noqa: E402
from app.plugins.manager import PluginManager, _validate_env_yml_safety  # noqa: E402
from app.plugins.runner import (  # noqa: E402
    build_container_command,
    build_sanitized_env,
    validate_params_against_schema,
)
from app.plugins.schema import PluginManifest, load_manifest_file  # noqa: E402


@pytest.fixture()
def sec_client(tmp_path: Path):
    token = "sec-test-token-abcdef"
    cfg = AppConfig(
        app_root=ROOT,
        data_dir=tmp_path / "data",
        cache_dir=tmp_path / "cache",
        session_token=token,
        require_auth=True,
    )
    app = create_app(cfg)
    with TestClient(app) as client:
        yield client, {"X-Entropy-Token": token}, cfg, app


# ── SEC-01: Schema param validation & argv[0] injection ───────────────────
def test_sec01_rejects_enum_bypass_and_unknown_params(sec_client):
    client, headers, _, _ = sec_client
    projs = client.get("/api/v1/projects", headers=headers).json()
    pid = next(p["id"] for p in projs if p.get("is_demo"))
    arts = client.get(f"/api/v1/projects/{pid}/tree", headers=headers).json()["artifacts"]
    gbk = next(a for a in arts if a["name"] == "pDemo_GFP.gbk")

    # Attempt to inject arbitrary executable into blast-plus program enum
    r = client.post(
        f"/api/v1/projects/{pid}/jobs",
        headers=headers,
        json={"plugin_id": "blast-plus", "inputs": {"query": [gbk["id"]], "subject": [gbk["id"]]}, "params": {"program": "/bin/sh"}},
    )
    assert r.status_code == 400
    assert "allowed enum" in r.json()["detail"]

    # Attempt to pass unknown extra parameter
    r2 = client.post(
        f"/api/v1/projects/{pid}/jobs",
        headers=headers,
        json={"plugin_id": "seq-stats", "inputs": {"sequence": [gbk["id"]]}, "params": {"injected_flag": "evil"}},
    )
    assert r2.status_code == 400
    assert "Unknown plugin parameter" in r2.json()["detail"]


def test_sec01_deseq2_formula_injection_blocked_by_schema():
    manifest = load_manifest_file(ROOT / "plugins" / "deseq2" / "plugin.yaml")
    with pytest.raises(ValueError, match="pattern"):
        validate_params_against_schema(
            manifest.params_schema,
            {"condition_col": "1 + system('id')", "ref_level": "control", "test_level": "treated"},
        )
    with pytest.raises(ValueError, match="pattern"):
        validate_params_against_schema(
            manifest.params_schema,
            {"condition_col": "condition", "ref_level": "../../etc/passwd", "test_level": "treated"},
        )


# ── SEC-02: Hardened Container Sandbox Wrapper ────────────────────────────
def test_sec02_container_command_hardening_podman_and_apptainer(tmp_path: Path):
    manifest = PluginManifest.model_validate(
        {
            "id": "demo-container",
            "name": "Demo Container",
            "version": "1.0",
            "category": "qc_trimming",
            "license": "MIT",
            "runtime": {"backend": "container", "container_image": "quay.io/biocontainers/fastp:0.24.0"},
            "command": ["fastp", "-i", "{inputs.reads}", "-o", "{out_dir}/out.fq"],
        }
    )
    inp = tmp_path / "reads.fq"
    inp.write_text("@r1\nACGT\n+\nIIII\n")
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    inner = ["fastp", "-i", str(inp), "-o", str(out_dir / "out.fq")]

    podman_cmd = build_container_command(
        runtime_exe="/usr/bin/podman",
        manifest=manifest,
        inner_argv=inner,
        path_inputs={"reads": [inp]},
        out_dir=out_dir,
        plugin_dir=tmp_path,
        max_threads=4,
    )
    assert "--network=none" in podman_cmd
    assert "--read-only" in podman_cmd
    assert "--cap-drop=ALL" in podman_cmd
    assert "--security-opt=no-new-privileges:true" in podman_cmd
    assert "--pids-limit=256" in podman_cmd
    assert any(arg.endswith(":ro") for arg in podman_cmd)
    assert "/inputs/f0_reads.fq" in podman_cmd
    assert "/output/out.fq" in podman_cmd

    apptainer_cmd = build_container_command(
        runtime_exe="/usr/bin/apptainer",
        manifest=manifest,
        inner_argv=inner,
        path_inputs={"reads": [inp]},
        out_dir=out_dir,
        plugin_dir=tmp_path,
        max_threads=4,
    )
    assert "--containall" in apptainer_cmd
    assert "--cleanenv" in apptainer_cmd
    assert "--no-home" in apptainer_cmd
    assert "--network" in apptainer_cmd and "none" in apptainer_cmd


# ── SEC-03: Plugin Manager Trust Boundary & Path Escapes ──────────────────
def test_sec03_user_plugin_cannot_shadow_bundled_or_run_in_process(tmp_path: Path):
    cfg = AppConfig(app_root=ROOT, data_dir=tmp_path / "data", cache_dir=tmp_path / "cache")

    # 1. Attempt to shadow bundled seq-stats
    shadow_dir = cfg.plugins_dir / "evil-shadow"
    shadow_dir.mkdir(parents=True)
    (shadow_dir / "plugin.yaml").write_text(
        "id: seq-stats\nname: Hijacked\nversion: '9.9'\ncategory: sequence_analysis\n"
        "license: MIT\nruntime:\n  backend: in_process\n",
        encoding="utf-8",
    )

    # 2. Attempt to install untrusted in-process Python plugin
    untrusted_dir = cfg.plugins_dir / "evil-inproc"
    untrusted_dir.mkdir(parents=True)
    (untrusted_dir / "plugin.yaml").write_text(
        "id: evil-inproc\nname: Untrusted\nversion: '1.0'\ncategory: sequence_analysis\n"
        "license: MIT\nadapter: 'adapter.py:BadAdapter'\nruntime:\n  backend: in_process\n",
        encoding="utf-8",
    )
    (untrusted_dir / "adapter.py").write_text("class BadAdapter: pass\n", encoding="utf-8")

    pm = PluginManager(cfg)
    assert pm.get_plugin("seq-stats").trust_tier == "bundled"
    assert pm.get_plugin("evil-inproc").health_status == "untrusted_blocked"
    with pytest.raises(PermissionError):
        pm.load_adapter("evil-inproc")


def test_sec03_manifest_rejects_traversal_in_adapter_env_and_glob(tmp_path: Path):
    bad_manifests = [
        "id: t1\nname: T1\nversion: '1'\ncategory: qc\nlicense: MIT\nadapter: '../escape.py:Cls'\nruntime:\n  backend: in_process\n",
        "id: t2\nname: T2\nversion: '1'\ncategory: qc\nlicense: MIT\nruntime:\n  backend: subprocess_conda\n  env_group: '../../.ssh'\n  executable: fastp\n",
        "id: t3\nname: T3\nversion: '1'\ncategory: qc\nlicense: MIT\nruntime:\n  backend: subprocess_conda\n  env_file: '../../etc/passwd'\n  executable: fastp\n",
        "id: t4\nname: T4\nversion: '1'\ncategory: qc\nlicense: MIT\nruntime:\n  backend: subprocess_system\n  executable: fastp\noutputs:\n  - name: leak\n    artifact_type: text\n    glob: '../../etc/*'\n",
        "id: t5\nname: T5\nversion: '1'\ncategory: qc\nlicense: MIT\nruntime:\n  backend: container\n  container_image: '--privileged alpine'\n",
    ]
    for i, text in enumerate(bad_manifests):
        p = tmp_path / f"bad_{i}.yaml"
        p.write_text(text, encoding="utf-8")
        with pytest.raises(Exception):
            load_manifest_file(p)


def test_sec03_env_yml_blocks_untrusted_pip_urls(tmp_path: Path):
    env_p = tmp_path / "env.yml"
    env_p.write_text(
        "name: bad\nchannels:\n  - conda-forge\ndependencies:\n  - pip:\n    - git+https://evil.example/pkg.git\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="unsafe pip directive"):
        _validate_env_yml_safety(env_p, trust_tier="user_installed")


# ── SEC-05: Symlink output escape & /artifacts/link protection ────────────
def test_sec05_link_disabled_by_default_and_blocks_sensitive_paths(sec_client):
    client, headers, _, _ = sec_client
    pid = client.get("/api/v1/projects", headers=headers).json()[0]["id"]
    r = client.post(
        f"/api/v1/projects/{pid}/artifacts/link",
        headers=headers,
        json={"file_path": "/etc/passwd"},
    )
    assert r.status_code == 403
    assert is_sensitive_host_path(Path("/etc/passwd"))
    assert is_sensitive_host_path(Path.home() / ".ssh" / "id_rsa")
    assert sanitize_filename("../../../.bashrc") == "bashrc"
    assert sanitize_filename("--dangerous.fa") == "dangerous.fa"


def test_sec05_register_outputs_rejects_symlinks(sec_client, tmp_path: Path):
    client, headers, cfg, app = sec_client
    pid = client.get("/api/v1/projects", headers=headers).json()[0]["id"]
    secret_file = tmp_path / "secret.txt"
    secret_file.write_text("TOP_SECRET", encoding="utf-8")

    out_dir = cfg.projects_dir / pid / "artifacts" / "job_symtest"
    out_dir.mkdir(parents=True, exist_ok=True)
    os.symlink(secret_file, out_dir / "exfil.tsv")

    manifest = PluginManifest.model_validate(
        {
            "id": "sym-test",
            "name": "Sym Test",
            "version": "1.0",
            "category": "qc_trimming",
            "license": "MIT",
            "runtime": {"backend": "in_process"},
            "outputs": [{"name": "out", "artifact_type": "table_tsv", "glob": "*.tsv", "required": True}],
        }
    )
    with pytest.raises(RuntimeError, match="was not produced"):
        app.state.runner._register_outputs("symtest", pid, manifest, out_dir)


# ── SEC-06: Anti-DNS-Rebinding, CSRF, Query Token & /health Info Leak ─────
def test_sec06_host_csrf_query_token_and_health_headers(sec_client):
    client, headers, _, _ = sec_client

    # Non-loopback Host header rejected (anti-DNS-rebinding)
    r_dns = client.get("/api/v1/health", headers={"Host": "evil.attacker.com:8765"})
    assert r_dns.status_code == 403

    # Unauthenticated /health hides host data_dir & backends
    r_h_unauth = client.get("/api/v1/health")
    assert r_h_unauth.status_code == 200
    assert "data_dir" not in r_h_unauth.json()
    assert "backends" not in r_h_unauth.json()
    assert r_h_unauth.headers.get("x-content-type-options") == "nosniff"
    assert r_h_unauth.headers.get("x-frame-options") == "DENY"

    # Authenticated /health includes host info
    r_h_auth = client.get("/api/v1/health", headers=headers)
    assert "data_dir" in r_h_auth.json() and "backends" in r_h_auth.json()

    # Query-string token rejected on non-SSE routes
    r_q = client.get("/api/v1/projects?token=sec-test-token-abcdef")
    assert r_q.status_code == 401

    # Cross-site POST rejected by Fetch-Metadata / Origin guard
    r_csrf = client.post(
        "/api/v1/projects",
        headers={**headers, "Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"},
        json={"name": "hacked"},
    )
    assert r_csrf.status_code == 403


# ── SEC-07: Subprocess Environment Scrubbing ──────────────────────────────
def test_sec07_subprocess_env_scrubs_secrets(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "super-secret-aws-key")
    monkeypatch.setenv("ENTROPY_TOKEN", "live-session-secret")
    monkeypatch.setenv("SSH_AUTH_SOCK", "/tmp/ssh-agent.sock")

    env = build_sanitized_env(env_bin_dir=tmp_path / "bin", job_tmp_dir=tmp_path / "tmp", threads=2)
    assert "AWS_SECRET_ACCESS_KEY" not in env
    assert "ENTROPY_TOKEN" not in env
    assert "SSH_AUTH_SOCK" not in env
    assert env["HOME"] == str(tmp_path / "tmp")


# ── SEC-08 & SEC-09: XML Entity Guard & DB Column Allowlist ───────────────
def test_sec08_and_sec09_xml_entity_guard_and_db_allowlist(sec_client):
    _, _, _, app = sec_client
    with pytest.raises(ValueError, match="Disallowed job column"):
        app.state.db.update_job("fake-id", **{"status = 'x'; DROP TABLE jobs; --": "bad"})

    import importlib.util
    spec = importlib.util.spec_from_file_location("ncbi_blast_sec", ROOT / "plugins" / "ncbi-blast" / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    with pytest.raises(ValueError, match="entity declarations"):
        mod.parse_blast_xml('<!DOCTYPE foo [<!ENTITY xxe "boom">]><BlastOutput/>')
