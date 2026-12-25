#!/usr/bin/env python3
"""Entropy PyDESeq2 differential expression runner script."""

import re
import sys
from pathlib import Path

import pandas as pd
from pydeseq2.dds import DeseqDataSet
from pydeseq2.ds import DeseqStats

_IDENT_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,63}$")


def _safe_ident(val: str, label: str) -> str:
    if not _IDENT_RE.match(val):
        raise SystemExit(f"Invalid identifier for {label}: {val!r}")
    return val


def main() -> None:
    if len(sys.argv) < 7:
        raise SystemExit("Usage: run_pydeseq2.py counts.tsv metadata.tsv condition_col ref_level test_level out_dir")
    counts_path, meta_path, cond_col, ref_level, test_level, out_dir = sys.argv[1:7]
    cond_col = _safe_ident(cond_col, "condition_col")
    ref_level = _safe_ident(ref_level, "ref_level")
    test_level = _safe_ident(test_level, "test_level")

    sep_c = "," if counts_path.lower().endswith(".csv") else "\t"
    sep_m = "," if meta_path.lower().endswith(".csv") else "\t"
    counts = pd.read_csv(counts_path, sep=sep_c, index_col=0)
    meta = pd.read_csv(meta_path, sep=sep_m, index_col=0)
    if cond_col not in meta.columns:
        raise SystemExit(f"Condition column not found in metadata: {cond_col}")

    common = [c for c in counts.columns if c in meta.index]
    counts_t = counts[common].round().astype(int).T
    meta = meta.loc[common]

    dds = DeseqDataSet(counts=counts_t, metadata=meta, design_factors=cond_col)
    dds.deseq2()
    stat_res = DeseqStats(dds, contrast=[cond_col, test_level, ref_level])
    stat_res.summary()
    df = stat_res.results_df.reset_index().rename(columns={"index": "gene"})
    df = df.sort_values("padj", na_position="last")

    out_file = Path(out_dir) / f"{test_level}_vs_{ref_level}.deg.tsv"
    df.to_csv(out_file, sep="\t", index=False)
    print(f"Wrote DEG results to {out_file}")


if __name__ == "__main__":
    main()
