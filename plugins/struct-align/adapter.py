"""Built-in pure-Python Kabsch 3D C-alpha structural alignment plugin (zero external deps)."""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any

_APP_PARENT = str(Path(__file__).resolve().parents[2] / "backend")
if _APP_PARENT not in sys.path:
    sys.path.insert(0, _APP_PARENT)

from app.plugins.manager import AdapterContext, PluginAdapter


def _parse_pdb_atoms(path: Path, chain_filter: str = "") -> tuple[list[dict[str, Any]], list[tuple[float, float, float]]]:
    atoms: list[dict[str, Any]] = []
    chosen_chain = chain_filter.strip()
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if not line.startswith("ATOM  "):
            continue
        chain = line[21:22].strip() or "A"
        if not chosen_chain:
            chosen_chain = chain
        if chain != chosen_chain:
            continue
        atom_name = line[12:16].strip()
        try:
            x = float(line[30:38])
            y = float(line[38:46])
            z = float(line[46:54])
        except ValueError:
            continue
        atoms.append({"line": line, "atom": atom_name, "xyz": (x, y, z), "chain": chain})
    ca = [a["xyz"] for a in atoms if a["atom"] == "CA"]
    return atoms, ca


def _mat_mul(A: list[list[float]], B: list[list[float]]) -> list[list[float]]:
    return [
        [sum(A[i][k] * B[k][j] for k in range(3)) for j in range(3)]
        for i in range(3)
    ]


def _mat_t(A: list[list[float]]) -> list[list[float]]:
    return [[A[j][i] for j in range(3)] for i in range(3)]


def _det3(M: list[list[float]]) -> float:
    return (
        M[0][0] * (M[1][1] * M[2][2] - M[1][2] * M[2][1])
        - M[0][1] * (M[1][0] * M[2][2] - M[1][2] * M[2][0])
        + M[0][2] * (M[1][0] * M[2][1] - M[1][1] * M[2][0])
    )


def _jacobi_eigen_3x3(A: list[list[float]]) -> tuple[list[float], list[list[float]]]:
    """Symmetric 3x3 Jacobi eigendecomposition returning (eigenvalues, eigenvectors as columns)."""
    M = [row[:] for row in A]
    V = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    for _ in range(50):
        # Find largest off-diagonal element
        p, q = 0, 1
        max_off = abs(M[0][1])
        for i, j in ((0, 2), (1, 2)):
            if abs(M[i][j]) > max_off:
                max_off = abs(M[i][j])
                p, q = i, j
        if max_off < 1e-12:
            break
        diff = M[q][q] - M[p][p]
        if abs(M[p][q]) < 1e-15:
            t = 0.0
        else:
            phi = diff / (2.0 * M[p][q])
            t = 1.0 / (abs(phi) + math.sqrt(phi * phi + 1.0))
            if phi < 0:
                t = -t
        c = 1.0 / math.sqrt(1.0 + t * t)
        s = t * c
        tau = s / (1.0 + c)
        h = t * M[p][q]
        M[p][p] -= h
        M[q][q] += h
        M[p][q] = M[q][p] = 0.0
        for r in range(3):
            if r != p and r != q:
                g = M[r][p]
                k = M[r][q]
                M[r][p] = M[p][r] = g - s * (k + g * tau)
                M[r][q] = M[q][r] = k + s * (g - k * tau)
        for r in range(3):
            g = V[r][p]
            k = V[r][q]
            V[r][p] = g - s * (k + g * tau)
            V[r][q] = k + s * (g - k * tau)

    vals = [M[0][0], M[1][1], M[2][2]]
    order = sorted(range(3), key=lambda i: vals[i], reverse=True)
    vals_sorted = [vals[i] for i in order]
    V_sorted = [[V[r][i] for i in order] for r in range(3)]
    return vals_sorted, V_sorted


def _kabsch(
    P: list[tuple[float, float, float]], Q: list[tuple[float, float, float]]
) -> tuple[list[list[float]], tuple[float, float, float], tuple[float, float, float]]:
    """Compute optimal rotation R mapping mobile P onto target Q."""
    n = len(P)
    cp = tuple(sum(p[k] for p in P) / n for k in range(3))
    cq = tuple(sum(q[k] for q in Q) / n for k in range(3))

    # Cross-covariance H = sum (p - cp)(q - cq)^T
    H = [[0.0] * 3 for _ in range(3)]
    for p, q in zip(P, Q):
        dp = (p[0] - cp[0], p[1] - cp[1], p[2] - cp[2])
        dq = (q[0] - cq[0], q[1] - cq[1], q[2] - cq[2])
        for i in range(3):
            for j in range(3):
                H[i][j] += dp[i] * dq[j]

    HtH = _mat_mul(_mat_t(H), H)
    eigvals, V = _jacobi_eigen_3x3(HtH)

    # U columns = (H * V_i) / sigma_i
    HV = _mat_mul(H, V)
    U = [[0.0] * 3 for _ in range(3)]
    for j in range(3):
        sigma = math.sqrt(max(eigvals[j], 0.0))
        if sigma > 1e-9:
            for i in range(3):
                U[i][j] = HV[i][j] / sigma
        else:
            # Orthonormal completion via cross product of first two columns
            if j == 2:
                U[0][2] = U[1][0] * U[2][1] - U[2][0] * U[1][1]
                U[1][2] = U[2][0] * U[0][1] - U[0][0] * U[2][1]
                U[2][2] = U[0][0] * U[1][1] - U[1][0] * U[0][1]

    # R = V * diag(1, 1, d) * U^T so that R @ (p - cp) + cq aligns P -> Q
    R = _mat_mul(V, _mat_t(U))
    if _det3(R) < 0:
        for i in range(3):
            V[i][2] = -V[i][2]
        R = _mat_mul(V, _mat_t(U))

    return R, cp, cq  # type: ignore[return-value]


def _transform(
    xyz: tuple[float, float, float],
    R: list[list[float]],
    cp: tuple[float, float, float],
    cq: tuple[float, float, float],
) -> tuple[float, float, float]:
    dx, dy, dz = xyz[0] - cp[0], xyz[1] - cp[1], xyz[2] - cp[2]
    return (
        R[0][0] * dx + R[0][1] * dy + R[0][2] * dz + cq[0],
        R[1][0] * dx + R[1][1] * dy + R[1][2] * dz + cq[1],
        R[2][0] * dx + R[2][1] * dy + R[2][2] * dz + cq[2],
    )


def _rewrite_pdb_coord(line: str, xyz: tuple[float, float, float], new_chain: str) -> str:
    padded = line.ljust(54)
    return f"{padded[:21]}{new_chain}{padded[22:30]}{xyz[0]:8.3f}{xyz[1]:8.3f}{xyz[2]:8.3f}{padded[54:]}"


class StructAlignAdapter(PluginAdapter):
    def run_in_process(
        self,
        ctx: AdapterContext,
        inputs: dict[str, list[Path]],
        params: dict[str, Any],
        out_dir: Path,
        log_fn: Any,
    ) -> dict[str, Any]:
        target_p = inputs["target"][0]
        mobile_p = inputs["mobile"][0]
        t_chain = str(params.get("target_chain", "")).strip()
        m_chain = str(params.get("mobile_chain", "")).strip()

        log_fn(f"Target structure: {target_p.name}")
        log_fn(f"Mobile structure: {mobile_p.name}")

        t_atoms, t_ca = _parse_pdb_atoms(target_p, t_chain)
        m_atoms, m_ca = _parse_pdb_atoms(mobile_p, m_chain)
        n_aligned = min(len(t_ca), len(m_ca))
        if n_aligned < 3:
            raise ValueError(f"Need at least 3 C-alpha atoms in both structures (found target={len(t_ca)}, mobile={len(m_ca)})")

        log_fn(f"Superposing {n_aligned} paired C-alpha atoms via Kabsch optimal rotation...")
        P = m_ca[:n_aligned]
        Q = t_ca[:n_aligned]
        R, cp, cq = _kabsch(P, Q)

        sq_dists = []
        for p, q in zip(P, Q):
            tp = _transform(p, R, cp, cq)
            d2 = (tp[0] - q[0]) ** 2 + (tp[1] - q[1]) ** 2 + (tp[2] - q[2]) ** 2
            sq_dists.append(d2)

        rmsd = math.sqrt(sum(sq_dists) / n_aligned)
        # TM-score normalization d0(L_target)
        l_target = max(len(t_ca), 15)
        d0 = max(0.5, 1.24 * ((l_target - 15) ** (1.0 / 3.0)) - 1.8) if l_target > 15 else 0.5
        tm_score = sum(1.0 / (1.0 + d2 / (d0 * d0)) for d2 in sq_dists) / len(t_ca)

        out_pdb = out_dir / f"{mobile_p.stem}_on_{target_p.stem}.aligned.pdb"
        pdb_lines = [
            f"TITLE     ENTROPY 3D STRUCTURAL ALIGNMENT: {mobile_p.stem} ON {target_p.stem}",
            f"REMARK   1 CHAIN A = TARGET ({target_p.name}), CHAIN B = SUPERPOSED MOBILE ({mobile_p.name})",
            f"REMARK   2 ALIGNED_CA={n_aligned} RMSD={rmsd:.3f} A  TM_SCORE={tm_score:.4f}",
        ]
        for a in t_atoms:
            pdb_lines.append(_rewrite_pdb_coord(a["line"], a["xyz"], "A"))
        pdb_lines.append("TER")
        for a in m_atoms:
            new_xyz = _transform(a["xyz"], R, cp, cq)
            pdb_lines.append(_rewrite_pdb_coord(a["line"], new_xyz, "B"))
        pdb_lines.append("TER")
        pdb_lines.append("END")
        out_pdb.write_text("\n".join(pdb_lines) + "\n", encoding="utf-8")

        metrics = {
            "target": target_p.name,
            "mobile": mobile_p.name,
            "aligned_ca_pairs": n_aligned,
            "rmsd_angstrom": round(rmsd, 3),
            "tm_score": round(tm_score, 4),
            "target_ca_count": len(t_ca),
            "mobile_ca_count": len(m_ca),
            "output_pdb": out_pdb.name,
        }
        out_json = out_dir / f"{mobile_p.stem}_on_{target_p.stem}.structalign.json"
        out_json.write_text(json.dumps(metrics, indent=2), encoding="utf-8")

        log_fn(f"Aligned {n_aligned} Cα pairs | RMSD = {rmsd:.3f} Å | TM-score = {tm_score:.4f}")
        log_fn(f"Wrote superposed PDB (Chain A=target, Chain B=mobile): {out_pdb.name}")
        return metrics
