"""Pure-Python binary ABIF (.ab1) Sanger chromatogram parser & synthetic writer."""

from __future__ import annotations

import math
import struct
from pathlib import Path
from typing import Any


def parse_ab1(path: Path) -> dict[str, Any]:
    """Parse an ABIF (.ab1) binary trace file into channels, peaks, bases, and Q-scores.

    Supports standard ABIF v1.x files with zero external dependencies.
    """
    data = path.read_bytes()
    if len(data) < 128 or data[:4] != b"ABIF":
        raise ValueError(f"{path.name} is not a valid ABIF (.ab1) file")

    # Directory entry starts at offset 6 (28 bytes)
    dir_count = struct.unpack(">i", data[18:22])[0]
    dir_offset = struct.unpack(">i", data[26:30])[0]

    tags: dict[tuple[str, int], tuple[int, int, int, int, bytes]] = {}
    for i in range(dir_count):
        base = dir_offset + i * 28
        if base + 28 > len(data):
            break
        name = data[base : base + 4].decode("ascii", errors="replace")
        num, elem_type, elem_size, num_elems, data_size, val_offset, _handle = struct.unpack(
            ">ihhiiii", data[base + 4 : base + 28]
        )
        raw = data[base + 20 : base + 24] if data_size <= 4 else data[val_offset : val_offset + data_size]
        tags[(name, num)] = (elem_type, elem_size, num_elems, data_size, raw)

    def read_shorts(name: str, num: int) -> list[int]:
        entry = tags.get((name, num))
        if not entry:
            return []
        _, _, count, _, raw = entry
        if len(raw) < count * 2:
            count = len(raw) // 2
        return list(struct.unpack(f">{count}h", raw[: count * 2]))

    def read_bytes(name: str, num: int) -> bytes:
        entry = tags.get((name, num))
        return entry[4] if entry else b""

    def read_pstring(name: str, num: int) -> str:
        raw = read_bytes(name, num)
        if not raw:
            return ""
        length = raw[0]
        return raw[1 : 1 + length].decode("latin1", errors="replace")

    order_raw = read_bytes("FWO_", 1)
    channel_order = order_raw.decode("ascii", errors="replace")[:4] if order_raw else "GATC"
    traces: dict[str, list[int]] = {}
    for idx, base_char in enumerate(channel_order):
        ch_num = 9 + idx  # DATA9..DATA12 hold processed dye channels
        vals = read_shorts("DATA", ch_num)
        if not vals:
            vals = read_shorts("DATA", 1 + idx)
        traces[base_char] = vals

    bases_raw = read_bytes("PBAS", 2) or read_bytes("PBAS", 1)
    bases = bases_raw.decode("ascii", errors="replace")
    peak_locs = read_shorts("PLOC", 2) or read_shorts("PLOC", 1)
    q_raw = read_bytes("PCON", 2) or read_bytes("PCON", 1)
    qualities = list(q_raw) if q_raw else [30] * len(bases)

    sample_name = read_pstring("SMPL", 1) or path.stem
    trace_len = max((len(v) for v in traces.values()), default=0)
    mean_q = round(sum(qualities) / len(qualities), 1) if qualities else 0.0

    # Auto-detect suggested trim window (Q >= 20)
    trim_start = 0
    trim_end = len(bases)
    for i, q in enumerate(qualities):
        if q >= 20:
            trim_start = i
            break
    for i in range(len(qualities) - 1, -1, -1):
        if qualities[i] >= 20:
            trim_end = i + 1
            break

    return {
        "sample_name": sample_name,
        "sequence": bases,
        "length": len(bases),
        "trace_length": trace_len,
        "channel_order": channel_order,
        "traces": {b: traces.get(b, []) for b in ("A", "C", "G", "T")},
        "peak_locations": peak_locs,
        "quality_scores": qualities,
        "mean_quality": mean_q,
        "suggested_trim": {"start": trim_start, "end": trim_end},
    }


def write_synthetic_ab1(path: Path, sample_name: str, sequence: str, qualities: list[int] | None = None) -> None:
    """Write a valid minimal ABIF (.ab1) binary file for demo/testing."""
    seq = sequence.upper()
    n = len(seq)
    if qualities is None:
        qualities = []
        for i in range(n):
            if i < 6 or i >= n - 6:
                qualities.append(12 + (i % 7))
            else:
                qualities.append(36 + ((i * 7) % 15))

    step = 10
    trace_len = n * step + 10
    peak_locs = [5 + i * step for i in range(n)]
    channels: dict[str, list[int]] = {b: [18] * trace_len for b in "GATC"}
    for i, base in enumerate(seq):
        if base not in channels:
            continue
        center = peak_locs[i]
        amp = 220 + qualities[i] * 14
        for dx in range(-8, 9):
            pos = center + dx
            if 0 <= pos < trace_len:
                val = int(amp * math.exp(-(dx * dx) / 7.5))
                channels[base][pos] += val
        # Small secondary noise peak at low-quality positions
        if qualities[i] < 20:
            alt = "C" if base == "T" else "T"
            for dx in range(-5, 6):
                pos = center + dx
                if 0 <= pos < trace_len:
                    channels[alt][pos] += int(95 * math.exp(-(dx * dx) / 6.0))

    def pack_shorts(vals: list[int]) -> bytes:
        return struct.pack(f">{len(vals)}h", *vals)

    smpl_bytes = bytes([len(sample_name)]) + sample_name.encode("latin1", errors="replace")
    entries: list[tuple[bytes, int, int, int, int, bytes]] = [
        (b"FWO_", 1, 2, 1, 4, b"GATC"),
        (b"DATA", 9, 4, 2, trace_len, pack_shorts(channels["G"])),
        (b"DATA", 10, 4, 2, trace_len, pack_shorts(channels["A"])),
        (b"DATA", 11, 4, 2, trace_len, pack_shorts(channels["T"])),
        (b"DATA", 12, 4, 2, trace_len, pack_shorts(channels["C"])),
        (b"PBAS", 2, 2, 1, n, seq.encode("ascii")),
        (b"PLOC", 2, 4, 2, n, pack_shorts(peak_locs)),
        (b"PCON", 2, 1, 1, n, bytes(max(0, min(60, q)) for q in qualities)),
        (b"SMPL", 1, 18, 1, len(smpl_bytes), smpl_bytes),
    ]

    header = bytearray(128)
    header[0:4] = b"ABIF"
    struct.pack_into(">h", header, 4, 101)
    # Root directory entry descriptor at offset 6
    header[6:10] = b"tdir"
    struct.pack_into(">ihhiii", header, 10, 1, 1023, 28, len(entries), len(entries) * 28, 0)

    payload = bytearray()
    dir_entries = bytearray()
    cursor = 128
    for tag, num, etype, esize, nelems, raw in entries:
        data_size = len(raw)
        if data_size <= 4:
            padded = raw.ljust(4, b"\x00")
            val_field = padded
        else:
            val_field = struct.pack(">i", cursor)
            payload.extend(raw)
            cursor += data_size
        dir_entries.extend(tag)
        dir_entries.extend(struct.pack(">ihhii", num, etype, esize, nelems, data_size))
        dir_entries.extend(val_field)
        dir_entries.extend(b"\x00\x00\x00\x00")

    dir_offset = cursor
    struct.pack_into(">i", header, 26, dir_offset)
    path.write_bytes(bytes(header) + bytes(payload) + bytes(dir_entries))
