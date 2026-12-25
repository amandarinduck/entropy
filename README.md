git# Entropy

A standalone, **free and open-source (FOSS)** Linux bioinformatics workbench built on **Python FastAPI + React/Vite + SQLite** with isolated plugin hooks—designed to give you a Geneious-style unified workspace **without** cloning bloat, plus live pulling from public databases.

## What's Included

- **Sequence Viewing & Annotation:** Circular & linear SVG plasmid/sequence maps, formatted sequence preview, non-destructive revisioned feature editing stored in SQLite, and one-click **GFF3 / GenBank** export.
- **Sanger Chromatogram Viewer:** Built-in pure-Python binary **ABIF (`.ab1`)** parser + interactive HTML5 Canvas 4-channel trace viewer with Phred Q-score bars, zoom/scroll, and Q≥20 trim bounds.
- **MSA & Phylogenetics:** Color-coded alignment viewport with consensus track + interactive pure-JS Newick tree viewer (phylogram / cladogram, bootstrap support labels).
- **RNA-seq Differential Expression Dashboard:** Interactive SVG volcano plot, MA plot, hover tooltips, filterable DEG table, and CSV export.
- **Public Data Browser:** Live search and one-click import with full provenance from:
  - **NCBI E-utilities** (Nucleotide/GenBank/FASTA, Gene, Protein, GEO)
  - **NCBI Datasets API v2** (Genome assemblies)
  - **UniProt REST API** (Protein FASTA/JSON)
  - **ENA Portal API** (Public FASTQ run metadata & download URLs)
- **Independent Plugin Catalog (26 bundled FOSS manifests):**
  - *Built-in runnable:* `seq-stats` (in-process Python plugin)
  - *Read QC & Trimming:* `fastp`, `fastplong`, `fastqc`, `multiqc`, `nanoplot`, `chopper`
  - *MSA & Trees:* `mafft`, `iqtree3`
  - *Sanger:* `tracy`
  - *NGS Mapping & Assembly:* `minimap2`, `bwa-mem2`, `bcftools`, `flye`, `spades`
  - *Annotation:* `plannotate`, `bakta`
  - *Transcriptomics / DE:* `salmon`, `deseq2` (R script included), `pydeseq2` (Python script included)
  - *Public Data CLI:* `ncbi-datasets`, `sra-tools`
  - *External Desktop GUI Hooks:* `external-igv`, `external-jbrowse2`, `external-aliview`, `external-artemis`
- **Provenance & Security:** Per-project SQLite lineage DAG, loopback-only binding (`127.0.0.1`), random per-session token (HttpOnly cookie), strict `argv` execution (`shell=False`), sandboxed HTML report iframes (`sandbox="allow-scripts"`), and an enforced **FOSS SPDX license gate**.

## Quick Start (Linux)

```bash
# 1. Backend venv
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt

# 2. Build frontend
cd frontend && npm install && npm run build && cd ..

# 3. Launch (auto-opens browser)
.venv/bin/python scripts/run.py

# Optional native desktop window (requires pywebview + GTK/Qt):
.venv/bin/pip install "pywebview[gtk]"
.venv/bin/python scripts/run.py --desktop
```

## Provisioning Heavy CLI Plugins

Heavy tools live outside the app bundle in isolated environments under `~/.local/share/entropy/envs/`. Install **Miniforge** or **micromamba**, then click **Provision Env** on any plugin card in the **Plugins** tab.

## Packaging as a Linux AppImage

```bash
bash scripts/build_appimage.sh
```

Produces `dist/Entropy-x86_64.AppImage` (or a portable tarball if `appimagetool` is not installed).

## Running Tests

```bash
.venv/bin/pytest backend/tests -v
```
