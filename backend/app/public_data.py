"""Public bioinformatics database search & fetch module.

Supports live pulls into a Entropy project with full provenance from:
- NCBI E-utilities (genes, nuccore sequences, proteins, GEO datasets)
- NCBI Datasets API v2 (genome assemblies)
- UniProt REST API (reviewed/unreviewed protein sequences & annotations)
- ENA Portal API (public sequencing runs / FASTQ download URLs)
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import quote

import httpx

NCBI_EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
NCBI_DATASETS = "https://api.ncbi.nlm.nih.gov/datasets/v2"
UNIPROT_API = "https://rest.uniprot.org/uniprotkb"
ENA_PORTAL = "https://www.ebi.ac.uk/ena/portal/api/search"
USER_AGENT = "Entropy/0.1.0 (FOSS desktop bioinformatics workbench)"

_SAFE_ACCESSION = re.compile(r"^[A-Za-z0-9_.\-]+$")


def _validate_accession(accession: str) -> str:
    acc = accession.strip()
    if not acc or not _SAFE_ACCESSION.match(acc):
        raise ValueError(f"Invalid accession identifier: '{accession}'")
    return acc


async def search_public_db(source: str, query: str, limit: int = 15) -> list[dict[str, Any]]:
    """Search public genomics/proteomics/dataset repositories and return normalized hits."""
    q = query.strip()
    if not q:
        return []
    limit = max(1, min(limit, 50))
    headers = {"User-Agent": USER_AGENT}

    async with httpx.AsyncClient(timeout=20.0, headers=headers) as client:
        if source in ("ncbi_nuccore", "ncbi_protein", "ncbi_gene", "ncbi_geo"):
            db_map = {
                "ncbi_nuccore": "nuccore",
                "ncbi_protein": "protein",
                "ncbi_gene": "gene",
                "ncbi_geo": "gds",
            }
            db = db_map[source]
            sr = await client.get(
                f"{NCBI_EUTILS}/esearch.fcgi",
                params={"db": db, "term": q, "retmax": limit, "retmode": "json"},
            )
            sr.raise_for_status()
            ids = sr.json().get("esearchresult", {}).get("idlist", [])
            if not ids:
                return []
            sm = await client.get(
                f"{NCBI_EUTILS}/esummary.fcgi",
                params={"db": db, "id": ",".join(ids), "retmode": "json"},
            )
            sm.raise_for_status()
            result = sm.json().get("result", {})
            hits: list[dict[str, Any]] = []
            for uid in ids:
                item = result.get(uid) or {}
                if db == "gene":
                    hits.append(
                        {
                            "source": source,
                            "id": uid,
                            "accession": str(uid),
                            "title": f"{item.get('name', uid)} — {item.get('description', '')}",
                            "organism": (item.get("organism") or {}).get("scientificname", ""),
                            "extra": f"Chr {item.get('chromosome', '?')}",
                            "fetchable": True,
                            "formats": ["json"],
                            "url": f"https://www.ncbi.nlm.nih.gov/gene/{uid}",
                        }
                    )
                elif db == "gds":
                    acc = item.get("accession", uid)
                    hits.append(
                        {
                            "source": source,
                            "id": uid,
                            "accession": acc,
                            "title": item.get("title", acc),
                            "organism": item.get("taxon", ""),
                            "extra": f"{item.get('entrytype', 'GDS')} · {item.get('n_samples', '?')} samples",
                            "fetchable": True,
                            "formats": ["json"],
                            "url": f"https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc={acc}",
                        }
                    )
                else:
                    acc = item.get("accessionversion") or item.get("caption") or uid
                    slen = item.get("slen", 0)
                    unit = "aa" if db == "protein" else "bp"
                    hits.append(
                        {
                            "source": source,
                            "id": uid,
                            "accession": acc,
                            "title": item.get("title", acc),
                            "organism": item.get("organism", ""),
                            "extra": f"{slen:,} {unit}" if slen else "",
                            "fetchable": True,
                            "formats": ["fasta", "genbank"] if db == "nuccore" else ["fasta"],
                            "url": f"https://www.ncbi.nlm.nih.gov/{db}/{acc}",
                        }
                    )
            return hits

        if source == "ncbi_genomes":
            reports: list[dict[str, Any]] = []
            if re.match(r"^(GCF|GCA)_[0-9]+(\.[0-9]+)?$", q, re.IGNORECASE):
                r = await client.get(
                    f"{NCBI_DATASETS}/genome/accession/{_validate_accession(q.upper())}/dataset_report"
                )
                r.raise_for_status()
                reports = r.json().get("reports", [])
            else:
                encoded_taxon = quote(q, safe="")
                r = await client.get(
                    f"{NCBI_DATASETS}/genome/taxon/{encoded_taxon}/dataset_report",
                    params={"page_size": limit},
                )
                if r.status_code == 200:
                    reports = r.json().get("reports", [])
                if not reports and _SAFE_ACCESSION.match(q):
                    r2 = await client.get(
                        f"{NCBI_DATASETS}/genome/accession/{_validate_accession(q.upper())}/dataset_report"
                    )
                    if r2.status_code == 200:
                        reports = r2.json().get("reports", [])
                elif r.status_code != 200 and not reports:
                    r.raise_for_status()
            hits = []
            for rep in reports[:limit]:
                acc = rep.get("accession", "")
                org = (rep.get("organism") or {}).get("organism_name", "")
                info = rep.get("assembly_info") or {}
                stats = rep.get("assembly_stats") or {}
                tlen = int(stats.get("total_sequence_length") or 0)
                hits.append(
                    {
                        "source": source,
                        "id": acc,
                        "accession": acc,
                        "title": f"{info.get('assembly_name', acc)} ({info.get('assembly_level', 'genome')})",
                        "organism": org,
                        "extra": f"{tlen/1e6:.2f} Mb · N50 {int(stats.get('contig_n50') or 0):,} bp" if tlen else "",
                        "fetchable": True,
                        "formats": ["json"],
                        "url": f"https://www.ncbi.nlm.nih.gov/datasets/genome/{acc}/",
                    }
                )
            return hits

        if source == "uniprot":
            r = await client.get(
                f"{UNIPROT_API}/search",
                params={
                    "query": q,
                    "size": limit,
                    "format": "json",
                    "fields": "accession,id,protein_name,organism_name,length,reviewed",
                },
            )
            r.raise_for_status()
            results = r.json().get("results", [])
            hits = []
            for item in results:
                acc = item.get("primaryAccession", "")
                pname = (
                    ((item.get("proteinDescription") or {}).get("recommendedName") or {})
                    .get("fullName", {})
                    .get("value", item.get("uniProtkbId", acc))
                )
                org = (item.get("organism") or {}).get("scientificName", "")
                plen = (item.get("sequence") or {}).get("length", 0)
                reviewed = "Swiss-Prot" if "reviewed" in str(item.get("entryType", "")).lower() else "TrEMBL"
                hits.append(
                    {
                        "source": source,
                        "id": acc,
                        "accession": acc,
                        "title": pname,
                        "organism": org,
                        "extra": f"{plen:,} aa · {reviewed}" if plen else reviewed,
                        "fetchable": True,
                        "formats": ["fasta", "json"],
                        "url": f"https://www.uniprot.org/uniprotkb/{acc}",
                    }
                )
            return hits

        if source == "ena":
            # Support BioProject/study accession (PRJEB/PRJNA/SRP) or free-text query
            ena_q = f'study_accession="{q}" OR run_accession="{q}"' if re.match(r"^(PRJ|SRP|ERP|DRP|SRR|ERR|DRR)", q.upper()) else f'scientific_name="{q}"'
            r = await client.get(
                ENA_PORTAL,
                params={
                    "result": "read_run",
                    "query": ena_q,
                    "fields": "run_accession,study_accession,scientific_name,instrument_platform,library_strategy,fastq_ftp,read_count",
                    "format": "json",
                    "limit": limit,
                },
            )
            r.raise_for_status()
            rows = r.json() if r.text.strip() else []
            hits = []
            for row in rows:
                acc = row.get("run_accession", "")
                plat = row.get("instrument_platform", "")
                strat = row.get("library_strategy", "")
                rc = row.get("read_count", "")
                hits.append(
                    {
                        "source": source,
                        "id": acc,
                        "accession": acc,
                        "title": f"{row.get('study_accession', '')} · {strat} ({plat})",
                        "organism": row.get("scientific_name", ""),
                        "extra": f"{int(rc):,} reads" if str(rc).isdigit() else "",
                        "fetchable": True,
                        "formats": ["json"],
                        "fastq_ftp": row.get("fastq_ftp", ""),
                        "url": f"https://www.ebi.ac.uk/ena/browser/view/{acc}",
                    }
                )
            return hits

        if source == "rcsb_pdb":
            # Support direct 4-char PDB ID or full-text search via RCSB Search API v2
            pdb_ids: list[str] = []
            if re.match(r"^[0-9][A-Za-z0-9]{3}$", q):
                pdb_ids = [q.upper()]
            else:
                payload = {
                    "query": {
                        "type": "terminal",
                        "service": "full_text",
                        "parameters": {"value": q},
                    },
                    "return_type": "entry",
                    "request_options": {"paginate": {"start": 0, "rows": limit}},
                }
                sr = await client.post("https://search.rcsb.org/rcsbsearch/v2/query", json=payload)
                if sr.status_code == 204 or not sr.text.strip():
                    return []
                sr.raise_for_status()
                pdb_ids = [item["identifier"] for item in sr.json().get("result_set", [])[:limit]]

            hits = []
            for pid in pdb_ids:
                title = pid
                extra = "3D Structure"
                try:
                    er = await client.get(f"https://data.rcsb.org/rest/v1/core/entry/{pid}")
                    if er.status_code == 200:
                        ed = er.json()
                        title = (ed.get("struct") or {}).get("title") or pid
                        method = ((ed.get("exptl") or [{}])[0]).get("method", "")
                        res_list = (ed.get("rcsb_entry_info") or {}).get("resolution_combined") or []
                        res_str = f"{res_list[0]:.2f} Å" if res_list else ""
                        extra = " · ".join(x for x in (method, res_str) if x) or "3D Structure"
                except Exception:
                    pass
                hits.append(
                    {
                        "source": "rcsb_pdb",
                        "id": pid,
                        "accession": pid,
                        "title": title,
                        "organism": "",
                        "extra": extra,
                        "fetchable": True,
                        "formats": ["pdb", "cif"],
                        "url": f"https://www.rcsb.org/structure/{pid}",
                    }
                )
            return hits

        if source == "alphafold":
            acc = _validate_accession(q.upper())
            r = await client.get(f"https://alphafold.ebi.ac.uk/api/prediction/{acc}")
            if r.status_code == 404:
                return []
            r.raise_for_status()
            entries = r.json() if isinstance(r.json(), list) else [r.json()]
            hits = []
            for item in entries[:limit]:
                uid = item.get("uniprotAccession") or acc
                hits.append(
                    {
                        "source": "alphafold",
                        "id": uid,
                        "accession": uid,
                        "title": item.get("uniprotDescription") or item.get("entryId") or uid,
                        "organism": item.get("organismScientificName") or "",
                        "extra": f"AlphaFold v{item.get('latestVersion', '?')} · pLDDT {item.get('globalMetricValue', '?')}",
                        "fetchable": True,
                        "formats": ["pdb", "cif"],
                        "url": f"https://alphafold.ebi.ac.uk/entry/{uid}",
                    }
                )
            return hits

    raise ValueError(f"Unsupported public data source: '{source}'")


async def fetch_public_record(
    source: str, accession: str, fmt: str = "fasta"
) -> tuple[str, bytes, str, str, str]:
    """Download a public record as (filename, content_bytes, artifact_type, viewer_hint, source_url)."""
    acc = _validate_accession(accession)
    headers = {"User-Agent": USER_AGENT}

    async with httpx.AsyncClient(timeout=45.0, headers=headers) as client:
        if source == "ncbi_nuccore":
            rettype = "gb" if fmt == "genbank" else "fasta"
            ext = ".gbk" if fmt == "genbank" else ".fasta"
            art_type = "genbank" if fmt == "genbank" else "fasta"
            url = f"{NCBI_EUTILS}/efetch.fcgi"
            r = await client.get(url, params={"db": "nuccore", "id": acc, "rettype": rettype, "retmode": "text"})
            r.raise_for_status()
            return (f"{acc}{ext}", r.content, art_type, "sequence", f"https://www.ncbi.nlm.nih.gov/nuccore/{acc}")

        if source == "ncbi_protein":
            url = f"{NCBI_EUTILS}/efetch.fcgi"
            r = await client.get(url, params={"db": "protein", "id": acc, "rettype": "fasta", "retmode": "text"})
            r.raise_for_status()
            return (f"{acc}.faa", r.content, "protein_fasta", "sequence", f"https://www.ncbi.nlm.nih.gov/protein/{acc}")

        if source == "ncbi_gene":
            r = await client.get(
                f"{NCBI_EUTILS}/esummary.fcgi",
                params={"db": "gene", "id": acc, "retmode": "json"},
            )
            r.raise_for_status()
            return (f"gene_{acc}.json", r.content, "json_metrics", "table", f"https://www.ncbi.nlm.nih.gov/gene/{acc}")

        if source == "ncbi_geo":
            r = await client.get(
                f"{NCBI_EUTILS}/esearch.fcgi",
                params={"db": "gds", "term": acc, "retmode": "json"},
            )
            r.raise_for_status()
            ids = r.json().get("esearchresult", {}).get("idlist", [])
            if ids:
                sm = await client.get(
                    f"{NCBI_EUTILS}/esummary.fcgi",
                    params={"db": "gds", "id": ids[0], "retmode": "json"},
                )
                sm.raise_for_status()
                return (f"{acc}.geo.json", sm.content, "json_metrics", "table", f"https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc={acc}")
            return (f"{acc}.geo.json", r.content, "json_metrics", "table", f"https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc={acc}")

        if source == "ncbi_genomes":
            r = await client.get(f"{NCBI_DATASETS}/genome/accession/{acc}/dataset_report")
            r.raise_for_status()
            return (f"{acc}.assembly.json", r.content, "json_metrics", "table", f"https://www.ncbi.nlm.nih.gov/datasets/genome/{acc}/")

        if source == "uniprot":
            if fmt == "json":
                r = await client.get(f"{UNIPROT_API}/{acc}.json")
                r.raise_for_status()
                return (f"{acc}.uniprot.json", r.content, "json_metrics", "table", f"https://www.uniprot.org/uniprotkb/{acc}")
            r = await client.get(f"{UNIPROT_API}/{acc}.fasta")
            r.raise_for_status()
            return (f"{acc}.faa", r.content, "protein_fasta", "sequence", f"https://www.uniprot.org/uniprotkb/{acc}")

        if source == "ena":
            r = await client.get(
                ENA_PORTAL,
                params={
                    "result": "read_run",
                    "query": f'run_accession="{acc}"',
                    "fields": "run_accession,study_accession,sample_accession,scientific_name,instrument_platform,library_strategy,read_count,base_count,fastq_ftp,fastq_md5",
                    "format": "json",
                },
            )
            r.raise_for_status()
            return (f"{acc}.ena.json", r.content, "json_metrics", "table", f"https://www.ebi.ac.uk/ena/browser/view/{acc}")

        if source == "rcsb_pdb":
            pid = acc.upper()
            ext = ".cif" if fmt == "cif" else ".pdb"
            art_type = "structure_cif" if fmt == "cif" else "structure_pdb"
            r = await client.get(f"https://files.rcsb.org/download/{pid}{ext}")
            r.raise_for_status()
            return (f"{pid}{ext}", r.content, art_type, "structure_3d", f"https://www.rcsb.org/structure/{pid}")

        if source == "alphafold":
            uid = acc.upper()
            meta_r = await client.get(f"https://alphafold.ebi.ac.uk/api/prediction/{uid}")
            meta_r.raise_for_status()
            entries = meta_r.json()
            entry = entries[0] if isinstance(entries, list) and entries else entries
            url = entry.get("cifUrl") if fmt == "cif" else entry.get("pdbUrl")
            if not url or not isinstance(url, str):
                raise ValueError(f"AlphaFold DB did not provide a {fmt} download URL for '{uid}'")
            parsed = httpx.URL(url)
            allowed_af_hosts = {"alphafold.ebi.ac.uk", "storage.googleapis.com"}
            if parsed.scheme != "https" or (parsed.host or "").lower() not in allowed_af_hosts:
                raise ValueError(f"Rejected untrusted AlphaFold download URL host: '{parsed.host}'")
            ext = ".cif" if fmt == "cif" else ".pdb"
            art_type = "structure_cif" if fmt == "cif" else "structure_pdb"
            r = await client.get(url, follow_redirects=False)
            r.raise_for_status()
            if len(r.content) > 50 * 1024 * 1024:
                raise ValueError("Downloaded structure exceeds 50 MiB safety limit")
            return (f"AF-{uid}{ext}", r.content, art_type, "structure_3d", f"https://alphafold.ebi.ac.uk/entry/{uid}")

    raise ValueError(f"Unsupported public data source: '{source}'")
