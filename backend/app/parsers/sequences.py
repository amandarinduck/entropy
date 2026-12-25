"""Pure-Python FASTA, GenBank, and GFF3 parsers plus annotation patch application & export."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

_FORMAT_BY_EXT: dict[str, tuple[str, str, str]] = {
    # ext -> (artifact_type, viewer_hint, default_seq_tech)
    ".fa": ("fasta", "sequence", "any"),
    ".fasta": ("fasta", "sequence", "any"),
    ".fna": ("fasta", "sequence", "any"),
    ".ffn": ("fasta", "sequence", "any"),
    ".faa": ("protein_fasta", "sequence", "any"),
    ".aln": ("msa", "msa", "any"),
    ".gb": ("genbank", "sequence", "any"),
    ".gbk": ("genbank", "sequence", "any"),
    ".gbff": ("genbank", "sequence", "any"),
    ".gff": ("gff3", "table", "any"),
    ".gff3": ("gff3", "table", "any"),
    ".gtf": ("gtf", "table", "any"),
    ".bed": ("bed", "table", "any"),
    ".ab1": ("sanger_ab1", "sanger_trace", "sanger"),
    ".abi": ("sanger_ab1", "sanger_trace", "sanger"),
    ".scf": ("sanger_scf", "sanger_trace", "sanger"),
    ".fastq": ("fastq", "none", "illumina"),
    ".fq": ("fastq", "none", "illumina"),
    ".bam": ("bam", "igv", "any"),
    ".cram": ("cram", "igv", "any"),
    ".vcf": ("vcf", "table", "any"),
    ".nwk": ("newick", "phylotree", "any"),
    ".newick": ("newick", "phylotree", "any"),
    ".tree": ("newick", "phylotree", "any"),
    ".treefile": ("newick", "phylotree", "any"),
    ".html": ("html_report", "html_report", "any"),
    ".htm": ("html_report", "html_report", "any"),
    ".json": ("json_metrics", "table", "any"),
    ".csv": ("table_csv", "table", "any"),
    ".tsv": ("table_tsv", "table", "any"),
    ".txt": ("text", "table", "any"),
    ".pdb": ("structure_pdb", "structure_3d", "any"),
    ".ent": ("structure_pdb", "structure_3d", "any"),
    ".cif": ("structure_cif", "structure_3d", "any"),
    ".mmcif": ("structure_cif", "structure_3d", "any"),
}


def detect_artifact_format(filename: str) -> tuple[str, str, str]:
    """Infer (artifact_type, viewer_hint, default_seq_tech) from filename."""
    lower = filename.lower()
    if lower.endswith((".fastq.gz", ".fq.gz")):
        return ("fastq", "none", "illumina")
    if lower.endswith((".fasta.gz", ".fa.gz", ".fna.gz")):
        return ("fasta", "sequence", "any")
    if lower.endswith(".vcf.gz"):
        return ("vcf", "table", "any")
    if lower.endswith(".deg.tsv") or lower.endswith(".deseq2.tsv") or lower.endswith(".deg.csv"):
        return ("deg_table", "de_dashboard", "any")
    for ext, info in _FORMAT_BY_EXT.items():
        if lower.endswith(ext):
            return info
    return ("unknown", "none", "any")


def parse_fasta_text(text: str, max_records: int = 500) -> list[dict[str, Any]]:
    records: list[dict[str, Any]] = []
    header: str | None = None
    chunks: list[str] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith(">"):
            if header is not None:
                seq = "".join(chunks)
                rid, _, desc = header.partition(" ")
                records.append({"id": rid, "description": desc.strip(), "sequence": seq, "length": len(seq)})
                if len(records) >= max_records:
                    return records
            header = line[1:].strip()
            chunks = []
        else:
            chunks.append(re.sub(r"\s+", "", line))
    if header is not None:
        seq = "".join(chunks)
        rid, _, desc = header.partition(" ")
        records.append({"id": rid, "description": desc.strip(), "sequence": seq, "length": len(seq)})
    return records


def _parse_location(loc_str: str) -> tuple[int, int, int]:
    """Parse a simple GenBank location into 1-based (start, end, strand)."""
    strand = -1 if "complement(" in loc_str else 1
    nums = [int(n) for n in re.findall(r"\d+", loc_str)]
    if not nums:
        return (1, 1, strand)
    return (min(nums), max(nums), strand)


def parse_genbank_text(text: str) -> dict[str, Any]:
    """Lightweight pure-Python GenBank record parser (sequence, topology, features)."""
    locus_id = "record"
    topology = "linear"
    definition = ""
    features: list[dict[str, Any]] = []
    seq_lines: list[str] = []

    section = "header"
    current_feat: dict[str, Any] | None = None
    last_qual: str | None = None
    feat_counter = 0

    for line in text.splitlines():
        if line.startswith("LOCUS"):
            parts = line.split()
            if len(parts) >= 2:
                locus_id = parts[1]
            if "circular" in line.lower():
                topology = "circular"
            continue
        if line.startswith("DEFINITION"):
            definition = line[len("DEFINITION") :].strip()
            continue
        if line.startswith("FEATURES"):
            section = "features"
            continue
        if line.startswith("ORIGIN"):
            if current_feat:
                features.append(current_feat)
                current_feat = None
            section = "origin"
            continue
        if line.startswith("//"):
            break

        if section == "features":
            m_feat = re.match(r"^     ([A-Za-z0-9_'*-]+)\s+(.+)$", line)
            if m_feat:
                if current_feat:
                    features.append(current_feat)
                feat_counter += 1
                ftype, loc = m_feat.group(1), m_feat.group(2).strip()
                start, end, strand = _parse_location(loc)
                current_feat = {
                    "id": f"feat-{feat_counter}",
                    "type": ftype,
                    "start": start,
                    "end": end,
                    "strand": strand,
                    "label": ftype,
                    "qualifiers": {},
                }
                last_qual = None
                continue
            m_qual = re.match(r'^\s+/([A-Za-z0-9_-]+)=(.+)$', line)
            if m_qual and current_feat:
                key = m_qual.group(1)
                val = m_qual.group(2).strip().strip('"')
                current_feat["qualifiers"][key] = val
                last_qual = key
                if key in ("label", "gene", "product", "note") and current_feat["label"] == current_feat["type"]:
                    current_feat["label"] = val[:60]
                continue
            if current_feat and last_qual and line.startswith("                     "):
                cont = line.strip().strip('"')
                current_feat["qualifiers"][last_qual] += cont
                if last_qual in ("label", "gene") and len(current_feat["qualifiers"][last_qual]) <= 60:
                    current_feat["label"] = current_feat["qualifiers"][last_qual]
        elif section == "origin":
            seq_lines.append(re.sub(r"[^A-Za-z*]", "", line).upper())

    if current_feat:
        features.append(current_feat)

    sequence = "".join(seq_lines)
    return {
        "id": locus_id,
        "description": definition,
        "topology": topology,
        "sequence": sequence,
        "length": len(sequence),
        "features": features,
    }


def apply_annotation_edits(
    base_features: list[dict[str, Any]], edits: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """Apply revisioned SQLite annotation_edits patches onto base sequence features."""
    by_id: dict[str, dict[str, Any]] = {f["id"]: dict(f) for f in base_features}
    for edit in edits:
        op = edit.get("op_type")
        patch = edit.get("feature_patch") or {}
        fid = patch.get("id")
        if op == "add" and fid:
            by_id[fid] = {
                "id": fid,
                "type": patch.get("type", "misc_feature"),
                "start": int(patch.get("start", 1)),
                "end": int(patch.get("end", 1)),
                "strand": int(patch.get("strand", 1)),
                "label": patch.get("label", "feature"),
                "qualifiers": patch.get("qualifiers", {}),
                "source": "user",
            }
        elif op == "update" and fid and fid in by_id:
            merged = dict(by_id[fid])
            for key in ("type", "start", "end", "strand", "label", "qualifiers"):
                if key in patch:
                    merged[key] = patch[key]
            by_id[fid] = merged
        elif op == "delete" and fid:
            by_id.pop(fid, None)
    return sorted(by_id.values(), key=lambda f: (int(f["start"]), int(f["end"])))


def parse_sequence_file(path: Path, edits: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Parse FASTA or GenBank file into unified sequence payload for the UI viewer."""
    text = path.read_text(encoding="utf-8", errors="replace")
    lower = path.name.lower()
    if lower.endswith((".gb", ".gbk", ".gbff")) or text.lstrip().startswith("LOCUS "):
        rec = parse_genbank_text(text)
    else:
        recs = parse_fasta_text(text, max_records=20)
        if not recs:
            return {"id": path.stem, "description": "", "topology": "linear", "sequence": "", "length": 0, "features": [], "records": []}
        first = recs[0]
        rec = {
            "id": first["id"],
            "description": first["description"],
            "topology": "linear",
            "sequence": first["sequence"].upper(),
            "length": first["length"],
            "features": [],
            "records": [{"id": r["id"], "description": r["description"], "length": r["length"]} for r in recs],
        }
    rec["base_feature_count"] = len(rec["features"])
    if edits:
        rec["features"] = apply_annotation_edits(rec["features"], edits)
    rec["sequence_stats"] = compute_sequence_stats(rec["sequence"])
    return rec


def compute_sequence_stats(seq: str) -> dict[str, Any]:
    """Compute basic composition metrics on DNA/RNA/protein sequence."""
    s = seq.upper()
    n = len(s)
    if n == 0:
        return {"length": 0, "gc_percent": 0.0, "is_protein": False, "counts": {}}
    counts: dict[str, int] = {}
    for ch in s:
        counts[ch] = counts.get(ch, 0) + 1
    dna_chars = set("ATGCNURYSWKMBDHV")
    non_dna = sum(v for k, v in counts.items() if k not in dna_chars)
    is_protein = non_dna / n > 0.05
    gc_pct = 0.0
    if not is_protein:
        gc = counts.get("G", 0) + counts.get("C", 0)
        gc_pct = round((gc / n) * 100.0, 2)
    return {"length": n, "gc_percent": gc_pct, "is_protein": is_protein, "counts": counts}


def export_gff3(record: dict[str, Any]) -> str:
    """Serialize unified sequence record features to GFF3 format."""
    seq_id = re.sub(r"\s+", "_", record.get("id", "seq"))
    lines = ["##gff-version 3", f"##sequence-region {seq_id} 1 {record.get('length', 1)}"]
    for feat in record.get("features", []):
        strand = "-" if int(feat.get("strand", 1)) < 0 else "+"
        label = str(feat.get("label", feat.get("type", "feature"))).replace(";", ",").replace("=", ":")
        attrs = f"ID={feat.get('id', 'f')};Name={label}"
        lines.append(
            f"{seq_id}\tEntropy\t{feat.get('type', 'misc_feature')}\t"
            f"{int(feat['start'])}\t{int(feat['end'])}\t.\t{strand}\t.\t{attrs}"
        )
    return "\n".join(lines) + "\n"


def export_genbank(record: dict[str, Any]) -> str:
    """Serialize unified sequence record + patched features to GenBank flatfile format."""
    seq_id = re.sub(r"\s+", "_", record.get("id", "seq"))[:16]
    seq = record.get("sequence", "").lower()
    topo = record.get("topology", "linear")
    lines = [
        f"LOCUS       {seq_id:<16} {len(seq):>11} bp    DNA     {topo:<8} SYN",
        f"DEFINITION  {record.get('description', seq_id)}",
        "FEATURES             Location/Qualifiers",
    ]
    for feat in record.get("features", []):
        start = int(feat.get("start", 1))
        end = int(feat.get("end", start))
        loc = f"complement({start}..{end})" if int(feat.get("strand", 1)) < 0 else f"{start}..{end}"
        ftype = str(feat.get("type", "misc_feature"))[:15]
        lines.append(f"     {ftype:<15} {loc}")
        label = str(feat.get("label", ftype))
        lines.append(f'                     /label="{label}"')
        for k, v in (feat.get("qualifiers") or {}).items():
            if k == "label":
                continue
            lines.append(f'                     /{k}="{v}"')
    lines.append("ORIGIN")
    for i in range(0, len(seq), 60):
        chunk = seq[i : i + 60]
        grouped = " ".join(chunk[j : j + 10] for j in range(0, len(chunk), 10))
        lines.append(f"{i + 1:>9} {grouped}")
    lines.append("//")
    return "\n".join(lines) + "\n"


def parse_structure_file(path: Path) -> dict[str, Any]:
    """Parse PDB or mmCIF structure metadata and text payload for 3Dmol.js rendering."""
    text = path.read_text(encoding="utf-8", errors="replace")
    lower = path.name.lower()
    fmt = "cif" if lower.endswith((".cif", ".mmcif")) else "pdb"

    title_parts: list[str] = []
    chains: set[str] = set()
    residues: set[tuple[str, str]] = set()
    atom_count = 0

    if fmt == "pdb":
        for line in text.splitlines():
            rec = line[:6].strip()
            if rec == "TITLE":
                title_parts.append(line[10:].strip())
            elif rec in ("ATOM", "HETATM"):
                atom_count += 1
                ch = line[21:22].strip() or "A"
                resseq = line[22:26].strip()
                if rec == "ATOM":
                    chains.add(ch)
                    residues.add((ch, resseq))
    else:
        for line in text.splitlines():
            s = line.strip()
            if s.startswith("_struct.title"):
                title_parts.append(s.split(None, 1)[-1].strip("'\" "))
            elif s.startswith(("ATOM ", "HETATM ")):
                atom_count += 1
                parts = s.split()
                if len(parts) > 8 and s.startswith("ATOM "):
                    chains.add(parts[6])
                    residues.add((parts[6], parts[8]))

    return {
        "format": fmt,
        "title": " ".join(title_parts).strip() or path.stem,
        "atom_count": atom_count,
        "chains": sorted(chains),
        "residue_count": len(residues),
        "content": text,
    }

