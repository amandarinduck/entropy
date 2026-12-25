"""First-run demo project seeder with real open-format bioinformatics artifacts."""

from __future__ import annotations

import math
import random
from pathlib import Path

from .config import AppConfig
from .db import Database, utc_now
from .parsers.sanger import write_synthetic_ab1


def _build_demo_genbank() -> str:
    rng = random.Random(42)
    base_seq = "".join(rng.choices("ATGCTAGCGATCGTACGCTAGCATGC", k=3200))
    # Insert recognizable start/stop CDS motif around eGFP region
    seq = list(base_seq)
    for pos, codon in ((420, "ATG"), (1137, "TAA"), (1450, "ATG"), (2308, "TAA")):
        seq[pos : pos + 3] = list(codon)
    dna = "".join(seq).lower()

    origin_lines = []
    for i in range(0, len(dna), 60):
        chunk = dna[i : i + 60]
        grouped = " ".join(chunk[j : j + 10] for j in range(0, len(chunk), 10))
        origin_lines.append(f"{i + 1:>9} {grouped}")

    return (
        "LOCUS       pDemo_GFP               3200 bp    DNA     circular SYN 25-DEC-2026\n"
        "DEFINITION  Synthetic circular reporter sequence for Entropy annotation demo.\n"
        "FEATURES             Location/Qualifiers\n"
        "     promoter        120..380\n"
        '                     /label="CMV promoter"\n'
        '                     /note="Mammalian expression promoter"\n'
        "     CDS             421..1140\n"
        '                     /label="eGFP"\n'
        '                     /gene="GFP"\n'
        '                     /product="enhanced green fluorescent protein"\n'
        "     terminator      1165..1340\n"
        '                     /label="bGH poly(A)"\n'
        "     CDS             complement(1451..2311)\n"
        '                     /label="AmpR"\n'
        '                     /gene="bla"\n'
        "     rep_origin      2450..3038\n"
        '                     /label="ColE1 ori"\n'
        "ORIGIN\n"
        + "\n".join(origin_lines)
        + "\n//\n"
    )


def _build_demo_msa() -> str:
    return (
        ">Homo_sapiens_MAPK1\n"
        "MAAAAAGAGPEMVRGQVFDVGPRYTNLSYIGEGAYGMVCSAYDNVNKVRVAIKKISPFEH\n"
        "QTYCQRTLREIKILLRFRHENIIGINDIIRAPTIEQMKDVYIVQDLMETDLYKLLKTQHL\n"
        ">Mus_musculus_MAPK1\n"
        "MAAAAA--GPEMVRGQVFDVGPRYTNLSYIGEGAYGMVCSAYDNLNKVRVAIKKISPFEH\n"
        "QTYCQRTLREIKILLRFRHENIIGINDIIRAPTIEQMKDVYIVQDLMETDLYKLLKTQHL\n"
        ">Danio_rerio_MAPK1\n"
        "MAGEG---GPDMVRGQVFDVGPRYTNLSYIGEGAYGMVCSAYDNVNKVRVAIKKISPFEH\n"
        "QTYCQRTLREIKILLRFRHENIIGINDIIRAPTIEQMKDVYIVQDLMETDLYKLLKTQHL\n"
        ">Drosophila_rl\n"
        "MEEFNS--SGEVIKGQVFDVGPRYTNLAYIGEGAYGMVVSADDTLTNQRVAIKKISPFEH\n"
        "QTYCQRTLREIKILLRFKHENIIGINDIIRAPTIEQMKDVYIVQDLMETDLYKLLKTQQL\n"
        ">Saccharomyces_FUS3\n"
        "MPKR------IVYNISSDFQLKSLLGEGAYGVVCSATHKPTGEIVAIKKIEPFDKPLFAL\n"
        "RTLREIKILKHFKHENIITIFNIQRPDSFENFNEVYIIQELMQTDLHRVISTQMLSDDHI\n"
    )


def _build_demo_tree() -> str:
    return (
        "(((Homo_sapiens_MAPK1:0.012,Mus_musculus_MAPK1:0.018)99:0.045,"
        "Danio_rerio_MAPK1:0.088)95:0.142,Drosophila_rl:0.214,Saccharomyces_FUS3:0.410);"
    )


def _build_demo_deg() -> str:
    rng = random.Random(7)
    genes = [
        ("ISG15", 4.12, 1.2e-18, 2450.3),
        ("IFIT1", 3.65, 4.5e-15, 1890.1),
        ("MX1", 3.21, 9.1e-13, 3120.7),
        ("OAS1", 2.84, 3.2e-10, 1410.5),
        ("CXCL10", 4.55, 8.8e-22, 980.4),
        ("STAT1", 2.15, 1.9e-8, 4210.0),
        ("IRF7", 2.68, 7.4e-11, 1120.8),
        ("GBP1", 1.95, 2.3e-6, 1740.2),
        ("RSAD2", 3.44, 5.1e-14, 760.9),
        ("DDX58", 1.72, 1.1e-5, 2190.4),
        ("MYC", -2.35, 3.4e-9, 3560.2),
        ("CCND1", -1.94, 4.2e-7, 2980.6),
        ("CDK4", -1.52, 8.1e-5, 1890.0),
        ("E2F1", -2.81, 1.6e-11, 845.3),
        ("PCNA", -1.68, 2.9e-5, 2670.4),
        ("TOP2A", -2.18, 6.3e-8, 1540.7),
        ("MKI67", -2.92, 9.4e-12, 620.1),
        ("AURKB", -1.89, 1.3e-6, 730.8),
    ]
    noise_names = [
        "GAPDH", "ACTB", "B2M", "RPL13A", "HPRT1", "TBP", "UBC", "SDHA",
        "PGK1", "PPIA", "YWHAZ", "ALDOA", "LDHA", "ENO1", "PKM", "TUBA1A",
        "VIM", "LMNA", "HSP90AA1", "HSPA5", "CALR", "EEF1A1",
    ]
    lines = ["gene\tbaseMean\tlog2FoldChange\tlfcSE\tstat\tpvalue\tpadj"]
    for g, lfc, padj, bm in genes:
        pval = padj * 0.4
        lines.append(f"{g}\t{bm:.1f}\t{lfc:.3f}\t0.24\t{lfc/0.24:.2f}\t{pval:.3e}\t{padj:.3e}")
    for g in noise_names:
        bm = round(rng.uniform(200, 9000), 1)
        lfc = round(rng.gauss(0, 0.45), 3)
        padj = round(min(0.99, max(0.08, math.exp(-abs(lfc) * 1.4))), 4)
        pval = round(padj * rng.uniform(0.3, 0.9), 4)
        lines.append(f"{g}\t{bm}\t{lfc}\t0.28\t{lfc/0.28:.2f}\t{pval}\t{padj}")
    return "\n".join(lines) + "\n"


def _build_demo_qc_html() -> str:
    return """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Demo fastp QC Report</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:24px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:16px 0}
.box{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:14px}
.k{font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:.04em}
.v{font-size:22px;font-weight:700;color:#0f766e;margin-top:4px}
.note{background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;padding:12px;border-radius:8px;font-size:13px}
</style></head><body>
<h2>QC Summary — sampleA_R1.fastq.gz (Illumina, demo)</h2>
<div class="grid">
  <div class="box"><div class="k">Total Reads</div><div class="v">12.4M</div></div>
  <div class="box"><div class="k">Reads Passed</div><div class="v">96.8%</div></div>
  <div class="box"><div class="k">Q30 Bases</div><div class="v">93.4%</div></div>
  <div class="box"><div class="k">GC Content</div><div class="v">48.2%</div></div>
</div>
<div class="note">Rendered inside a sandboxed iframe (<code>sandbox="allow-scripts"</code>) with no access to the local Entropy session token.</div>
</body></html>"""


DEMO_PROJECT_NAME = "Demo Lab Project"
DEFAULT_WORKSPACE_NAME = "My Workspace"


def _ensure_blank_workspace(config: AppConfig, db: Database) -> dict[str, str]:
    proj = db.create_project(
        name=DEFAULT_WORKSPACE_NAME,
        description="Blank workspace for your sequences, datasets, and analyses.",
    )
    (config.projects_dir / proj["id"] / "artifacts").mkdir(parents=True, exist_ok=True)
    (config.projects_dir / proj["id"] / "logs").mkdir(parents=True, exist_ok=True)
    return proj


def ensure_demo_project(config: AppConfig, db: Database) -> str:
    """Seed the Demo Lab Project and a blank default workspace on first run."""
    projects = db.list_projects()
    if projects:
        # Upgrade existing single-demo databases so users also get a blank workspace
        if len(projects) == 1 and projects[0]["name"] == DEMO_PROJECT_NAME:
            _ensure_blank_workspace(config, db)
            return projects[0]["id"]
        demo = next((p for p in projects if p["name"] == DEMO_PROJECT_NAME), None)
        return demo["id"] if demo else projects[0]["id"]

    proj = db.create_project(
        name=DEMO_PROJECT_NAME,
        description="Sample sequences, Sanger AB1 trace, MSA, phylogenetic tree, QC report, 3D structures, and RNA-seq DEG table.",
    )
    pid = proj["id"]
    art_dir = config.projects_dir / pid / "artifacts"
    art_dir.mkdir(parents=True, exist_ok=True)
    logs_dir = config.projects_dir / pid / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)

    f_seq = db.create_folder(pid, "Sequences & Annotations")
    f_sanger = db.create_folder(pid, "Sanger Traces")
    f_phylo = db.create_folder(pid, "Alignments & Trees")
    f_ngs = db.create_folder(pid, "NGS QC & Transcriptomics")

    gbk_path = art_dir / "pDemo_GFP.gbk"
    gbk_path.write_text(_build_demo_genbank(), encoding="utf-8")
    db.create_artifact(
        project_id=pid,
        folder_id=f_seq["id"],
        name="pDemo_GFP.gbk",
        artifact_type="genbank",
        seq_tech="any",
        file_path=gbk_path,
        viewer_hint="sequence",
        metadata={"topology": "circular", "length": 3200, "description": "Circular reporter sequence demo"},
    )

    ab1_path = art_dir / "colony1_fwd.ab1"
    sanger_seq = "GATCGTACCTGGAACATGAGCAAGGGCGAAGAGCTGTTCACCGGGGTGGTGCCCATCCTGGTCGAGCTGGACGGCGACGTAA"
    write_synthetic_ab1(ab1_path, "colony1_fwd", sanger_seq)
    db.create_artifact(
        project_id=pid,
        folder_id=f_sanger["id"],
        name="colony1_fwd.ab1",
        artifact_type="sanger_ab1",
        seq_tech="sanger",
        file_path=ab1_path,
        viewer_hint="sanger_trace",
        metadata={"length": len(sanger_seq), "note": "Synthetic ABIF v1.x chromatogram"},
    )

    msa_path = art_dir / "kinases_msa.aln"
    msa_path.write_text(_build_demo_msa(), encoding="utf-8")
    msa_art = db.create_artifact(
        project_id=pid,
        folder_id=f_phylo["id"],
        name="kinases_msa.aln",
        artifact_type="msa",
        seq_tech="any",
        file_path=msa_path,
        viewer_hint="msa",
        metadata={"sequences": 5, "description": "MAPK1 / ERK homolog alignment"},
    )

    tree_path = art_dir / "kinases_iqtree.treefile"
    tree_path.write_text(_build_demo_tree(), encoding="utf-8")
    tree_art = db.create_artifact(
        project_id=pid,
        folder_id=f_phylo["id"],
        name="kinases_iqtree.treefile",
        artifact_type="newick",
        seq_tech="any",
        file_path=tree_path,
        viewer_hint="phylotree",
        metadata={"model": "LG+G4", "ufboot": 1000},
    )

    # Wire sample provenance edge (MSA -> iqtree3 -> treefile)
    stdout_p = logs_dir / "demo_iqtree.stdout.log"
    stderr_p = logs_dir / "demo_iqtree.stderr.log"
    stdout_p.write_text("IQ-TREE 3 demo provenance record\nBest-fit model: LG+G4\n", encoding="utf-8")
    stderr_p.write_text("", encoding="utf-8")
    job = db.create_job(
        project_id=pid,
        plugin_id="iqtree3",
        plugin_version="3.1.4",
        resolved_params={"model": "MFP", "ufboot": 1000, "threads": "AUTO"},
        inputs=[("alignment", msa_art["id"])],
        stdout_path=stdout_p,
        stderr_path=stderr_p,
    )
    db.update_job(
        job["id"],
        status="succeeded",
        argv=["iqtree", "-s", "kinases_msa.aln", "-m", "MFP", "-bb", "1000"],
        metrics={"best_model": "LG+G4", "taxa": 5},
        finished_at=utc_now(),
    )
    db.link_job_output(job["id"], "treefile", tree_art["id"])

    deg_path = art_dir / "treated_vs_control.deg.tsv"
    deg_path.write_text(_build_demo_deg(), encoding="utf-8")
    db.create_artifact(
        project_id=pid,
        folder_id=f_ngs["id"],
        name="treated_vs_control.deg.tsv",
        artifact_type="deg_table",
        seq_tech="any",
        file_path=deg_path,
        viewer_hint="de_dashboard",
        metadata={"contrast": "treated vs control", "engine": "DESeq2 (demo)"},
    )

    qc_path = art_dir / "sampleA_fastp.html"
    qc_path.write_text(_build_demo_qc_html(), encoding="utf-8")
    db.create_artifact(
        project_id=pid,
        folder_id=f_ngs["id"],
        name="sampleA_fastp.html",
        artifact_type="html_report",
        seq_tech="illumina",
        file_path=qc_path,
        viewer_hint="html_report",
        metadata={"reads_passed_pct": 96.8, "q30_pct": 93.4},
    )

    vcf_path = art_dir / "sample_variants.vcf"
    vcf_path.write_text(
        "##fileformat=VCFv4.2\n"
        "##source=BCFtools_demo\n"
        "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n"
        "chr1\t428\t.\tG\tA\t94.2\tPASS\tDP=48;AF=0.92;GENE=eGFP\n"
        "chr1\t912\t.\tC\tT\t86.5\tPASS\tDP=41;AF=0.51;GENE=eGFP\n"
        "chr1\t1485\t.\tA\tATG\t72.0\tPASS\tDP=36;AF=0.88;TYPE=INS\n"
        "chr1\t1940\t.\tTTAG\tT\t65.4\tPASS\tDP=33;AF=0.47;TYPE=DEL\n"
        "chr1\t2610\t.\tT\tC\t110.8\tPASS\tDP=55;AF=0.98;GENE=ColE1\n"
        "chr1\t2980\t.\tA\tG\t28.1\tLowQual\tDP=11;AF=0.31\n",
        encoding="utf-8",
    )
    db.create_artifact(
        project_id=pid,
        folder_id=f_ngs["id"],
        name="sample_variants.vcf",
        artifact_type="vcf",
        seq_tech="illumina",
        file_path=vcf_path,
        viewer_hint="table",
        metadata={"caller": "BCFtools (demo)", "variants": 6},
    )

    counts_path = art_dir / "sample_counts.tsv"
    counts_path.write_text(
        "gene\tctrl_1\tctrl_2\tctrl_3\ttreat_1\ttreat_2\ttreat_3\n"
        "ISG15\t110\t124\t105\t1940\t2120\t1860\n"
        "IFIT1\t84\t92\t79\t1180\t1095\t1260\n"
        "MX1\t215\t198\t230\t1920\t2050\t1840\n"
        "CXCL10\t45\t51\t39\t1080\t990\t1145\n"
        "MYC\t1850\t1740\t1920\t360\t395\t340\n"
        "MKI67\t940\t880\t910\t125\t140\t118\n"
        "GAPDH\t4520\t4480\t4610\t4550\t4490\t4580\n"
        "ACTB\t6120\t5980\t6240\t6050\t6190\t6110\n",
        encoding="utf-8",
    )
    db.create_artifact(
        project_id=pid,
        folder_id=f_ngs["id"],
        name="sample_counts.tsv",
        artifact_type="table_tsv",
        seq_tech="illumina",
        file_path=counts_path,
        viewer_hint="table",
        metadata={"kind": "rnaseq_counts", "samples": 6},
    )

    f_struct = db.create_folder(pid, "Protein Structures")

    def _build_helix_pdb(title: str, rot_deg: float = 0.0, shift: tuple[float, float, float] = (0.0, 0.0, 0.0), jitter: float = 0.0) -> str:
        rng_s = random.Random(101)
        res_names = ["ALA", "GLU", "LEU", "LYS", "ALA", "VAL", "GLU", "GLN", "ALA", "LEU", "ILE", "LYS", "ALA", "GLU", "VAL", "LEU", "ARG", "ALA", "GLN", "ALA"]
        rad = math.radians(rot_deg)
        c, s = math.cos(rad), math.sin(rad)
        lines = [
            f"TITLE     {title}",
            "HELIX    1   1 ALA A    1  ALA A   20  1                                  20",
        ]
        atom_id = 1
        for i, res in enumerate(res_names, start=1):
            theta = (i - 1) * math.radians(100.0)
            z_ca = (i - 1) * 1.5
            r_ca = 2.3
            pts = [
                ("N", "N", r_ca * math.cos(theta - 0.35), r_ca * math.sin(theta - 0.35), z_ca - 0.55),
                ("CA", "C", r_ca * math.cos(theta), r_ca * math.sin(theta), z_ca),
                ("C", "C", r_ca * math.cos(theta + 0.35), r_ca * math.sin(theta + 0.35), z_ca + 0.55),
                ("O", "O", (r_ca + 0.6) * math.cos(theta + 0.35), (r_ca + 0.6) * math.sin(theta + 0.35), z_ca + 1.0),
            ]
            bfac = 92.0 - abs(i - 10.5) * 1.8
            for aname, elem, x, y, z in pts:
                if jitter:
                    x += rng_s.uniform(-jitter, jitter)
                    y += rng_s.uniform(-jitter, jitter)
                    z += rng_s.uniform(-jitter, jitter)
                xr = x * c - z * s + shift[0]
                yr = y + shift[1]
                zr = x * s + z * c + shift[2]
                lines.append(
                    f"ATOM  {atom_id:5d}  {aname:<3s} {res:3s} A{i:4d}    {xr:8.3f}{yr:8.3f}{zr:8.3f}  1.00{bfac:6.2f}           {elem}"
                )
                atom_id += 1
        lines.append("TER")
        lines.append("END")
        return "\n".join(lines) + "\n"

    pdb_a = art_dir / "demo_helix_A.pdb"
    pdb_a.write_text(_build_helix_pdb("SYNTHETIC 20-RESIDUE ALPHA HELIX (TARGET A)"), encoding="utf-8")
    db.create_artifact(
        project_id=pid,
        folder_id=f_struct["id"],
        name="demo_helix_A.pdb",
        artifact_type="structure_pdb",
        seq_tech="any",
        file_path=pdb_a,
        viewer_hint="structure_3d",
        metadata={"residues": 20, "chains": ["A"]},
    )

    pdb_b = art_dir / "demo_helix_B.pdb"
    pdb_b.write_text(_build_helix_pdb("SYNTHETIC 20-RESIDUE ALPHA HELIX (MOBILE B, ROTATED)", rot_deg=48.0, shift=(14.0, -6.5, 9.0), jitter=0.22), encoding="utf-8")
    db.create_artifact(
        project_id=pid,
        folder_id=f_struct["id"],
        name="demo_helix_B.pdb",
        artifact_type="structure_pdb",
        seq_tech="any",
        file_path=pdb_b,
        viewer_hint="structure_3d",
        metadata={"residues": 20, "chains": ["A"], "note": "Rotated & slightly perturbed homolog for 3D alignment demo"},
    )

    _ensure_blank_workspace(config, db)
    return pid
