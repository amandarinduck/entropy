import React, { useState } from 'react';
import { Download, ExternalLink, Search, Globe } from 'lucide-react';
import { api } from '../api.js';

const SOURCES = [
  { id: 'rcsb_pdb', label: 'RCSB PDB (3D Structures)', placeholder: 'e.g. 1EMA, green fluorescent protein, CRISPR Cas9' },
  { id: 'alphafold', label: 'AlphaFold DB (Predicted 3D)', placeholder: 'UniProt accession, e.g. P28482, P04637' },
  { id: 'ncbi_nuccore', label: 'NCBI Nucleotide / Sequences', placeholder: 'e.g. BRCA1 Homo sapiens, NC_000913.3, GFP' },
  { id: 'ncbi_gene', label: 'NCBI Gene', placeholder: 'e.g. TP53[sym] AND human[orgn]' },
  { id: 'ncbi_genomes', label: 'NCBI Datasets (Genomes)', placeholder: 'e.g. Escherichia coli, GCF_000005845.2' },
  { id: 'uniprot', label: 'UniProt (Proteins)', placeholder: 'e.g. gene:TP53 AND organism_id:9606' },
  { id: 'ncbi_protein', label: 'NCBI Protein', placeholder: 'e.g. Cas9 Streptococcus pyogenes' },
  { id: 'ncbi_geo', label: 'NCBI GEO (Transcriptomics)', placeholder: 'e.g. RNA-seq interferon human' },
  { id: 'ena', label: 'ENA (Public FASTQ Runs)', placeholder: 'e.g. PRJEB38036 or Escherichia coli' },
];

export default function PublicDataBrowser({ projectId, onFetched, notify }) {
  const [source, setSource] = useState('rcsb_pdb');
  const [query, setQuery] = useState('1EMA');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [fetchingId, setFetchingId] = useState(null);
  const [error, setError] = useState('');

  const activeSource = SOURCES.find((s) => s.id === source) || SOURCES[0];

  const handleSearch = async (e) => {
    e?.preventDefault();
    if (!query.trim()) return;
    setLoading(true);
    setError('');
    try {
      const data = await api.searchPublic(source, query, 15);
      setResults(data.results || []);
      if (!(data.results || []).length) setError('No matching records returned.');
    } catch (err) {
      setError(err.message);
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  const handleFetch = async (hit, fmt) => {
    setFetchingId(`${hit.accession}:${fmt}`);
    try {
      const res = await api.fetchPublic(projectId, hit.source, hit.accession, fmt);
      notify(`Imported ${res.artifact.name} into Public Data`);
      onFetched(res.artifact);
    } catch (err) {
      notify(err.message, true);
    } finally {
      setFetchingId(null);
    }
  };

  return (
    <div className="wb-card">
      <div className="wb-card-header">
        <div>
          <h2 className="wb-card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Globe size={18} color="var(--accent)" /> Public Databases
          </h2>
          <p className="wb-card-sub">
            Search and pull genes, genomes, protein sequences, GEO records, and ENA sequencing run metadata directly into your project with full provenance.
          </p>
        </div>
      </div>

      <form onSubmit={handleSearch} className="inline-row" style={{ marginBottom: 14 }}>
        <select
          className="select"
          style={{ maxWidth: 250 }}
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            setResults([]);
            setError('');
          }}
        >
          {SOURCES.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </select>
        <input
          className="input"
          style={{ flex: 1, minWidth: 240 }}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={activeSource.placeholder}
        />
        <button className="btn btn-primary" type="submit" disabled={loading}>
          <Search size={14} /> {loading ? 'Searching...' : 'Search'}
        </button>
      </form>

      <div className="inline-row" style={{ marginBottom: 14 }}>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Quick examples:</span>
        <button className="btn btn-sm" onClick={() => { setSource('rcsb_pdb'); setQuery('1EMA'); }}>
          GFP 3D (1EMA)
        </button>
        <button className="btn btn-sm" onClick={() => { setSource('alphafold'); setQuery('P28482'); }}>
          AlphaFold MAPK1
        </button>
        <button className="btn btn-sm" onClick={() => { setSource('ncbi_genomes'); setQuery('GCF_000005845.2'); }}>
          E. coli K-12 Genome
        </button>
        <button className="btn btn-sm" onClick={() => { setSource('ncbi_nuccore'); setQuery('NM_000546.6'); }}>
          TP53 RefSeq mRNA
        </button>
        <button className="btn btn-sm" onClick={() => { setSource('uniprot'); setQuery('P28482'); }}>
          MAPK1 Protein
        </button>
      </div>

      {error && (
        <div style={{ padding: 10, borderRadius: 6, background: 'var(--amber-soft)', color: 'var(--amber)', marginBottom: 12, fontSize: 12.5 }}>
          {error}
        </div>
      )}

      {results.length > 0 && (
        <div className="data-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Accession</th>
                <th>Title</th>
                <th>Organism</th>
                <th>Details</th>
                <th>Import</th>
              </tr>
            </thead>
            <tbody>
              {results.map((hit) => (
                <tr key={`${hit.source}-${hit.accession}`}>
                  <td>
                    <a href={hit.url} target="_blank" rel="noreferrer" style={{ color: 'var(--blue)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      {hit.accession} <ExternalLink size={11} />
                    </a>
                  </td>
                  <td style={{ fontFamily: 'var(--font-sans)', maxWidth: 340, whiteSpace: 'normal' }}>{hit.title}</td>
                  <td style={{ fontFamily: 'var(--font-sans)', fontStyle: 'italic' }}>{hit.organism || '—'}</td>
                  <td>{hit.extra || '—'}</td>
                  <td>
                    <div className="inline-row">
                      {(hit.formats || ['fasta']).map((fmt) => (
                        <button
                          key={fmt}
                          className="btn btn-sm btn-primary"
                          disabled={fetchingId === `${hit.accession}:${fmt}`}
                          onClick={() => handleFetch(hit, fmt)}
                        >
                          <Download size={12} /> {fmt.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && results.length === 0 && !error && (
        <div className="empty-state">
          <Globe size={28} strokeWidth={1.5} />
          <div>Select a database and run a live query to pull records into your workspace.</div>
          <div style={{ fontSize: 11.5 }}>
            For multi-GB bulk downloads (genomes/FASTQs), use the <strong>ncbi-datasets</strong> or <strong>sra-tools</strong> plugins in the Plugins tab.
          </div>
        </div>
      )}
    </div>
  );
}
