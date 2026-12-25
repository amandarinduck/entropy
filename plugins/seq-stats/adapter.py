"""Built-in in-process plugin adapter computing sequence statistics and ORF scan."""

from __future__ import annotations

import html
import json
import sys
from pathlib import Path
from typing import Any

# Ensure app package importable when loaded dynamically
_APP_PARENT = str(Path(__file__).resolve().parents[2] / "backend")
if _APP_PARENT not in sys.path:
    sys.path.insert(0, _APP_PARENT)

from app.parsers.sequences import compute_sequence_stats, parse_sequence_file
from app.plugins.manager import AdapterContext, PluginAdapter


def _count_orfs(seq: str, min_aa: int) -> int:
    s = seq.upper()
    stop_codons = {"TAA", "TAG", "TGA"}
    found = 0
    for frame in range(3):
        in_orf = False
        start_pos = 0
        for i in range(frame, len(s) - 2, 3):
            codon = s[i : i + 3]
            if not in_orf and codon == "ATG":
                in_orf = True
                start_pos = i
            elif in_orf and codon in stop_codons:
                aa_len = (i - start_pos) // 3
                if aa_len >= min_aa:
                    found += 1
                in_orf = False
    return found


class SeqStatsAdapter(PluginAdapter):
    def run_in_process(
        self,
        ctx: AdapterContext,
        inputs: dict[str, list[Path]],
        params: dict[str, Any],
        out_dir: Path,
        log_fn: Any,
    ) -> dict[str, Any]:
        seq_path = inputs["sequence"][0]
        min_aa = int(params.get("min_orf_aa", 50))
        include_html = bool(params.get("include_html_report", True))

        log_fn(f"Parsing sequence file: {seq_path.name}")
        rec = parse_sequence_file(seq_path)
        seq = rec.get("sequence", "")
        stats = compute_sequence_stats(seq)
        orf_count = 0 if stats["is_protein"] else _count_orfs(seq, min_aa)

        metrics = {
            "record_id": rec.get("id", seq_path.stem),
            "length": stats["length"],
            "topology": rec.get("topology", "linear"),
            "is_protein": stats["is_protein"],
            "gc_percent": stats["gc_percent"],
            "feature_count": len(rec.get("features", [])),
            "forward_orfs_ge_min": orf_count,
            "counts": stats["counts"],
        }
        log_fn(f"Length: {stats['length']:,} | GC%: {stats['gc_percent']}% | ORFs (fwd, >={min_aa}aa): {orf_count}")

        stem = seq_path.stem
        json_path = out_dir / f"{stem}.seqstats.json"
        json_path.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
        log_fn(f"Wrote metrics to {json_path.name}")

        if include_html:
            rows = "".join(
                f"<tr><td>{html.escape(str(k))}</td><td>{html.escape(str(v))}</td></tr>"
                for k, v in sorted(stats["counts"].items())
            )
            doc = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sequence Stats — {html.escape(stem)}</title>
<style>
body{{font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;margin:24px;line-height:1.5}}
.cards{{display:flex;gap:12px;flex-wrap:wrap;margin:16px 0}}
.card{{background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:12px 16px;min-width:130px}}
.lbl{{font-size:11px;text-transform:uppercase;color:#64748b;letter-spacing:.04em}}
.val{{font-size:20px;font-weight:700;color:#0f766e}}
table{{border-collapse:collapse;background:#fff;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;min-width:260px}}
th,td{{padding:6px 12px;border-bottom:1px solid #f1f5f9;text-align:left;font-size:13px}}
th{{background:#f1f5f9;color:#334155}}
</style></head><body>
<h2>Sequence Stats: {html.escape(rec.get('id', stem))}</h2>
<p>{html.escape(rec.get('description', ''))}</p>
<div class="cards">
  <div class="card"><div class="lbl">Length</div><div class="val">{stats['length']:,}</div></div>
  <div class="card"><div class="lbl">{'Type' if stats['is_protein'] else 'GC %'}</div><div class="val">{'Protein' if stats['is_protein'] else f"{stats['gc_percent']}%"}</div></div>
  <div class="card"><div class="lbl">Features</div><div class="val">{len(rec.get('features', []))}</div></div>
  <div class="card"><div class="lbl">Fwd ORFs (&ge;{min_aa}aa)</div><div class="val">{orf_count}</div></div>
</div>
<h3>Residue Composition</h3>
<table><thead><tr><th>Symbol</th><th>Count</th></tr></thead><tbody>{rows}</tbody></table>
</body></html>"""
            html_path = out_dir / f"{stem}.seqstats.html"
            html_path.write_text(doc, encoding="utf-8")
            log_fn(f"Wrote HTML report to {html_path.name}")

        return metrics
