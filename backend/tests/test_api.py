"""Integration tests for Entropy backend, plugin engine, parsers, and security."""

from __future__ import annotations

import asyncio
import sys
import tempfile
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))

from app.config import AppConfig  # noqa: E402
from app.main import create_app  # noqa: E402
from app.plugins.schema import load_manifest_file  # noqa: E402
from app.public_data import _validate_accession  # noqa: E402


@pytest.fixture()
def client_and_token(tmp_path: Path):
    token = "test-session-token-123"
    cfg = AppConfig(
        app_root=ROOT,
        data_dir=tmp_path / "data",
        cache_dir=tmp_path / "cache",
        session_token=token,
        require_auth=True,
    )
    app = create_app(cfg)
    with TestClient(app) as client:
        yield client, {"X-Entropy-Token": token}, cfg


def test_auth_enforced(client_and_token):
    client, headers, _ = client_and_token
    # Health is public
    assert client.get("/api/v1/health").status_code == 200
    # Protected endpoint requires session token
    assert client.get("/api/v1/projects").status_code == 401
    assert client.get("/api/v1/projects", headers=headers).status_code == 200


def test_foss_license_gate_blocks_proprietary(tmp_path: Path):
    bad = tmp_path / "plugin.yaml"
    bad.write_text(
        "id: closed-tool\n"
        "name: Closed\n"
        "version: '1.0'\n"
        "category: qc_trimming\n"
        "license: Proprietary\n"
        "runtime:\n"
        "  backend: subprocess_system\n"
        "  executable: foo\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="non-allowlisted SPDX license"):
        load_manifest_file(bad)


def test_all_bundled_plugins_discovered_and_foss(client_and_token):
    client, headers, _ = client_and_token
    resp = client.get("/api/v1/plugins", headers=headers)
    assert resp.status_code == 200
    plugins = resp.json()
    ids = {p["manifest"]["id"] for p in plugins}
    assert len(plugins) >= 25
    assert {"seq-stats", "fastp", "fastplong", "iqtree3", "mafft", "tracy", "deseq2", "pydeseq2", "ncbi-datasets", "sra-tools"} <= ids
    assert all(p["foss_compliant"] for p in plugins)


def _demo_pid(client: TestClient, headers: dict[str, str]) -> str:
    projs = client.get("/api/v1/projects", headers=headers).json()
    return next(p["id"] for p in projs if p.get("is_demo"))


def test_default_blank_workspace_and_project_crud(client_and_token):
    client, headers, _ = client_and_token
    projs = client.get("/api/v1/projects", headers=headers).json()
    assert len(projs) == 2
    blank = next(p for p in projs if not p["is_demo"])
    demo = next(p for p in projs if p["is_demo"])
    assert blank["name"] == "My Workspace"
    assert demo["name"] == "Demo Lab Project"

    # Blank workspace starts empty
    blank_tree = client.get(f"/api/v1/projects/{blank['id']}/tree", headers=headers).json()
    assert blank_tree["artifacts"] == []

    # Create a new project
    created = client.post(
        "/api/v1/projects",
        headers=headers,
        json={"name": "CRISPR Screen", "description": "Pilot screen"},
    )
    assert created.status_code == 200
    cp = created.json()
    assert cp["name"] == "CRISPR Screen" and cp["is_demo"] is False

    # Cannot delete built-in demo project
    assert client.delete(f"/api/v1/projects/{demo['id']}", headers=headers).status_code == 400

    # Can delete user-created project
    assert client.delete(f"/api/v1/projects/{cp['id']}", headers=headers).status_code == 200
    assert client.get(f"/api/v1/projects/{cp['id']}/tree", headers=headers).status_code == 404


def test_demo_project_viewers_and_annotations(client_and_token):
    client, headers, _ = client_and_token
    pid = _demo_pid(client, headers)
    tree = client.get(f"/api/v1/projects/{pid}/tree", headers=headers).json()
    by_name = {a["name"]: a for a in tree["artifacts"]}

    # GenBank sequence viewer + non-destructive annotation patch + exports
    gbk = by_name["pDemo_GFP.gbk"]
    view = client.get(f"/api/v1/projects/{pid}/artifacts/{gbk['id']}/view", headers=headers).json()
    assert view["kind"] == "sequence"
    assert view["data"]["topology"] == "circular"
    base_count = len(view["data"]["features"])
    assert base_count >= 5

    add_resp = client.post(
        f"/api/v1/projects/{pid}/artifacts/{gbk['id']}/annotations",
        headers=headers,
        json={"op_type": "add", "feature_patch": {"id": "u1", "label": "TestTag", "type": "misc_feature", "start": 50, "end": 100, "strand": 1}},
    )
    assert add_resp.status_code == 200
    assert len(add_resp.json()["features"]) == base_count + 1

    gff3 = client.get(f"/api/v1/projects/{pid}/artifacts/{gbk['id']}/export?fmt=gff3", headers=headers)
    assert gff3.status_code == 200 and "TestTag" in gff3.text
    gbk_out = client.get(f"/api/v1/projects/{pid}/artifacts/{gbk['id']}/export?fmt=genbank", headers=headers)
    assert gbk_out.status_code == 200 and 'TestTag' in gbk_out.text

    # Binary AB1 Sanger trace viewer
    ab1 = by_name["colony1_fwd.ab1"]
    s_view = client.get(f"/api/v1/projects/{pid}/artifacts/{ab1['id']}/view", headers=headers).json()
    assert s_view["kind"] == "sanger_trace"
    assert s_view["data"]["length"] > 40
    assert len(s_view["data"]["traces"]["A"]) > 100

    # MSA, Tree, DEG Dashboard, Sandboxed HTML Report
    msa = by_name["kinases_msa.aln"]
    assert client.get(f"/api/v1/projects/{pid}/artifacts/{msa['id']}/view", headers=headers).json()["kind"] == "msa"
    nwk = by_name["kinases_iqtree.treefile"]
    assert client.get(f"/api/v1/projects/{pid}/artifacts/{nwk['id']}/view", headers=headers).json()["kind"] == "phylotree"
    # Lineage links MSA -> iqtree3 -> treefile
    lin = client.get(f"/api/v1/projects/{pid}/artifacts/{nwk['id']}/lineage", headers=headers).json()
    assert len(lin["nodes"]) >= 3

    deg = by_name["treated_vs_control.deg.tsv"]
    d_view = client.get(f"/api/v1/projects/{pid}/artifacts/{deg['id']}/view", headers=headers).json()
    assert d_view["kind"] == "de_dashboard" and d_view["data"]["up_count"] > 0 and d_view["data"]["down_count"] > 0

    qc = by_name["sampleA_fastp.html"]
    qc_view = client.get(f"/api/v1/projects/{pid}/artifacts/{qc['id']}/view", headers=headers).json()
    assert qc_view["kind"] == "html_report"
    assert "QC Summary" in (qc_view["data"]["html"] or "")
    qc_raw = client.get(f"/api/v1/projects/{pid}/artifacts/{qc['id']}/data", headers=headers)
    assert "sandbox" in qc_raw.headers.get("content-security-policy", "")
    assert qc_raw.headers.get("content-disposition", "").startswith("inline")
    qc_dl = client.get(f"/api/v1/projects/{pid}/artifacts/{qc['id']}/data?download=1", headers=headers)
    assert qc_dl.headers.get("content-disposition", "").startswith("attachment")

    vcf = by_name["sample_variants.vcf"]
    v_view = client.get(f"/api/v1/projects/{pid}/artifacts/{vcf['id']}/view", headers=headers).json()
    assert v_view["kind"] == "table" and v_view["data"]["total_rows"] == 6


def test_in_process_seq_stats_job_end_to_end(client_and_token):
    client, headers, _ = client_and_token
    pid = _demo_pid(client, headers)
    arts = client.get(f"/api/v1/projects/{pid}/tree", headers=headers).json()["artifacts"]
    gbk = next(a for a in arts if a["name"] == "pDemo_GFP.gbk")

    resp = client.post(
        f"/api/v1/projects/{pid}/jobs",
        headers=headers,
        json={"plugin_id": "seq-stats", "inputs": {"sequence": [gbk["id"]]}, "params": {"include_html_report": True, "min_orf_aa": 50}},
    )
    assert resp.status_code == 200
    jid = resp.json()["id"]

    # Poll briefly until background task finishes
    for _ in range(40):
        job = client.get(f"/api/v1/jobs/{jid}", headers=headers).json()
        if job["status"] in ("succeeded", "failed"):
            break
        time.sleep(0.1)
    assert job["status"] == "succeeded", job.get("error_message")
    assert job["metrics"]["length"] == 3200
    assert job["command_str"] == "in_process:seq-stats"
    assert len(job["outputs"]) == 2

    # Verify generated HTML report renders inline and includes HTML body for sandboxed srcDoc
    html_out = next(o for o in job["outputs"] if o["output_name"] == "stats_html")
    h_view = client.get(f"/api/v1/projects/{pid}/artifacts/{html_out['id']}/view", headers=headers).json()
    assert h_view["kind"] == "html_report"
    assert "Sequence Stats:" in (h_view["data"]["html"] or "")
    h_raw = client.get(f"/api/v1/projects/{pid}/artifacts/{html_out['id']}/data", headers=headers)
    assert h_raw.headers.get("content-disposition", "").startswith("inline")

    logs_resp = client.get(f"/api/v1/jobs/{jid}/logs", headers=headers)
    assert logs_resp.status_code == 200
    logs = logs_resp.json()
    assert logs["command_str"] == "in_process:seq-stats"
    assert logs["env_snapshot"] == "in_process:core"
    assert "Parsing sequence file" in logs["stdout"]


def test_public_accession_validation():
    assert _validate_accession("GCF_000005845.2") == "GCF_000005845.2"
    with pytest.raises(ValueError):
        _validate_accession("../../etc/passwd")
    with pytest.raises(ValueError):
        _validate_accession("NC_001; rm -rf /")


def test_text_artifact_and_igv_view(client_and_token):
    client, headers, _ = client_and_token
    pid = _demo_pid(client, headers)

    # Create sample sheet via /artifacts/text
    res = client.post(
        f"/api/v1/projects/{pid}/artifacts/text",
        headers=headers,
        json={
            "name": "samplesheet.tsv",
            "content": "sample\tcondition\tbatch\nctrl_1\tcontrol\tB1\ntreat_1\ttreated\tB1\n",
            "folder_name": "NGS QC & Transcriptomics",
        },
    )
    assert res.status_code == 200
    art = res.json()
    assert art["name"] == "samplesheet.tsv"
    assert art["artifact_type"] == "table_tsv"

    # Import dummy BAM and confirm igv viewer payload
    bam_res = client.post(
        f"/api/v1/projects/{pid}/artifacts/import",
        headers=headers,
        files={"file": ("demo.bam", b"BAM\x01dummy", "application/octet-stream")},
    )
    assert bam_res.status_code == 200
    bam_id = bam_res.json()["id"]
    igv_view = client.get(f"/api/v1/projects/{pid}/artifacts/{bam_id}/view", headers=headers).json()
    assert igv_view["kind"] == "igv"
    assert igv_view["data"]["format"] == "bam"
    assert igv_view["data"]["data_url"].endswith(f"/artifacts/{bam_id}/data")


def test_structure_3d_and_kabsch_alignment(client_and_token):
    client, headers, _ = client_and_token
    pid = _demo_pid(client, headers)
    arts = client.get(f"/api/v1/projects/{pid}/tree", headers=headers).json()["artifacts"]
    pdb_a = next(a for a in arts if a["name"] == "demo_helix_A.pdb")
    pdb_b = next(a for a in arts if a["name"] == "demo_helix_B.pdb")

    v_a = client.get(f"/api/v1/projects/{pid}/artifacts/{pdb_a['id']}/view", headers=headers).json()
    assert v_a["kind"] == "structure_3d"
    assert v_a["data"]["residue_count"] == 20
    assert v_a["data"]["atom_count"] == 80

    # Run built-in Kabsch 3D structural superposition
    resp = client.post(
        f"/api/v1/projects/{pid}/jobs",
        headers=headers,
        json={"plugin_id": "struct-align", "inputs": {"target": [pdb_a["id"]], "mobile": [pdb_b["id"]]}, "params": {}},
    )
    assert resp.status_code == 200
    jid = resp.json()["id"]
    for _ in range(40):
        job = client.get(f"/api/v1/jobs/{jid}", headers=headers).json()
        if job["status"] in ("succeeded", "failed"):
            break
        time.sleep(0.1)
    assert job["status"] == "succeeded", job.get("error_message")
    assert job["metrics"]["aligned_ca_pairs"] == 20
    assert job["metrics"]["rmsd_angstrom"] < 0.5
    assert job["metrics"]["tm_score"] > 0.80

    # Confirm superposed PDB has both Chain A and Chain B
    aligned_out = next(o for o in job["outputs"] if o["output_name"] == "superposed_pdb")
    v_aln = client.get(f"/api/v1/projects/{pid}/artifacts/{aligned_out['id']}/view", headers=headers).json()
    assert v_aln["kind"] == "structure_3d"
    assert v_aln["data"]["chains"] == ["A", "B"]


def test_blast_plugins_and_xml_parser(client_and_token):
    client, headers, _ = client_and_token
    plugins = client.get("/api/v1/plugins", headers=headers).json()
    ids = {p["manifest"]["id"] for p in plugins}
    assert {"ncbi-blast", "blast-plus"} <= ids

    import importlib.util
    spec = importlib.util.spec_from_file_location("ncbi_blast_adapter", ROOT / "plugins" / "ncbi-blast" / "adapter.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    sample_xml = """<?xml version="1.0"?>
    <BlastOutput>
      <BlastOutput_query-len>100</BlastOutput_query-len>
      <BlastOutput_iterations><Iteration><Iteration_hits>
        <Hit>
          <Hit_accession>NM_000546</Hit_accession>
          <Hit_def>Homo sapiens tumor protein p53 (TP53), mRNA</Hit_def>
          <Hit_len>2512</Hit_len>
          <Hit_hsps><Hsp>
            <Hsp_bit-score>182.4</Hsp_bit-score>
            <Hsp_evalue>1.5e-44</Hsp_evalue>
            <Hsp_query-from>1</Hsp_query-from>
            <Hsp_query-to>98</Hsp_query-to>
            <Hsp_hit-from>100</Hsp_hit-from>
            <Hsp_hit-to>197</Hsp_hit-to>
            <Hsp_identity>96</Hsp_identity>
            <Hsp_align-len>98</Hsp_align-len>
          </Hsp></Hit_hsps>
        </Hit>
      </Iteration_hits></Iteration></BlastOutput_iterations>
    </BlastOutput>"""
    hits = mod.parse_blast_xml(sample_xml)
    assert len(hits) == 1
    assert hits[0]["accession"] == "NM_000546"
    assert hits[0]["identity_pct"] == 97.96
    assert hits[0]["query_cov_pct"] == 98.0

    # Validation catches mismatched program & database
    adapter = mod.NcbiBlastAdapter()
    errs = adapter.validate_inputs(None, {}, {"program": "blastn", "database": "swissprot"})
    assert errs and "nucleotide" in errs[0]



