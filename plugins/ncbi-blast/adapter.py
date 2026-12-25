"""Built-in in-process NCBI BLASTn / BLASTp client using the official NCBI BLAST URL API."""

from __future__ import annotations

import json
import re
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import httpx

_APP_PARENT = str(Path(__file__).resolve().parents[2] / "backend")
if _APP_PARENT not in sys.path:
    sys.path.insert(0, _APP_PARENT)

from app.parsers.sequences import parse_sequence_file
from app.plugins.manager import AdapterContext, PluginAdapter

NCBI_BLAST_URL = "https://blast.ncbi.nlm.nih.gov/Blast.cgi"
USER_AGENT = "Entropy/0.1.0 (FOSS desktop bioinformatics workbench)"

_RID_RE = re.compile(r"RID\s*=\s*([A-Z0-9]+)")
_RTOE_RE = re.compile(r"RTOE\s*=\s*(\d+)")
_STATUS_RE = re.compile(r"Status=([A-Z]+)")


def parse_blast_xml(xml_text: str) -> list[dict[str, Any]]:
    """Parse NCBI BLAST XML (BlastOutput) safely into normalized hit rows."""
    if len(xml_text) > 20 * 1024 * 1024:
        raise ValueError("BLAST XML response exceeds 20 MiB safety limit")
    head = xml_text[:4096].upper()
    if "<!ENTITY" in head:
        raise ValueError("Rejected XML containing entity declarations")
    root = ET.fromstring(xml_text)
    query_len = int(root.findtext(".//BlastOutput_query-len") or 1)
    hits_out: list[dict[str, Any]] = []

    for hit in root.findall(".//Hit"):
        acc = hit.findtext("Hit_accession") or hit.findtext("Hit_id") or ""
        title = (hit.findtext("Hit_def") or "").replace("\t", " ").replace("\n", " ").strip()
        subj_len = int(hit.findtext("Hit_len") or 0)
        hsp = hit.find(".//Hsp")
        if hsp is None:
            continue
        ident = int(hsp.findtext("Hsp_identity") or 0)
        aln_len = int(hsp.findtext("Hsp_align-len") or 1)
        q_from = int(hsp.findtext("Hsp_query-from") or 1)
        q_to = int(hsp.findtext("Hsp_query-to") or 1)
        h_from = int(hsp.findtext("Hsp_hit-from") or 1)
        h_to = int(hsp.findtext("Hsp_hit-to") or 1)
        evalue = float(hsp.findtext("Hsp_evalue") or 0.0)
        bit_score = float(hsp.findtext("Hsp_bit-score") or 0.0)

        ident_pct = round((ident / max(aln_len, 1)) * 100.0, 2)
        qcov_pct = round((abs(q_to - q_from) + 1) / max(query_len, 1) * 100.0, 1)
        hits_out.append(
            {
                "accession": acc,
                "title": title[:140],
                "identity_pct": ident_pct,
                "align_len": aln_len,
                "query_cov_pct": min(100.0, qcov_pct),
                "evalue": f"{evalue:.2e}",
                "bit_score": round(bit_score, 1),
                "query_range": f"{q_from}..{q_to}",
                "subject_range": f"{h_from}..{h_to}",
                "subject_len": subj_len,
            }
        )
    return hits_out


class NcbiBlastAdapter(PluginAdapter):
    def validate_inputs(
        self, ctx: AdapterContext, inputs: dict[str, list[Path]], params: dict[str, Any]
    ) -> list[str]:
        errs: list[str] = []
        prog = str(params.get("program", "blastn"))
        db = str(params.get("database", "core_nt"))
        nuc_dbs = {"core_nt", "nt", "refseq_select_rna"}
        prot_dbs = {"swissprot", "pdb", "nr", "refseq_select_prot"}
        if prog in ("blastn", "tblastn") and db in prot_dbs:
            errs.append(f"Program '{prog}' searches nucleotide databases, not protein DB '{db}'.")
        if prog in ("blastp", "blastx") and db in nuc_dbs:
            errs.append(f"Program '{prog}' searches protein databases, not nucleotide DB '{db}'.")
        return errs

    def run_in_process(
        self,
        ctx: AdapterContext,
        inputs: dict[str, list[Path]],
        params: dict[str, Any],
        out_dir: Path,
        log_fn: Any,
    ) -> dict[str, Any]:
        query_path = inputs["query"][0]
        program = str(params.get("program", "blastn"))
        database = str(params.get("database", "core_nt"))
        max_hits = int(params.get("max_hits", 25))
        evalue = float(params.get("evalue", 0.01))
        q_start = int(params.get("query_start", 0))
        q_end = int(params.get("query_end", 0))

        rec = parse_sequence_file(query_path)
        seq = rec.get("sequence", "").strip()
        if not seq:
            raise ValueError(f"No sequence found in {query_path.name}")
        if q_start > 0 and q_end >= q_start:
            seq = seq[q_start - 1 : q_end]
        if len(seq) > 25000:
            log_fn(f"Note: Query is {len(seq):,} residues; trimming to first 25,000 for NCBI remote BLAST.")
            seq = seq[:25000]

        query_fasta = f">{rec.get('id', query_path.stem)}\n{seq}\n"
        log_fn(f"Submitting {program} against NCBI '{database}' ({len(seq):,} residues, E<={evalue}, max_hits={max_hits})...")

        headers = {"User-Agent": USER_AGENT}
        with httpx.Client(timeout=45.0, headers=headers) as client:
            put_resp = client.post(
                NCBI_BLAST_URL,
                data={
                    "CMD": "Put",
                    "PROGRAM": program,
                    "DATABASE": database,
                    "QUERY": query_fasta,
                    "EXPECT": str(evalue),
                    "HITLIST_SIZE": str(max_hits),
                    "TOOL": "Entropy",
                    "EMAIL": "dev@entropy-bio.local",
                },
            )
            put_resp.raise_for_status()
            m_rid = _RID_RE.search(put_resp.text)
            if not m_rid:
                raise RuntimeError("NCBI BLAST did not return a Request ID (RID). Check query format or database.")
            rid = m_rid.group(1)
            m_rtoe = _RTOE_RE.search(put_resp.text)
            rtoe = int(m_rtoe.group(1)) if m_rtoe else 10
            log_fn(f"NCBI BLAST RID: {rid} (estimated wait ~{rtoe}s)")

            # Respect NCBI polling guidelines (initial wait, then >=5s intervals)
            time.sleep(min(max(rtoe, 4), 15))
            status = "WAITING"
            for attempt in range(1, 60):
                chk = client.get(
                    NCBI_BLAST_URL,
                    params={"CMD": "Get", "FORMAT_OBJECT": "SearchInfo", "RID": rid},
                )
                chk.raise_for_status()
                m_st = _STATUS_RE.search(chk.text)
                status = m_st.group(1) if m_st else "UNKNOWN"
                log_fn(f"[poll {attempt}] RID {rid}: {status}")
                if status == "READY":
                    break
                if status in ("FAILED", "UNKNOWN"):
                    raise RuntimeError(f"NCBI BLAST job {rid} ended with status: {status}")
                time.sleep(6)

            if status != "READY":
                raise RuntimeError(f"NCBI BLAST job {rid} timed out while waiting for results.")

            res = client.get(
                NCBI_BLAST_URL,
                params={"CMD": "Get", "FORMAT_TYPE": "XML", "RID": rid},
            )
            res.raise_for_status()

        hits = parse_blast_xml(res.text)
        log_fn(f"Retrieved {len(hits)} BLAST hits for RID {rid}.")

        stem = query_path.stem
        tsv_path = out_dir / f"{stem}_{program}.blast.tsv"
        cols = [
            "accession",
            "title",
            "identity_pct",
            "align_len",
            "query_cov_pct",
            "evalue",
            "bit_score",
            "query_range",
            "subject_range",
            "subject_len",
        ]
        lines = ["\t".join(cols)]
        for h in hits:
            lines.append("\t".join(str(h[c]) for c in cols))
        tsv_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

        metrics = {
            "rid": rid,
            "program": program,
            "database": database,
            "query_length": len(seq),
            "hit_count": len(hits),
            "top_hit": hits[0]["accession"] if hits else None,
            "top_identity_pct": hits[0]["identity_pct"] if hits else None,
            "top_evalue": hits[0]["evalue"] if hits else None,
        }
        json_path = out_dir / f"{stem}_{program}.blast.json"
        json_path.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
        log_fn(f"Wrote {tsv_path.name} and {json_path.name}")
        return metrics
