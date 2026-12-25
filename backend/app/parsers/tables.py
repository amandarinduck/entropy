"""Parsers for TSV/CSV tables, DEG matrices, MSA alignments, and Newick trees."""

from __future__ import annotations

import csv
import io
import json
from pathlib import Path
from typing import Any

from .sequences import parse_fasta_text


def parse_table_file(path: Path, max_rows: int = 500) -> dict[str, Any]:
    """Parse TSV, CSV, VCF, GFF3, or JSON metrics into structured tabular rows."""
    text = path.read_text(encoding="utf-8", errors="replace")
    lower = path.name.lower()

    if lower.endswith(".json"):
        obj = json.loads(text)
        if isinstance(obj, dict):
            rows = [{"key": str(k), "value": json.dumps(v) if isinstance(v, (dict, list)) else str(v)} for k, v in obj.items()]
            return {"columns": ["key", "value"], "rows": rows[:max_rows], "total_rows": len(rows)}
        if isinstance(obj, list) and obj and isinstance(obj[0], dict):
            cols = list(obj[0].keys())
            return {"columns": cols, "rows": obj[:max_rows], "total_rows": len(obj)}
        return {"columns": ["value"], "rows": [{"value": json.dumps(obj)}], "total_rows": 1}

    delimiter = "," if lower.endswith(".csv") else "\t"
    non_comment_lines = [ln for ln in text.splitlines() if ln.strip() and not ln.startswith("##")]
    if not non_comment_lines:
        return {"columns": [], "rows": [], "total_rows": 0}

    # Handle VCF single-hash header line
    if non_comment_lines[0].startswith("#CHROM"):
        non_comment_lines[0] = non_comment_lines[0][1:]
    elif lower.endswith((".gff", ".gff3", ".gtf")):
        non_comment_lines.insert(0, "seqid\tsource\ttype\tstart\tend\tscore\tstrand\tphase\tattributes")
    elif lower.endswith(".bed"):
        non_comment_lines.insert(0, "chrom\tstart\tend\tname\tscore\tstrand")

    reader = csv.DictReader(io.StringIO("\n".join(non_comment_lines)), delimiter=delimiter)
    cols = list(reader.fieldnames or [])
    rows: list[dict[str, Any]] = []
    total = 0
    for row in reader:
        total += 1
        if len(rows) < max_rows:
            rows.append(dict(row))
    return {"columns": cols, "rows": rows, "total_rows": total}


def parse_deg_table(path: Path) -> dict[str, Any]:
    """Normalize DESeq2 / edgeR / PyDESeq2 differential expression TSV/CSV for plotting."""
    raw = parse_table_file(path, max_rows=5000)
    cols = raw["columns"]
    col_map = {c.lower(): c for c in cols}

    def pick(*names: str) -> str | None:
        for n in names:
            if n in col_map:
                return col_map[n]
        return None

    gene_col = pick("gene", "gene_id", "symbol", "id", "") or (cols[0] if cols else None)
    lfc_col = pick("log2foldchange", "logfc", "log2fc")
    padj_col = pick("padj", "fdr", "qvalue", "adj.p.val", "pvalue")
    pval_col = pick("pvalue", "pval", "p.value")
    base_col = pick("basemean", "logcpm", "aveexpr", "mean_expr")

    def to_float(val: Any) -> float | None:
        try:
            f = float(val)
            return None if (f != f) else f
        except (TypeError, ValueError):
            return None

    points: list[dict[str, Any]] = []
    up = down = 0
    for r in raw["rows"]:
        lfc = to_float(r.get(lfc_col)) if lfc_col else None
        padj = to_float(r.get(padj_col)) if padj_col else None
        pval = to_float(r.get(pval_col)) if pval_col else None
        base = to_float(r.get(base_col)) if base_col else None
        status = "ns"
        if lfc is not None and padj is not None and padj < 0.05 and abs(lfc) >= 1.0:
            if lfc > 0:
                status = "up"
                up += 1
            else:
                status = "down"
                down += 1
        points.append(
            {
                "gene": str(r.get(gene_col, "")) if gene_col else "",
                "log2FoldChange": lfc,
                "padj": padj,
                "pvalue": pval,
                "baseMean": base,
                "status": status,
            }
        )

    return {
        "total_genes": len(points),
        "up_count": up,
        "down_count": down,
        "columns": cols,
        "points": points,
    }


def parse_msa_file(path: Path) -> dict[str, Any]:
    """Parse FASTA multiple sequence alignment and compute simple consensus string."""
    records = parse_fasta_text(path.read_text(encoding="utf-8", errors="replace"), max_records=200)
    if not records:
        return {"sequences": [], "alignment_length": 0, "consensus": "", "conservation": []}
    aln_len = max(r["length"] for r in records)
    consensus_chars: list[str] = []
    conservation: list[float] = []
    for col in range(aln_len):
        counts: dict[str, int] = {}
        non_gap = 0
        for r in records:
            ch = r["sequence"][col].upper() if col < r["length"] else "-"
            if ch != "-" and ch != ".":
                counts[ch] = counts.get(ch, 0) + 1
                non_gap += 1
        if not counts:
            consensus_chars.append("-")
            conservation.append(0.0)
        else:
            top_char, top_cnt = max(counts.items(), key=lambda kv: kv[1])
            consensus_chars.append(top_char)
            conservation.append(round(top_cnt / max(len(records), 1), 3))
    return {
        "sequences": [
            {"id": r["id"], "description": r["description"], "sequence": r["sequence"].upper()}
            for r in records
        ],
        "alignment_length": aln_len,
        "consensus": "".join(consensus_chars),
        "conservation": conservation,
    }
