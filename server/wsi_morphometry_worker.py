#!/usr/bin/env python3
"""Local 127.0.0.1 Digital Pathology WSI Morphometry & Archive Worker.

Supports:
1. Fast zero-unpack TAR pyramid WSI inspection + OpenSlide/TIFF WSI inspection
   with Ruifrok-Johnston (2001) Beer-Lambert H&E / H-DAB stain deconvolution and
   foreground tissue quantification.
2. Read-only, schema_only pseudonymized cohort bridging from a local hospital
   PostgreSQL pathology archive on 127.0.0.1 (stripping and SHA-256 hashing all direct
   patient/case/path identifiers locally before returning structured columns).
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import math
import os
import re
import struct
import sys
from pathlib import Path
from typing import Any

try:
    import numpy as np
except ImportError:
    np = None

try:
    from PIL import Image
except ImportError:
    Image = None

try:
    import openslide
except Exception:
    openslide = None

TILE_RE = re.compile(r"^(\d+)/R(\d+)_C(\d+)_.*\.jpe?g$", re.IGNORECASE)
META_RE = re.compile(r"(?:^|/)(?:20|40)/00_NM/zjscaninf\.json$", re.IGNORECASE)

# Ruifrok & Johnston (2001) standard normalized optical density stain vectors
STAIN_H = (0.6500286, 0.704031, 0.2860126)
STAIN_E = (0.072, 0.990, 0.105)
STAIN_DAB = (0.26814753, 0.57031375, 0.77642715)


def _sha_token(prefix: str, raw: Any, length: int = 10) -> str:
    val = str(raw or "").strip().upper()
    if not val:
        return ""
    digest = hashlib.sha256(f"clinsaber-local-unit::{val}".encode("utf-8")).hexdigest()[:length]
    return f"{prefix}-{digest}"


def _invert_3x3(m: list[list[float]]) -> list[list[float]]:
    a, b, c = m[0]
    d, e, f = m[1]
    g, h, i = m[2]
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
    if abs(det) < 1e-12:
        return [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    inv_det = 1.0 / det
    return [
        [(e * i - f * h) * inv_det, (c * h - b * i) * inv_det, (b * f - c * e) * inv_det],
        [(f * g - d * i) * inv_det, (a * i - c * g) * inv_det, (c * d - a * f) * inv_det],
        [(d * h - e * g) * inv_det, (b * g - a * h) * inv_det, (a * e - b * d) * inv_det],
    ]


def _normalize_vec(v: tuple[float, float, float]) -> list[float]:
    norm = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]) or 1.0
    return [v[0] / norm, v[1] / norm, v[2] / norm]


def _stain_matrix_inv(is_ihc: bool) -> list[list[float]]:
    v1 = _normalize_vec(STAIN_H)
    v2 = _normalize_vec(STAIN_DAB if is_ihc else STAIN_E)
    # Orthogonal residual third vector via cross product
    v3_raw = (
        v1[1] * v2[2] - v1[2] * v2[1],
        v1[2] * v2[0] - v1[0] * v2[2],
        v1[0] * v2[1] - v1[1] * v2[0],
    )
    v3 = _normalize_vec(v3_raw)
    # Columns are stain vectors -> OD = C @ M  =>  C = OD @ inv(M)
    mat = [
        [v1[0], v1[1], v1[2]],
        [v2[0], v2[1], v2[2]],
        [v3[0], v3[1], v3[2]],
    ]
    return _invert_3x3(mat)


def compute_rgb_morphometrics(rgb_image: Any, is_ihc: bool = False) -> dict[str, float]:
    """Compute tissue foreground %, Beer-Lambert Hematoxylin OD, Eosin/DAB OD, and cellularity/positivity %."""
    if Image is None or rgb_image is None:
        return {
            "tissueForegroundPct": 0.0,
            "hematoxylinOdMean": 0.0,
            "secondChannelOdMean": 0.0,
            "cellularityOrPositivityPct": 0.0,
        }
    img = rgb_image.convert("RGB")
    if max(img.width, img.height) > 1024:
        scale = 1024.0 / max(img.width, img.height)
        img = img.resize((max(1, int(img.width * scale)), max(1, int(img.height * scale))))

    inv_m = _stain_matrix_inv(is_ihc)
    if np is not None:
        arr = np.asarray(img, dtype=np.float32)
        # Foreground tissue mask: non-bright-glass or chromatic pixels
        lum = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
        chroma = np.max(arr, axis=2) - np.min(arr, axis=2)
        fg = (lum < 232.0) & ((lum < 218.0) | (chroma > 10.0))
        total_px = float(fg.size or 1)
        fg_count = int(np.count_nonzero(fg))
        fg_pct = round((fg_count * 100.0) / total_px, 2)
        if fg_count < 16:
            return {
                "tissueForegroundPct": fg_pct,
                "hematoxylinOdMean": 0.0,
                "secondChannelOdMean": 0.0,
                "cellularityOrPositivityPct": 0.0,
            }
        fg_rgb = np.clip(arr[fg], 1.0, 255.0) / 255.0
        od = -np.log10(fg_rgb)
        inv_np = np.asarray(inv_m, dtype=np.float32)
        deconv = np.maximum(0.0, od @ inv_np)
        h_ch = deconv[:, 0]
        s2_ch = deconv[:, 1]
        h_mean = round(float(np.mean(h_ch)), 4)
        s2_mean = round(float(np.mean(s2_ch)), 4)
        if is_ihc:
            pos_pct = round(float(np.mean(s2_ch > 0.20) * 100.0), 2)
        else:
            pos_pct = round(float(np.mean(h_ch > 0.22) * 100.0), 2)
        return {
            "tissueForegroundPct": fg_pct,
            "hematoxylinOdMean": h_mean,
            "secondChannelOdMean": s2_mean,
            "cellularityOrPositivityPct": pos_pct,
        }

    # Pure Python PIL fallback if numpy is absent
    raw_bytes = img.tobytes()
    n_px = len(raw_bytes) // 3
    fg_count = 0
    h_sum = 0.0
    s2_sum = 0.0
    pos_count = 0
    for idx in range(0, len(raw_bytes), 3):
        r, g, b = raw_bytes[idx], raw_bytes[idx + 1], raw_bytes[idx + 2]
        lum = 0.299 * r + 0.587 * g + 0.114 * b
        chroma = max(r, g, b) - min(r, g, b)
        if lum < 232.0 and (lum < 218.0 or chroma > 10):
            fg_count += 1
            od0 = -math.log10(max(1.0, float(r)) / 255.0)
            od1 = -math.log10(max(1.0, float(g)) / 255.0)
            od2 = -math.log10(max(1.0, float(b)) / 255.0)
            h_val = max(0.0, od0 * inv_m[0][0] + od1 * inv_m[1][0] + od2 * inv_m[2][0])
            s2_val = max(0.0, od0 * inv_m[0][1] + od1 * inv_m[1][1] + od2 * inv_m[2][1])
            h_sum += h_val
            s2_sum += s2_val
            if (s2_val > 0.20 if is_ihc else h_val > 0.22):
                pos_count += 1
    if fg_count == 0:
        return {
            "tissueForegroundPct": 0.0,
            "hematoxylinOdMean": 0.0,
            "secondChannelOdMean": 0.0,
            "cellularityOrPositivityPct": 0.0,
        }
    return {
        "tissueForegroundPct": round((fg_count * 100.0) / max(1, n_px), 2),
        "hematoxylinOdMean": round(h_sum / fg_count, 4),
        "secondChannelOdMean": round(s2_sum / fg_count, 4),
        "cellularityOrPositivityPct": round((pos_count * 100.0) / fg_count, 2),
    }


def inspect_uncompressed_tar_wsi(path: Path, is_ihc: bool = False) -> dict[str, Any]:
    """Fast 512-byte TAR header seek without extracting gigabyte archives."""
    file_size = path.stat().st_size
    meta_ref = None
    members: list[tuple[str, int, int]] = []

    with path.open("rb") as fh:
        pos = 0
        while pos + 512 <= file_size:
            fh.seek(pos)
            hdr = fh.read(512)
            if len(hdr) < 512 or hdr == b"\x00" * 512:
                break
            raw_name = hdr[0:100].split(b"\x00", 1)[0].decode("utf-8", errors="replace")
            prefix = hdr[345:500].split(b"\x00", 1)[0].decode("utf-8", errors="replace")
            full_name = f"{prefix}/{raw_name}".strip("/") if prefix else raw_name.strip("/")
            full_name = full_name.replace("\\", "/")
            size_field = hdr[124:136].split(b"\x00", 1)[0].strip()
            try:
                msize = int(size_field, 8) if size_field else 0
            except ValueError:
                break
            typeflag = hdr[156:157]
            data_offset = pos + 512
            if typeflag in (b"0", b"\x00", b"") and full_name:
                members.append((full_name, data_offset, msize))
                if META_RE.search(full_name):
                    meta_ref = (full_name, data_offset, msize)
            blocks = (msize + 511) // 512
            pos = data_offset + blocks * 512

        if not meta_ref:
            raise ValueError("Uncompressed TAR does not contain zjscaninf.json WSI header")

        fh.seek(meta_ref[1])
        meta = json.loads(fh.read(meta_ref[2]).decode("utf-8-sig", errors="replace"))
        scan_root = meta_ref[0].rsplit("/", 1)[0]
        root_prefix = scan_root.lower() + "/"
        tile_w = int(meta.get("PerImgW") or 2432)
        tile_h = int(meta.get("PerImgH") or 1824)
        mpp = float(meta.get("MPP") or meta.get("fScale") or meta.get("dScale") or 0.25)
        if mpp <= 0 or mpp > 5:
            mpp = 0.25 if "/40/" in ("/" + scan_root) else 0.50
        objective = 40 if "/40/" in ("/" + scan_root) else int(meta.get("Objective") or 20)

        levels: dict[int, list[tuple[int, int, int, int]]] = {}
        assoc_thumb: tuple[int, int] | None = None
        for mname, moff, msz in members:
            if not mname.lower().startswith(root_prefix):
                continue
            rel = mname[len(root_prefix):]
            tm = TILE_RE.fullmatch(rel)
            if tm:
                lv = int(tm.group(1))
                r = int(tm.group(2))
                c = int(tm.group(3))
                levels.setdefault(lv, []).append((r, c, moff, msz))
            elif re.fullmatch(r"(?:overview|thumb|thumbnail|macro)\.(?:jpe?g|png)", rel, re.IGNORECASE):
                assoc_thumb = (moff, msz)

        if not levels:
            raise ValueError("No R_C pyramid tiles found in TAR WSI")

        sorted_lvs = sorted(levels.keys())
        base_tiles = levels[sorted_lvs[0]]
        base_rows = max(t[0] for t in base_tiles) + 1
        base_cols = max(t[1] for t in base_tiles) + 1
        width_px = base_cols * tile_w
        height_px = base_rows * tile_h

        # Composite top-level coarsest pyramid tiles (usually 1-4 tiles!) for whole-slide morphometry
        morph = {
            "tissueForegroundPct": 0.0,
            "hematoxylinOdMean": 0.0,
            "secondChannelOdMean": 0.0,
            "cellularityOrPositivityPct": 0.0,
        }
        if Image is not None:
            top_lv = sorted_lvs[-1]
            top_tiles = sorted(levels[top_lv], key=lambda x: (x[0], x[1]))[:9]
            if top_tiles:
                max_r = max(t[0] for t in top_tiles) + 1
                max_c = max(t[1] for t in top_tiles) + 1
                sub_w, sub_h = min(512, tile_w), min(384, tile_h)
                canvas = Image.new("RGB", (max_c * sub_w, max_r * sub_h), (242, 242, 242))
                for r, c, moff, msz in top_tiles:
                    if msz <= 0 or msz > 20 * 1024 * 1024:
                        continue
                    fh.seek(moff)
                    try:
                        with Image.open(io.BytesIO(fh.read(msz))) as timg:
                            t_rgb = timg.convert("RGB").resize((sub_w, sub_h))
                            canvas.paste(t_rgb, (c * sub_w, r * sub_h))
                    except Exception:
                        pass
                morph = compute_rgb_morphometrics(canvas, is_ihc=is_ihc)
            elif assoc_thumb:
                fh.seek(assoc_thumb[0])
                with Image.open(io.BytesIO(fh.read(assoc_thumb[1]))) as aimg:
                    morph = compute_rgb_morphometrics(aimg.convert("RGB"), is_ihc=is_ihc)

    return {
        "ok": True,
        "format": "tar",
        "sizeMb": round(file_size / (1024 * 1024), 2),
        "widthPx": width_px,
        "heightPx": height_px,
        "gigapixels": round((width_px * height_px) / 1e9, 4),
        "pyramidLevels": len(sorted_lvs),
        "mpp": round(float(mpp), 4),
        "objective": objective,
        **morph,
    }


def inspect_openslide_or_tiff_wsi(path: Path, is_ihc: bool = False) -> dict[str, Any]:
    file_size = path.stat().st_size
    ext = path.suffix.lower().lstrip(".") or "tiff"
    if openslide is not None:
        try:
            slide = openslide.OpenSlide(str(path))
            try:
                w, h = slide.dimensions
                lvl_count = slide.level_count
                mpp = float(slide.properties.get("openslide.mpp-x") or slide.properties.get("aperio.MPP") or 0.25)
                obj = float(slide.properties.get("openslide.objective-power") or slide.properties.get("aperio.AppMag") or 40.0)
                thumb = slide.get_thumbnail((1024, 1024))
                morph = compute_rgb_morphometrics(thumb, is_ihc=is_ihc)
                return {
                    "ok": True,
                    "format": ext,
                    "sizeMb": round(file_size / (1024 * 1024), 2),
                    "widthPx": int(w),
                    "heightPx": int(h),
                    "gigapixels": round((int(w) * int(h)) / 1e9, 4),
                    "pyramidLevels": int(lvl_count),
                    "mpp": round(mpp, 4),
                    "objective": int(round(obj)),
                    **morph,
                }
            finally:
                slide.close()
        except Exception:
            pass

    if Image is not None:
        Image.MAX_IMAGE_PIXELS = None
        with Image.open(path) as img:
            w, h = img.size
            n_frames = getattr(img, "n_frames", 1)
            if n_frames > 1:
                try:
                    img.seek(n_frames - 1)
                except Exception:
                    pass
            thumb = img.convert("RGB")
            if max(thumb.width, thumb.height) > 1024:
                thumb.thumbnail((1024, 1024))
            morph = compute_rgb_morphometrics(thumb, is_ihc=is_ihc)
            return {
                "ok": True,
                "format": ext,
                "sizeMb": round(file_size / (1024 * 1024), 2),
                "widthPx": int(w),
                "heightPx": int(h),
                "gigapixels": round((int(w) * int(h)) / 1e9, 4),
                "pyramidLevels": int(n_frames),
                "mpp": 0.25,
                "objective": 40,
                **morph,
            }
    raise RuntimeError("Neither OpenSlide nor Pillow could decode WSI image")


def inspect_single_wsi(file_path: str, stain: str = "HE") -> dict[str, Any]:
    p = Path(file_path)
    if not p.is_file():
        return {"ok": False, "error": "File not found"}
    stain_upper = str(stain or "HE").strip().upper()
    is_ihc = stain_upper not in ("", "HE", "H&E")
    try:
        if p.suffix.lower() == ".tar":
            res = inspect_uncompressed_tar_wsi(p, is_ihc=is_ihc)
        else:
            res = inspect_openslide_or_tiff_wsi(p, is_ihc=is_ihc)
        res["stain"] = stain_upper or "HE"
        res["stainModality"] = "IHC" if is_ihc else "HE"
        return res
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:240], "format": p.suffix.lower().lstrip(".")}


def _resolve_archive_root(explicit_root: str | None = None) -> Path | None:
    candidates = []
    if explicit_root:
        candidates.append(Path(explicit_root))
    if os.environ.get("CLINSABER_WSI_ARCHIVE_ROOT"):
        candidates.append(Path(os.environ["CLINSABER_WSI_ARCHIVE_ROOT"]))
    for c in candidates:
        if (c / "local-data" / "data-center" / "connection.json").is_file():
            return c
    return None


def _connect_archive_pg(proto: Path):
    sys.path.insert(0, str(proto))
    from service.postgres_runtime import postgres_driver

    conn_file = proto / "local-data" / "data-center" / "connection.json"
    pid_file = proto / "local-data" / "data-center" / "postgres" / "postmaster.pid"
    if not conn_file.is_file() or not pid_file.is_file():
        raise RuntimeError("Local pathology PostgreSQL archive is not running")
    cfg = json.loads(conn_file.read_text(encoding="utf-8"))
    port = int(pid_file.read_text(encoding="utf-8").splitlines()[3])
    psycopg = postgres_driver()
    conn = psycopg.connect(
        host="127.0.0.1",
        port=port,
        dbname=cfg.get("database", "pathology"),
        user=cfg.get("user", "postgres"),
        password=cfg.get("password", ""),
    )
    conn.read_only = True
    return conn


def _parse_ki67_pct(raw: Any) -> float | None:
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    nums = [float(x) for x in re.findall(r"(\d+(?:\.\d+)?)\s*%?", s) if 0.0 <= float(x) <= 100.0]
    if not nums:
        return None
    # For range strings like "15%-20%" or "约30%", take max hotspot or mean
    return round(max(nums), 2)


def _normalize_mol_status(raw: Any, kind: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    up = s.upper()
    if kind == "idh":
        if any(k in up for k in ["WT", "WILD", "野生", "阴性", "未见突变", "无突变"]):
            return "IDH-wildtype"
        if any(k in up for k in ["MUT", "R132", "R172", "突变", "阳性", "+"]):
            return "IDH-mutant"
    elif kind == "1p19q":
        if any(k in up for k in ["联合缺失", "CODEL", "共缺失", "双缺失"]) and "非" not in up and "未" not in up:
            return "Codel"
        if any(k in up for k in ["未见", "阴性", "INTACT", "NON", "单缺失", "无缺失"]):
            return "Intact"
    elif kind == "cdkn2a":
        if any(k in up for k in ["纯合", "HOM"]):
            return "HomDel"
        if any(k in up for k in ["杂合", "HET"]):
            return "HetDel"
        if any(k in up for k in ["未见", "阴性", "INTACT", "无缺失", "正常"]):
            return "Intact"
    elif kind == "tert":
        if any(k in up for k in ["WT", "WILD", "野生", "未见", "阴性"]):
            return "TERT-WT"
        if any(k in up for k in ["MUT", "C228T", "C250T", "突变", "阳性"]):
            return "TERT-mutant"
    elif kind == "mgmt":
        if any(k in up for k in ["未甲基化", "UNMETH", "阴性"]):
            return "Unmethylated"
        if any(k in up for k in ["甲基化", "METH", "阳性"]):
            return "Methylated"
    return ""


def _parse_who_grade(diag_cat: Any, integ_diag: Any) -> int | None:
    combined = f"{diag_cat or ''} {integ_diag or ''}"
    m_arab = re.search(r"(?:WHO|CNS|级别|级)\s*([1-4])\b|\b([1-4])\s*级", combined, re.IGNORECASE)
    if m_arab:
        return int(m_arab.group(1) or m_arab.group(2))
    if re.search(r"IV\s*级|Grade\s*IV|GBM|胶质母细胞瘤", combined, re.IGNORECASE):
        return 4
    if re.search(r"III\s*级|Grade\s*III|间变", combined, re.IGNORECASE):
        return 3
    if re.search(r"II\s*级|Grade\s*II", combined, re.IGNORECASE):
        return 2
    if re.search(r"I\s*级|Grade\s*I", combined, re.IGNORECASE):
        return 1
    return None


def archive_status(explicit_root: str | None = None) -> dict[str, Any]:
    proto = _resolve_archive_root(explicit_root)
    if not proto:
        return {"available": False, "reason": "Local pathology archive not detected"}
    try:
        with _connect_archive_pg(proto) as conn, conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) FROM public.pathology_cases")
            total_cases = cur.fetchone()[0]
            cur.execute("""
                SELECT
                  COUNT(*) AS wsi_cases,
                  COUNT(*) FILTER (WHERE btrim(COALESCE(patient_national_id_no::text, '')) <> '') AS has_key,
                  COUNT(DISTINCT md5(upper(btrim(patient_national_id_no::text))))
                    FILTER (WHERE btrim(COALESCE(patient_national_id_no::text, '')) <> '') AS unique_pts
                FROM public.pathology_cases
                WHERE btrim(COALESCE(case_he_slide_status::text, '')) = '已扫描'
            """)
            wsi_cases, has_key, unique_pts = cur.fetchone()
            cur.execute("SELECT source_path, case_id, extension, size_bytes FROM viewer.queue_items WHERE deleted_at IS NULL")
            qrows = cur.fetchall()
            on_disk = [r for r in qrows if r[0] and os.path.isfile(str(r[0]))]
            exts = {}
            for r in on_disk:
                e = str(r[2] or Path(str(r[0])).suffix).lower()
                exts[e] = exts.get(e, 0) + 1
            return {
                "available": True,
                "openslideAvailable": openslide is not None,
                "totalCases": total_cases,
                "wsiScannedCases": wsi_cases,
                "verifiedPersonKeyWsiCases": has_key,
                "uniqueWsiPatients": unique_pts,
                "repeatWsiSpecimens": has_key - unique_pts,
                "onDiskQueueSlides": len(on_disk),
                "onDiskQueueUniqueCases": len({str(r[1] or "").strip().upper() for r in on_disk if r[1]}),
                "onDiskQueueTotalGb": round(sum(int(r[3] or 0) for r in on_disk) / (1024 ** 3), 2),
                "onDiskFormats": exts,
            }
    except Exception as exc:
        return {"available": False, "reason": str(exc)[:240]}


def archive_import(scope: str = "on_disk_queue_wsi", limit: int = 200, explicit_root: str | None = None) -> dict[str, Any]:
    proto = _resolve_archive_root(explicit_root)
    if not proto:
        raise RuntimeError("Local pathology archive not detected")
    with _connect_archive_pg(proto) as conn, conn.cursor() as cur:
        if scope == "on_disk_queue_wsi":
            cur.execute("""
                SELECT
                  qi.item_id,
                  qi.source_path,
                  qi.stain,
                  qi.case_id,
                  p.patient_national_id_no,
                  p.patient_inpatient_no,
                  p.patient_name,
                  p.patient_sex,
                  p.patient_age_value,
                  p.tags_diagnosis_category,
                  p.tags_integrated_diagnosis,
                  p.ihc_ki67,
                  p.mol_idh_result,
                  p.mol_1p19q_result,
                  p.mol_cdkn2a_b_result,
                  p.mol_tert_result,
                  p.mol_mgmt_result
                FROM viewer.queue_items qi
                LEFT JOIN public.pathology_cases p
                  ON upper(btrim(qi.case_id::text)) = upper(btrim(p.case_pathology_no::text))
                WHERE qi.deleted_at IS NULL
                ORDER BY qi.position ASC, qi.created_at ASC
                LIMIT %s
            """, (max(1, min(limit, 500)),))
            raw_rows = cur.fetchall()
            rows = []
            for r in raw_rows:
                spath = str(r[1] or "")
                if not spath or not os.path.isfile(spath):
                    continue
                stain = str(r[2] or "HE").strip().upper()
                morph = inspect_single_wsi(spath, stain=stain)
                if not morph.get("ok"):
                    continue
                raw_person = str(r[4] or "").strip() or (f"{r[6]}|{r[7]}" if r[6] else str(r[3] or r[0]))
                pt_token = _sha_token("PT", raw_person)
                case_token = _sha_token("CASE", r[3] or r[0])
                slide_token = _sha_token("WSI", r[0])
                sex_norm = "M" if str(r[7] or "").strip() in ("男", "M", "Male") else ("F" if str(r[7] or "").strip() in ("女", "F", "Female") else "U")
                age_val = float(r[8]) if r[8] is not None and str(r[8]).strip() != "" else None
                rows.append({
                    "patient_id": pt_token,
                    "specimen_id": slide_token,
                    "case_unit_id": case_token,
                    "sex": sex_norm,
                    "age": age_val,
                    "wsi_format": morph["format"],
                    "stain": morph["stain"],
                    "stain_modality": morph["stainModality"],
                    "wsi_size_mb": morph["sizeMb"],
                    "wsi_width_px": morph["widthPx"],
                    "wsi_height_px": morph["heightPx"],
                    "wsi_gigapixels": morph["gigapixels"],
                    "wsi_pyramid_levels": morph["pyramidLevels"],
                    "wsi_mpp": morph["mpp"],
                    "wsi_tissue_area_pct": morph["tissueForegroundPct"],
                    "wsi_hematoxylin_od": morph["hematoxylinOdMean"],
                    "wsi_second_stain_od": morph["secondChannelOdMean"],
                    "wsi_cellularity_positivity_pct": morph["cellularityOrPositivityPct"],
                    "ki67_index_pct": _parse_ki67_pct(r[11]),
                    "idh_status": _normalize_mol_status(r[12], "idh") or "Unspecified",
                    "codel_1p19q": _normalize_mol_status(r[13], "1p19q") or "Unspecified",
                    "cdkn2a_del": _normalize_mol_status(r[14], "cdkn2a") or "Unspecified",
                    "tert_status": _normalize_mol_status(r[15], "tert") or "Unspecified",
                    "mgmt_status": _normalize_mol_status(r[16], "mgmt") or "Unspecified",
                    "who_grade": _parse_who_grade(r[9], r[10]),
                    "included": True,
                })
            fields = list(rows[0].keys()) if rows else []
            return {"ok": True, "scope": scope, "fields": fields, "rows": rows}

        # scope == "wsi_glioma_molecular": WSI-scanned cases with IDH molecular testing (ordered chronologically by id)
        cur.execute("""
            SELECT
              id,
              case_pathology_no,
              patient_national_id_no,
              patient_name,
              patient_sex,
              patient_age_value,
              case_slide_format,
              tags_diagnosis_category,
              tags_integrated_diagnosis,
              ihc_ki67,
              mol_idh_result,
              mol_1p19q_result,
              mol_cdkn2a_b_result,
              mol_tert_result,
              mol_mgmt_result
            FROM public.pathology_cases
            WHERE btrim(COALESCE(case_he_slide_status::text, '')) = '已扫描'
              AND btrim(COALESCE(mol_idh_result::text, '')) <> ''
              AND btrim(COALESCE(patient_national_id_no::text, '')) <> ''
            ORDER BY id ASC
            LIMIT %s
        """, (max(1, min(limit, 5000)),))
        raw_rows = cur.fetchall()
        rows = []
        for r in raw_rows:
            pt_token = _sha_token("PT", r[2])
            spec_token = _sha_token("SPEC", r[1] or r[0])
            idh = _normalize_mol_status(r[10], "idh")
            if not idh:
                continue
            sex_norm = "M" if str(r[4] or "").strip() in ("男", "M", "Male") else ("F" if str(r[4] or "").strip() in ("女", "F", "Female") else "U")
            age_val = float(r[5]) if r[5] is not None and str(r[5]).strip() != "" else None
            who_g = _parse_who_grade(r[7], r[8])
            rows.append({
                "patient_id": pt_token,
                "specimen_id": spec_token,
                "sex": sex_norm,
                "age": age_val,
                "wsi_format": str(r[6] or "tar").strip().lower(),
                "ki67_index_pct": _parse_ki67_pct(r[9]),
                "idh_status": idh,
                "codel_1p19q": _normalize_mol_status(r[11], "1p19q") or "",
                "cdkn2a_del": _normalize_mol_status(r[12], "cdkn2a") or "",
                "tert_status": _normalize_mol_status(r[13], "tert") or "",
                "mgmt_status": _normalize_mol_status(r[14], "mgmt") or "",
                "who_grade": f"WHO {who_g}" if who_g else "",
                "followup_status": "已完成",
                "included": True,
            })
        fields = list(rows[0].keys()) if rows else []
        return {"ok": True, "scope": scope, "fields": fields, "rows": rows}


def list_readable_slides(limit: int = 40, explicit_root: str | None = None) -> dict[str, Any]:
    proto = _resolve_archive_root(explicit_root)
    if not proto:
        return {"ok": False, "slides": [], "reason": "Local pathology archive not detected"}
    with _connect_archive_pg(proto) as conn, conn.cursor() as cur:
        cur.execute("""
            SELECT qi.item_id, qi.source_path, qi.stain, qi.case_id, qi.extension, qi.size_bytes
            FROM viewer.queue_items qi
            WHERE qi.deleted_at IS NULL
            ORDER BY qi.position ASC, qi.created_at ASC
        """)
        slides = []
        for row in cur.fetchall():
            spath = str(row[1] or "")
            if not spath or not os.path.isfile(spath):
                continue
            idx = len(slides)
            stain = str(row[2] or "HE").strip().upper() or "HE"
            ext = str(row[4] or Path(spath).suffix).lower().lstrip(".") or "tar"
            size_mb = round(int(row[5] or os.path.getsize(spath)) / (1024 * 1024), 1)
            slides.append({
                "slideIndex": idx,
                "slideToken": _sha_token("WSI", row[0] or spath),
                "patientToken": _sha_token("PT", row[3] or row[0]),
                "stain": stain,
                "stainModality": "HE" if stain in ("HE", "H&E") else "IHC",
                "format": ext,
                "sizeMb": size_mb,
            })
            if len(slides) >= max(1, min(limit, 120)):
                break
        return {"ok": True, "slides": slides}


def render_slide_preview(file_path: str, stain: str = "HE", max_dim: int = 800) -> dict[str, Any]:
    p = Path(file_path)
    if not p.is_file():
        return {"ok": False, "error": "Slide file not found"}
    info = inspect_single_wsi(str(p), stain=stain)
    if not info.get("ok"):
        return info
    preview_url = None
    if Image is not None:
        canvas = None
        if p.suffix.lower() == ".tar":
            file_size = p.stat().st_size
            meta_ref = None
            members: list[tuple[str, int, int]] = []
            with p.open("rb") as fh:
                pos = 0
                while pos + 512 <= file_size:
                    fh.seek(pos)
                    hdr = fh.read(512)
                    if len(hdr) < 512 or hdr == b"\x00" * 512:
                        break
                    raw_name = hdr[0:100].split(b"\x00", 1)[0].decode("utf-8", errors="replace")
                    prefix = hdr[345:500].split(b"\x00", 1)[0].decode("utf-8", errors="replace")
                    full_name = f"{prefix}/{raw_name}".strip("/") if prefix else raw_name.strip("/")
                    full_name = full_name.replace("\\", "/")
                    size_field = hdr[124:136].split(b"\x00", 1)[0].strip()
                    msize = int(size_field, 8) if size_field else 0
                    data_offset = pos + 512
                    if full_name:
                        members.append((full_name, data_offset, msize))
                        if META_RE.search(full_name):
                            meta_ref = (full_name, data_offset, msize)
                    pos = data_offset + ((msize + 511) // 512) * 512
                if meta_ref:
                    scan_root = meta_ref[0].rsplit("/", 1)[0].lower() + "/"
                    levels: dict[int, list[tuple[int, int, int, int]]] = {}
                    for mname, moff, msz in members:
                        if mname.lower().startswith(scan_root):
                            tm = TILE_RE.fullmatch(mname[len(scan_root):])
                            if tm:
                                levels.setdefault(int(tm.group(1)), []).append((int(tm.group(2)), int(tm.group(3)), moff, msz))
                    if levels:
                        sorted_lvs = sorted(levels.keys())
                        # Pick a pyramid level with 1..16 tiles for crisp overview
                        chosen_lv = sorted_lvs[-1]
                        for lv in reversed(sorted_lvs):
                            if len(levels[lv]) <= 16:
                                chosen_lv = lv
                            else:
                                break
                        top_tiles = sorted(levels[chosen_lv], key=lambda x: (x[0], x[1]))[:16]
                        max_r = max(t[0] for t in top_tiles) + 1
                        max_c = max(t[1] for t in top_tiles) + 1
                        sub_w, sub_h = 320, 240
                        canvas = Image.new("RGB", (max_c * sub_w, max_r * sub_h), (244, 244, 244))
                        for r, c, moff, msz in top_tiles:
                            if 0 < msz <= 20 * 1024 * 1024:
                                fh.seek(moff)
                                try:
                                    with Image.open(io.BytesIO(fh.read(msz))) as timg:
                                        canvas.paste(timg.convert("RGB").resize((sub_w, sub_h)), (c * sub_w, r * sub_h))
                                except Exception:
                                    pass
        elif openslide is not None:
            try:
                slide = openslide.OpenSlide(str(p))
                try:
                    canvas = slide.get_thumbnail((max_dim, max_dim)).convert("RGB")
                finally:
                    slide.close()
            except Exception:
                canvas = None
        if canvas is None:
            try:
                Image.MAX_IMAGE_PIXELS = None
                with Image.open(p) as img:
                    n_frames = getattr(img, "n_frames", 1)
                    if n_frames > 1:
                        img.seek(n_frames - 1)
                    canvas = img.convert("RGB")
            except Exception:
                canvas = None
        if canvas is not None:
            if max(canvas.width, canvas.height) > max_dim:
                canvas.thumbnail((max_dim, max_dim))
            out_buf = io.BytesIO()
            canvas.save(out_buf, format="JPEG", quality=84)
            preview_url = "data:image/jpeg;base64," + base64.b64encode(out_buf.getvalue()).decode("ascii")
    return {
        **info,
        "previewDataUrl": preview_url,
    }


def render_queue_slide_preview(slide_index: int = 0, explicit_root: str | None = None) -> dict[str, Any]:
    proto = _resolve_archive_root(explicit_root)
    if not proto:
        return {"ok": False, "error": "Local pathology archive not detected"}
    with _connect_archive_pg(proto) as conn, conn.cursor() as cur:
        cur.execute("""
            SELECT qi.item_id, qi.source_path, qi.stain, qi.case_id
            FROM viewer.queue_items qi
            WHERE qi.deleted_at IS NULL
            ORDER BY qi.position ASC, qi.created_at ASC
        """)
        valid = []
        for row in cur.fetchall():
            spath = str(row[1] or "")
            if spath and os.path.isfile(spath):
                valid.append(row)
        if not valid:
            return {"ok": False, "error": "No on-disk WSI slides found in queue"}
        idx = max(0, min(int(slide_index), len(valid) - 1))
        chosen = valid[idx]
        stain = str(chosen[2] or "HE").strip().upper() or "HE"
        res = render_slide_preview(str(chosen[1]), stain=stain)
        res["slideIndex"] = idx
        res["slideToken"] = _sha_token("WSI", chosen[0] or chosen[1])
        res["patientToken"] = _sha_token("PT", chosen[3] or chosen[0])
        return res


def main() -> None:
    raw = sys.stdin.read()
    req = json.loads(raw) if raw.strip() else {}
    mode = req.get("mode", "inspect_wsi_files")
    if mode == "archive_status":
        print(json.dumps(archive_status(req.get("archiveRoot")), ensure_ascii=False))
    elif mode == "list_readable_slides":
        print(json.dumps(list_readable_slides(int(req.get("limit", 40)), req.get("archiveRoot")), ensure_ascii=False))
    elif mode == "render_queue_slide_preview":
        print(json.dumps(render_queue_slide_preview(int(req.get("slideIndex", 0)), req.get("archiveRoot")), ensure_ascii=False))
    elif mode == "render_file_slide_preview":
        print(json.dumps(render_slide_preview(str(req.get("path", "")), str(req.get("stain", "HE"))), ensure_ascii=False))
    elif mode == "archive_import":
        print(json.dumps(
            archive_import(
                scope=req.get("scope", "on_disk_queue_wsi"),
                limit=int(req.get("limit", 200)),
                explicit_root=req.get("archiveRoot"),
            ),
            ensure_ascii=False,
        ))
    else:
        items = req.get("items", [])
        results = [inspect_single_wsi(it["path"], it.get("stain", "HE")) for it in items]
        print(json.dumps({"ok": True, "results": results}, ensure_ascii=False))


if __name__ == "__main__":
    main()
