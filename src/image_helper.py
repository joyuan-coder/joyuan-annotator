#!/usr/bin/env python3
"""JOYUAN Annotator - Pure Pillow image loader, fast folder browser, recent-ledger picker, and red-box renderer."""

from __future__ import annotations

import base64
import io
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote, urlparse

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont, ImageOps

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".agy-memory", "_annotations", "#recycle"}

BOX_COLORS = [
    (239, 68, 68),    # 1: red
    (249, 115, 22),   # 2: orange
    (59, 130, 246),   # 3: blue
    (16, 185, 129),   # 4: emerald
    (168, 85, 247),   # 5: purple
    (236, 72, 153),   # 6: pink
]

GITHUB_REPO = "joyuan-coder/joyuan-annotator"
RELEASE_API_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
ALLOWED_DOWNLOAD_PREFIX = f"https://github.com/{GITHUB_REPO}/releases/download/"
UPDATE_CACHE_TTL_SEC = 86400

ASPECT_RATIO_TABLE: list[tuple[str, float]] = [
    ("16:9", 16.0 / 9.0),
    ("3:2", 3.0 / 2.0),
    ("4:3", 4.0 / 3.0),
    ("5:4", 5.0 / 4.0),
    ("1:1", 1.0),
    ("4:5", 4.0 / 5.0),
    ("3:4", 3.0 / 4.0),
    ("2:3", 2.0 / 3.0),
    ("9:16", 9.0 / 16.0),
    ("21:9", 21.0 / 9.0),
    ("4:1", 4.0),
    ("1:4", 0.25),
]
ASPECT_RATIO_MAP: dict[str, float] = {name: val for name, val in ASPECT_RATIO_TABLE}


def infer_aspect_ratio(w: int, h: int) -> str:
    if w <= 0 or h <= 0:
        return "16:9"
    ratio = float(w) / float(h)
    best_name = "16:9"
    best_diff = float("inf")
    for name, target in ASPECT_RATIO_TABLE:
        diff = abs(math.log(ratio / target))
        if diff < best_diff:
            best_diff = diff
            best_name = name
    return best_name


def load_local_config() -> dict:
    """Load optional user-local plugin config from ~/.gemini/plugin_data/joyuan-annotator/config.json."""
    cfg_raw = (os.environ.get("JOYUAN_ANNOTATOR_CONFIG") or "").strip()
    cfg_path = Path(cfg_raw) if cfg_raw else (Path.home() / ".gemini" / "plugin_data" / "joyuan-annotator" / "config.json")
    if not cfg_path.is_file():
        return {}
    try:
        data = json.loads(cfg_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _split_env_paths(env_name: str) -> list[str]:
    raw = (os.environ.get(env_name) or "").strip()
    if not raw:
        return []
    parts = [p.strip() for chunk in raw.split(";") for p in chunk.split(",")]
    return [p for p in parts if p]


def expand_dir_placeholders(raw: str) -> str:
    year = datetime.now().year
    s = str(raw or "").strip()
    if not s:
        return ""
    s = s.replace("{year}", str(year)).replace("{prev_year}", str(year - 1))
    return os.path.expanduser(os.path.expandvars(s))


def get_default_dirs() -> list[str]:
    dirs: list[str] = []
    dirs.extend(expand_dir_placeholders(d) for d in _split_env_paths("JOYUAN_ANNOTATOR_DEFAULT_DIRS"))
    cfg_dirs = load_local_config().get("defaultDirs")
    if isinstance(cfg_dirs, list):
        dirs.extend(expand_dir_placeholders(str(d)) for d in cfg_dirs if str(d).strip())
    dirs.extend([os.getcwd(), str(Path.home() / "Pictures"), str(Path.home())])
    return [d for d in dirs if d]


def get_ledger_paths() -> list[Path]:
    paths: list[str] = []
    paths.extend(_split_env_paths("JOYUAN_ANNOTATOR_LEDGER_PATHS"))
    cfg_ledgers = load_local_config().get("ledgerPaths")
    if isinstance(cfg_ledgers, list):
        paths.extend(str(p).strip() for p in cfg_ledgers if str(p).strip())
    return [Path(p) for p in paths]


def normalize_path(raw: str) -> Path:
    s = (raw or "").strip().strip('"').strip("'")
    if s.lower().startswith("file://"):
        parsed = urlparse(s)
        p = unquote(parsed.path)
        if os.name == "nt" and len(p) >= 3 and p[0] == "/" and p[2] == ":":
            p = p[1:]
        if parsed.netloc:
            p = f"\\\\{parsed.netloc}{p.replace('/', '\\')}"
        return Path(p)
    return Path(s)


def load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\segoeuib.ttf",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
    for fp in candidates:
        if os.path.isfile(fp):
            try:
                return ImageFont.truetype(fp, size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def _collect_history_snapshots(img_path: Path, limit: int = 8) -> list[dict]:
    """Scan sibling _annotations/ folders for reusable annotation history JSON snapshots."""
    candidate_dirs: list[Path] = []
    parent = img_path.parent
    if parent.name.lower() == "ai":
        candidate_dirs.append(parent / "_annotations")
    else:
        candidate_dirs.append(parent / "AI" / "_annotations")
        candidate_dirs.append(parent / "_annotations")

    files: list[Path] = []
    seen_dirs: set[str] = set()
    for d in candidate_dirs:
        key = str(d).lower()
        if key in seen_dirs:
            continue
        seen_dirs.add(key)
        if d.is_dir():
            files.extend(d.glob("*_annotations_*.json"))

    if not files:
        return []

    img_stem_l = img_path.stem.lower()
    img_res_l = str(img_path.resolve()).lower()

    def sort_key(fp: Path) -> tuple[int, int, str]:
        same = 1 if fp.name.lower().startswith(f"{img_stem_l}_annotations_") else 0
        try:
            mt_ns = fp.stat().st_mtime_ns
        except OSError:
            mt_ns = 0
        return (same, mt_ns, fp.name)

    files.sort(key=sort_key, reverse=True)
    out: list[dict] = []
    for fp in files[: limit * 2]:
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not isinstance(raw, dict):
            continue
        raw_boxes = raw.get("boxes") if isinstance(raw.get("boxes"), list) else []
        restorable_boxes: list[dict] = []
        edit_cnt = 0
        prot_cnt = 0
        snippets: list[str] = []
        for b in raw_boxes:
            if not isinstance(b, dict):
                continue
            role = (b.get("role") or "edit").strip().lower()
            shape = (b.get("shape") or "rect").strip().lower()
            norm = b.get("norm") if isinstance(b.get("norm"), list) and len(b.get("norm")) == 4 else [0.1, 0.1, 0.3, 0.3]
            item: dict = {
                "role": "protect" if role == "protect" else "edit",
                "shape": shape if shape in ("rect", "polygon", "pin", "light_strip") else "rect",
                "x1": float(norm[0]),
                "y1": float(norm[1]),
                "x2": float(norm[2]),
                "y2": float(norm[3]),
                "tag": str(b.get("tag") or ""),
                "instruction": str(b.get("instruction") or ""),
                "hexColor": str(b.get("hex_color") or ""),
                "refImagePath": str(b.get("ref_image_path") or ""),
            }
            if shape == "light_strip" and isinstance(b.get("line"), dict):
                ln = b["line"].get("norm")
                if isinstance(ln, list) and len(ln) == 4:
                    item["line"] = {"x1": float(ln[0]), "y1": float(ln[1]), "x2": float(ln[2]), "y2": float(ln[3])}
                if isinstance(b.get("light_meta"), dict):
                    item["lightMeta"] = b["light_meta"]
            if isinstance(b.get("arrow"), dict):
                af = b["arrow"].get("from")
                at = b["arrow"].get("to")
                if isinstance(af, list) and len(af) == 2 and isinstance(at, list) and len(at) == 2:
                    item["arrow"] = {"fromX": float(af[0]), "fromY": float(af[1]), "toX": float(at[0]), "toY": float(at[1])}
            if role == "protect":
                prot_cnt += 1
            else:
                edit_cnt += 1
                txt = (item["tag"] or item["instruction"]).strip()
                if txt and len(snippets) < 2:
                    snippets.append(txt[:28])
            restorable_boxes.append(item)

        src_s = str(raw.get("source_image") or "").lower()
        same_img = (src_s == img_res_l) or fp.name.lower().startswith(f"{img_stem_l}_annotations_")
        lg = raw.get("light_gizmo") if isinstance(raw.get("light_gizmo"), dict) else None
        if not restorable_boxes and not (lg and lg.get("enabled")) and not (raw.get("global_note") or "").strip():
            continue
        summary = " / ".join(snippets)
        if not summary and lg and lg.get("enabled"):
            summary = f"3D主光源 方位{lg.get('azimuth', 0)}°/仰角{lg.get('elevation', 35)}°"
        if not summary:
            summary = (str(raw.get("global_note") or "")[:36]) or "历史标注快照"

        out.append({
            "fileName": fp.name,
            "path": str(fp.resolve()),
            "createdAt": str(raw.get("created_at") or ""),
            "sameImage": same_img,
            "editCount": edit_cnt,
            "protectCount": prot_cnt,
            "boxCount": len(restorable_boxes),
            "summary": summary,
            "snapshot": {
                "boxes": restorable_boxes,
                "globalNote": str(raw.get("global_note") or ""),
                "guardSwitches": raw.get("guard_switches") if isinstance(raw.get("guard_switches"), list) else [],
                "lightGizmo": lg,
                "aspectRatio": str(raw.get("requested_aspect_ratio") or "auto"),
                "sizeTier": str(raw.get("size_tier") or "1K"),
            },
        })
        if len(out) >= limit:
            break
    return out


def cmd_load(req: dict) -> dict:
    p = normalize_path(req.get("imagePath", ""))
    if not p.is_file():
        return {"ok": False, "error": f"图片文件不存在: {p}"}
    max_edge = int(req.get("maxEdge") or 1600)
    max_edge = max(400, min(2048, max_edge))
    file_size = p.stat().st_size

    with Image.open(p) as raw_img:
        img = ImageOps.exif_transpose(raw_img)
        img.load()
    orig_w, orig_h = img.size

    preview = img
    if max(orig_w, orig_h) > max_edge:
        scale = max_edge / float(max(orig_w, orig_h))
        pw = max(1, int(round(orig_w * scale)))
        ph = max(1, int(round(orig_h * scale)))
        preview = img.resize((pw, ph), Image.Resampling.LANCZOS)
    else:
        pw, ph = orig_w, orig_h

    if preview.mode != "RGB":
        bg = Image.new("RGB", preview.size, (24, 24, 27))
        if preview.mode in ("RGBA", "LA"):
            bg.paste(preview, mask=preview.split()[-1])
        else:
            bg.paste(preview.convert("RGB"))
        preview = bg

    quality = 86
    while True:
        buf = io.BytesIO()
        preview.save(buf, format="JPEG", quality=quality, optimize=True)
        raw_bytes = buf.getvalue()
        if len(raw_bytes) <= 580_000 or quality <= 55:
            break
        quality -= 10

    b64 = base64.b64encode(raw_bytes).decode("ascii")
    history_snaps = _collect_history_snapshots(p, limit=8)
    return {
        "ok": True,
        "path": str(p.resolve()),
        "name": p.name,
        "dir": str(p.parent.resolve()),
        "origWidth": orig_w,
        "origHeight": orig_h,
        "previewWidth": pw,
        "previewHeight": ph,
        "fileSizeBytes": file_size,
        "previewBytes": len(raw_bytes),
        "dataUrl": f"data:image/jpeg;base64,{b64}",
        "historySnapshots": history_snaps,
    }


def cmd_recent(req: dict) -> dict:
    """Fast read of the most recent generated images from an optional JSON usage ledger."""
    limit = int(req.get("limit") or 16)
    candidates = get_ledger_paths()
    ledger_file = next((c for c in candidates if c.is_file()), None)
    if not ledger_file:
        return {"ok": True, "images": []}
    try:
        data = json.loads(ledger_file.read_text(encoding="utf-8"))
    except Exception:
        return {"ok": True, "images": []}

    months = data.get("months") or {}
    all_entries: list[dict] = []
    for mkey in sorted(months.keys(), reverse=True):
        entries = (months.get(mkey) or {}).get("entries") or []
        all_entries.extend(entries)

    seen: set[str] = set()
    recent_images: list[dict] = []
    for ent in reversed(all_entries):
        raw_out = str(ent.get("output") or "").strip()
        if not raw_out:
            continue
        norm_key = raw_out.lower()
        if norm_key in seen:
            continue
        p = Path(raw_out)
        if not p.is_file():
            continue
        seen.add(norm_key)
        try:
            sz = p.stat().st_size
        except OSError:
            sz = 0
        # Build short readable hint (parent project + filename)
        parts = p.parts
        short_hint = "/".join(parts[-3:]) if len(parts) >= 3 else p.name
        recent_images.append(
            {
                "path": str(p),
                "name": p.name,
                "hint": short_hint,
                "sizeTier": str(ent.get("size_tier") or ""),
                "sizeBytes": sz,
                "mtime": str(ent.get("timestamp") or "")[:16].replace("T", " "),
            }
        )
        if len(recent_images) >= limit:
            break

    return {"ok": True, "images": recent_images}


def cmd_browse(req: dict) -> dict:
    """Fast single-level folder + image browser using os.scandir (never blocks on deep network trees)."""
    raw_dir = (req.get("dirPath") or "").strip()
    if not raw_dir:
        for fallback in get_default_dirs():
            if os.path.isdir(fallback):
                raw_dir = fallback
                break
    root = normalize_path(raw_dir)
    if root.is_file():
        root = root.parent
    if not root.is_dir():
        return {"ok": False, "error": f"目录不存在: {root}"}

    root_resolved = root.resolve()
    parent_dir = str(root_resolved.parent) if root_resolved.parent != root_resolved else ""

    folders: list[dict] = []
    images: list[tuple[float, dict]] = []

    try:
        with os.scandir(root_resolved) as it:
            for entry in it:
                name = entry.name
                if name.startswith(".") or name in SKIP_DIRS:
                    continue
                try:
                    if entry.is_dir(follow_symlinks=False):
                        folders.append({"name": name, "path": entry.path})
                    elif entry.is_file(follow_symlinks=False):
                        ext = os.path.splitext(name)[1].lower()
                        if ext in IMAGE_EXTS:
                            st = entry.stat(follow_symlinks=False)
                            images.append(
                                (
                                    st.st_mtime,
                                    {
                                        "path": entry.path,
                                        "name": name,
                                        "sizeBytes": st.st_size,
                                        "mtime": datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M"),
                                    },
                                )
                            )
                except OSError:
                    continue
    except OSError as exc:
        return {"ok": False, "error": f"读取目录失败: {exc}"}

    # Sort folders newest-numbered/alphabetical reversed for year folders, normal otherwise
    folders.sort(key=lambda d: d["name"].lower(), reverse=(root_resolved.name.isdigit() and len(root_resolved.name) == 4))
    images.sort(key=lambda item: item[0], reverse=True)

    return {
        "ok": True,
        "dir": str(root_resolved),
        "parentDir": parent_dir,
        "folders": folders[:120],
        "images": [item[1] for item in images[:120]],
    }


def cmd_pick_file(req: dict) -> dict:
    """Open native Windows modern File Open dialog (topmost via tkinter, ~0.15s, no hidden owner bug)."""
    initial_dir = (req.get("initialDir") or "").strip()
    if initial_dir:
        p = normalize_path(initial_dir)
        if p.is_file():
            p = p.parent
        initial_dir = str(p) if p.is_dir() else ""
    if not initial_dir:
        for fallback in get_default_dirs():
            if os.path.isdir(fallback):
                initial_dir = fallback
                break

    try:
        import tkinter as tk
        from tkinter import filedialog

        # Enable DPI awareness on Windows so the native dialog looks crisp on 2K/4K screens
        if os.name == "nt":
            try:
                import ctypes
                ctypes.windll.shcore.SetProcessDpiAwareness(1)
            except Exception:
                pass

        root = tk.Tk()
        root.withdraw()
        root.wm_attributes("-topmost", True)
        root.update()

        picked = filedialog.askopenfilename(
            parent=root,
            title="选择要标注修改的图片",
            initialdir=initial_dir or None,
            filetypes=[
                ("图片文件", "*.png;*.jpg;*.jpeg;*.webp;*.bmp"),
                ("PNG 图片", "*.png"),
                ("JPEG 图片", "*.jpg;*.jpeg"),
                ("所有文件", "*.*"),
            ],
        )
        root.destroy()
        picked = (picked or "").strip()
        if not picked:
            return {"ok": True, "cancelled": True, "path": ""}
        return {"ok": True, "cancelled": False, "path": str(Path(picked))}
    except Exception as exc:
        return {"ok": False, "error": f"打开系统选图窗口失败: {exc}"}


HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


def _draw_brush_strokes(draw: ImageDraw.ImageDraw, strokes: list, w: int, h: int, color) -> None:
    base_dim = float(max(1, min(w, h)))
    for st in strokes:
        if not isinstance(st, dict):
            continue
        raw_pts = st.get("points") or []
        if not raw_pts:
            continue
        rad = max(2, int(round(float(st.get("radius") or 0.025) * base_dim)))
        pts: list[tuple[float, float]] = []
        for p in raw_pts:
            if isinstance(p, (list, tuple)) and len(p) >= 2:
                px = max(0.0, min(float(w), float(p[0]) * w))
                py = max(0.0, min(float(h), float(p[1]) * h))
                pts.append((px, py))
        if not pts:
            continue
        for px, py in pts:
            draw.ellipse([px - rad, py - rad, px + rad, py + rad], fill=color)
        if len(pts) >= 2:
            draw.line(pts, fill=color, width=rad * 2, joint="curve")


def _decode_mask_png(data_url: str) -> Image.Image | None:
    s = str(data_url or "").strip()
    if not s:
        return None
    if "," in s and s.lower().startswith("data:image/"):
        s = s.split(",", 1)[1]
    try:
        raw = base64.b64decode(s)
        with Image.open(io.BytesIO(raw)) as im:
            im.load()
            return im.convert("L")
    except Exception:
        return None


def _draw_arrow_marker(
    draw_ov: ImageDraw.ImageDraw,
    fx: float,
    fy: float,
    tx: float,
    ty: float,
    rgb: tuple[int, int, int],
    stroke_w: int,
    idx: int,
    font,
) -> None:
    dx = tx - fx
    dy = ty - fy
    length = math.hypot(dx, dy)
    if length < 4.0:
        return
    ux, uy = dx / length, dy / length
    head_len = max(14.0, min(32.0, length * 0.28))
    head_w = head_len * 0.52
    line_end_x = tx - ux * (head_len * 0.65)
    line_end_y = ty - uy * (head_len * 0.65)

    draw_ov.line([(fx, fy), (line_end_x, line_end_y)], fill=(255, 255, 255, 235), width=stroke_w + 4)
    draw_ov.line([(fx, fy), (line_end_x, line_end_y)], fill=(rgb[0], rgb[1], rgb[2], 250), width=stroke_w + 1)

    bx, by = tx - ux * head_len, ty - uy * head_len
    px, py = -uy * head_w, ux * head_w
    tri = [(tx, ty), (bx + px, by + py), (bx - px, by - py)]
    draw_ov.polygon(tri, fill=(rgb[0], rgb[1], rgb[2], 255), outline=(255, 255, 255, 255))

    draw_ov.ellipse([fx - 5, fy - 5, fx + 5, fy + 5], fill=(rgb[0], rgb[1], rgb[2], 255), outline=(255, 255, 255, 255))
    mid_x = (fx + tx) / 2.0
    mid_y = (fy + ty) / 2.0 - 12
    lbl = f"{idx}->"
    draw_ov.text((mid_x + 1, mid_y + 1), lbl, fill=(0, 0, 0, 210), font=font)
    draw_ov.text((mid_x, mid_y), lbl, fill=(255, 255, 255, 255), font=font)


def _parse_hex_rgb(hex_str: str, fallback: tuple[int, int, int] = (255, 225, 168)) -> tuple[int, int, int]:
    s = (hex_str or "").strip().lstrip("#")
    if len(s) == 6:
        try:
            return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16))
        except ValueError:
            pass
    return fallback


def _draw_dashed_rect(
    draw_ov: ImageDraw.ImageDraw,
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    color: tuple[int, int, int, int],
    width: int = 3,
    dash: int = 12,
    gap: int = 8,
) -> None:
    edges = [((x1, y1), (x2, y1)), ((x2, y1), (x2, y2)), ((x2, y2), (x1, y2)), ((x1, y2), (x1, y1))]
    step = max(4, dash + gap)
    for (ax, ay), (bx, by) in edges:
        length = math.hypot(bx - ax, by - ay)
        if length < 1:
            continue
        ux = (bx - ax) / length
        uy = (by - ay) / length
        pos = 0.0
        while pos < length:
            end = min(length, pos + dash)
            draw_ov.line(
                [(ax + ux * pos, ay + uy * pos), (ax + ux * end, ay + uy * end)],
                fill=color,
                width=width,
            )
            pos += step


def cmd_export(req: dict) -> dict:
    img_path = normalize_path(req.get("imagePath", ""))
    if not img_path.is_file():
        return {"ok": False, "error": f"源图片不存在: {img_path}"}

    base_raw = (req.get("baseImagePath") or "").strip()
    base_path = normalize_path(base_raw) if base_raw else None
    if base_path and not base_path.is_file():
        base_path = None

    id_map_raw = (req.get("idMapPath") or "").strip()
    id_map_path = normalize_path(id_map_raw) if id_map_raw else None
    if id_map_path and not id_map_path.is_file():
        id_map_path = None

    engine_mode = (req.get("engineMode") or "banana3").strip().lower()
    if engine_mode not in ("banana3", "comfy_route_c", "standard"):
        engine_mode = "banana3"

    comfy_edit_type = (req.get("comfyEditType") or "auto").strip().lower()
    if comfy_edit_type not in ("auto", "object", "material", "lighting"):
        comfy_edit_type = "auto"
    raw_ai_strength = req.get("comfyAiStrength")
    comfy_ai_strength: float | None = None
    if raw_ai_strength is not None and str(raw_ai_strength).strip() != "":
        try:
            v_str = float(raw_ai_strength)
            if 0.1 <= v_str <= 1.0:
                comfy_ai_strength = round(v_str, 2)
        except (TypeError, ValueError):
            comfy_ai_strength = None
    comfy_fast = bool(req.get("comfyFast", True))
    comfy_relight = bool(req.get("comfyRelight", False))

    raw_gizmo = req.get("lightGizmo") if isinstance(req.get("lightGizmo"), dict) else None
    light_gizmo: dict | None = None
    if raw_gizmo and bool(raw_gizmo.get("enabled")):
        az = int(round(max(-180.0, min(180.0, float(raw_gizmo.get("azimuth", -45))))))
        el = int(round(max(-30.0, min(85.0, float(raw_gizmo.get("elevation", 38))))))
        tk = int(round(max(2000.0, min(8000.0, float(raw_gizmo.get("tempK", 3000))))))
        inten = int(round(max(20.0, min(180.0, float(raw_gizmo.get("intensity", 90))))))
        dir_zh = "右侧主光" if az > 25 else ("左侧主光" if az < -25 else "正面主光")
        dir_en = "from the right" if az > 25 else ("from the left" if az < -25 else "frontal")
        shadow_en = "casting soft shadows toward the left" if az > 25 else ("casting soft shadows toward the right" if az < -25 else "casting balanced rearward contact shadows")
        elev_zh = "高位俯照" if el >= 45 else ("低位掠射长影" if el <= 15 else "中位自然斜照")
        elev_en = "high overhead angle" if el >= 45 else ("low raking golden grazing angle" if el <= 15 else "medium architectural diagonal angle")
        p_zh = (str(raw_gizmo.get("promptZh") or "").strip()) or f"{dir_zh}（方位角 {az}° · {elev_zh} {el}°），主光色温 {tk}K，光强 {inten}%"
        p_en = (str(raw_gizmo.get("promptEn") or "").strip()) or (
            f"Primary architectural key light entering {dir_en} (azimuth {az} deg) at a {elev_en} (elevation {el} deg), "
            f"{tk}K color temperature, {inten}% intensity, {shadow_en} with physically believable inverse-square falloff."
        )
        light_gizmo = {
            "enabled": True,
            "azimuth": az,
            "elevation": el,
            "tempK": tk,
            "intensity": inten,
            "style": str(raw_gizmo.get("style") or "natural"),
            "promptZh": p_zh,
            "promptEn": p_en,
        }

    task_mode = (req.get("taskMode") or "edit").strip().lower()
    if task_mode not in ("edit", "cutout", "split", "segment"):
        task_mode = "edit"

    split_layers = [
        str(x).strip()
        for x in (req.get("splitLayers") or [])
        if str(x).strip()
    ]

    boxes = req.get("boxes") or []
    global_note = (req.get("globalNote") or "").strip()
    raw_guards = req.get("guardSwitches")
    guard_switches: list[str] = (
        [str(x).strip().lower() for x in raw_guards if str(x).strip()]
        if isinstance(raw_guards, list)
        else []
    )
    recipe_hint = (req.get("recipeHint") or "").strip()
    requested_aspect = (req.get("aspectRatio") or "auto").strip()
    if requested_aspect != "auto" and requested_aspect not in ASPECT_RATIO_MAP:
        requested_aspect = "auto"
    size_tier = (req.get("sizeTier") or "1K").upper()
    if size_tier not in ("1K", "2K", "4K", "8K"):
        size_tier = "1K"
    thinking_level = (req.get("thinkingLevel") or "auto").strip().lower()
    if thinking_level not in ("auto", "minimal", "low", "medium", "high"):
        thinking_level = "auto"
    style_preset = (req.get("stylePreset") or "auto").strip()
    restore_composite = bool(req.get("restoreComposite", False))

    if task_mode in ("cutout", "split", "segment"):
        if thinking_level == "auto":
            thinking_level = "high"
        if style_preset.lower() == "auto":
            style_preset = "raw"
        restore_composite = False

    ref_items: list[dict] = []
    seen_refs: set[str] = {str(img_path.resolve()).lower()}
    raw_ref_objs = req.get("refImages")
    if isinstance(raw_ref_objs, list) and raw_ref_objs:
        for item in raw_ref_objs:
            if not isinstance(item, dict):
                continue
            rp = normalize_path(str(item.get("path") or "").strip())
            if not rp.is_file():
                continue
            key = str(rp.resolve()).lower()
            if key in seen_refs:
                continue
            seen_refs.add(key)
            role = (item.get("role") or "material").strip().lower()
            if role not in ("material", "font"):
                role = "material"
            ref_items.append({"path": rp, "role": role})
            if len(ref_items) >= 3:
                break
    else:
        raw_refs = req.get("refImagePaths") or []
        if isinstance(raw_refs, list):
            for rr in raw_refs:
                s_rr = str(rr or "").strip()
                if not s_rr:
                    continue
                rp = normalize_path(s_rr)
                if not rp.is_file():
                    continue
                key = str(rp.resolve()).lower()
                if key in seen_refs:
                    continue
                seen_refs.add(key)
                ref_items.append({"path": rp, "role": "material"})
                if len(ref_items) >= 3:
                    break

    with Image.open(img_path) as raw_img:
        src_img = ImageOps.exif_transpose(raw_img)
        src_img.load()
    orig_w, orig_h = src_img.size
    orig_aspect = infer_aspect_ratio(orig_w, orig_h)
    orig_ratio_val = float(orig_w) / float(orig_h) if orig_h > 0 else (16.0 / 9.0)

    if task_mode in ("split", "segment") or requested_aspect == "auto" or requested_aspect not in ASPECT_RATIO_MAP:
        requested_aspect = "auto"
        aspect_ratio = orig_aspect
        aspect_changed = False
        expand_direction = ""
    else:
        aspect_ratio = requested_aspect
        target_val = ASPECT_RATIO_MAP[aspect_ratio]
        ratio_diff = abs(math.log(orig_ratio_val / target_val))
        aspect_changed = (aspect_ratio != orig_aspect) or (ratio_diff > 0.04)
        if aspect_changed:
            if target_val > orig_ratio_val * 1.03:
                expand_direction = "horizontal"
            elif target_val < orig_ratio_val / 1.03:
                expand_direction = "vertical"
            else:
                expand_direction = "reframe"
        else:
            expand_direction = ""

    if aspect_changed:
        restore_composite = False

    if task_mode == "cutout" and not boxes and not global_note:
        return {"ok": False, "error": "请至少标注一个要提取的物件区域，或填写补充说明。"}
    if task_mode == "edit" and not boxes and not global_note and not aspect_changed and not light_gizmo:
        return {"ok": False, "error": "请至少标注一个修改区域、启用 3D 主光源、切换目标画幅，或填写整图修改说明。"}

    max_render_edge = 2048
    if max(orig_w, orig_h) > max_render_edge:
        scale = max_render_edge / float(max(orig_w, orig_h))
        rw = max(1, int(round(orig_w * scale)))
        rh = max(1, int(round(orig_h * scale)))
        canvas = src_img.resize((rw, rh), Image.Resampling.LANCZOS).convert("RGBA")
    else:
        rw, rh = orig_w, orig_h
        canvas = src_img.convert("RGBA")

    overlay = Image.new("RGBA", (rw, rh), (0, 0, 0, 0))
    draw_ov = ImageDraw.Draw(overlay)
    full_mask = Image.new("L", (orig_w, orig_h), 0)
    draw_mask = ImageDraw.Draw(full_mask)
    protect_mask = Image.new("L", (orig_w, orig_h), 0)
    draw_protect = ImageDraw.Draw(protect_mask)

    stroke_w = max(3, int(round(min(rw, rh) * 0.0042)))
    badge_r = max(16, int(round(min(rw, rh) * 0.022)))
    font = load_font(max(18, int(round(badge_r * 1.25))))
    small_font = load_font(max(14, int(round(badge_r * 0.9))))

    exported_boxes: list[dict] = []
    exported_edits: list[dict] = []
    exported_protects: list[dict] = []
    has_irregular_mask = False
    arrow_count = 0
    hex_count = 0
    edit_idx = 0
    prot_idx = 0

    for b in boxes:
        role = (b.get("role") or "edit").strip().lower()
        if role not in ("edit", "protect"):
            role = "edit"

        shape = (b.get("shape") or "rect").strip().lower()
        if shape not in ("rect", "polygon", "brush", "wand", "pin", "light_strip"):
            shape = "rect"

        points_raw = b.get("points") or []
        strokes_raw = b.get("strokes") or []
        mask_data_url = b.get("maskDataUrl") or ""
        wand_meta = b.get("wandMeta") if isinstance(b.get("wandMeta"), dict) else {}
        line_raw = b.get("line") if isinstance(b.get("line"), dict) else None
        light_meta = b.get("lightMeta") if isinstance(b.get("lightMeta"), dict) else {}

        nx1 = float(b.get("x1", 0.0))
        ny1 = float(b.get("y1", 0.0))
        nx2 = float(b.get("x2", 0.0))
        ny2 = float(b.get("y2", 0.0))

        norm_points: list[list[float]] = []
        norm_line: dict | None = None
        if shape == "light_strip" and line_raw and all(k in line_raw for k in ("x1", "y1", "x2", "y2")):
            lx1 = max(0.0, min(1.0, float(line_raw["x1"])))
            ly1 = max(0.0, min(1.0, float(line_raw["y1"])))
            lx2 = max(0.0, min(1.0, float(line_raw["x2"])))
            ly2 = max(0.0, min(1.0, float(line_raw["y2"])))
            norm_line = {"x1": lx1, "y1": ly1, "x2": lx2, "y2": ly2}
            pad_n = max(0.012, float(light_meta.get("widthPx") or 18) / 1000.0)
            nx1 = max(0.0, min(lx1, lx2) - pad_n)
            ny1 = max(0.0, min(ly1, ly2) - pad_n)
            nx2 = min(1.0, max(lx1, lx2) + pad_n)
            ny2 = min(1.0, max(ly1, ly2) + pad_n)
        elif shape == "polygon" and isinstance(points_raw, list) and len(points_raw) >= 3:
            for pt in points_raw:
                if isinstance(pt, (list, tuple)) and len(pt) >= 2:
                    norm_points.append([max(0.0, min(1.0, float(pt[0]))), max(0.0, min(1.0, float(pt[1])))])
            if len(norm_points) >= 3:
                nx1 = min(p[0] for p in norm_points)
                ny1 = min(p[1] for p in norm_points)
                nx2 = max(p[0] for p in norm_points)
                ny2 = max(p[1] for p in norm_points)
            else:
                shape = "rect"
        elif shape == "brush" and isinstance(strokes_raw, list) and strokes_raw:
            xs: list[float] = []
            ys: list[float] = []
            for st in strokes_raw:
                if not isinstance(st, dict):
                    continue
                rad = float(st.get("radius") or 0.025)
                for p in st.get("points") or []:
                    if isinstance(p, (list, tuple)) and len(p) >= 2:
                        px = max(0.0, min(1.0, float(p[0])))
                        py = max(0.0, min(1.0, float(p[1])))
                        xs.extend([max(0.0, px - rad), min(1.0, px + rad)])
                        ys.extend([max(0.0, py - rad), min(1.0, py + rad)])
            if xs and ys:
                nx1, ny1, nx2, ny2 = min(xs), min(ys), max(xs), max(ys)

        nx1, ny1 = max(0.0, min(1.0, nx1)), max(0.0, min(1.0, ny1))
        nx2, ny2 = max(0.0, min(1.0, nx2)), max(0.0, min(1.0, ny2))
        if nx2 < nx1:
            nx1, nx2 = nx2, nx1
        if ny2 < ny1:
            ny1, ny2 = ny2, ny1

        ox1 = max(0, min(orig_w - 1, int(round(nx1 * orig_w))))
        oy1 = max(0, min(orig_h - 1, int(round(ny1 * orig_h))))
        ox2 = max(ox1 + 1, min(orig_w, int(round(nx2 * orig_w))))
        oy2 = max(oy1 + 1, min(orig_h, int(round(ny2 * orig_h))))

        rx1 = int(round(nx1 * rw))
        ry1 = int(round(ny1 * rh))
        rx2 = int(round(nx2 * rw))
        ry2 = int(round(ny2 * rh))

        if role == "protect":
            prot_idx += 1
            prot_rgb = (37, 99, 235)
            orig_poly_str = ""
            if shape == "polygon" and len(norm_points) >= 3:
                r_pts = [(p[0] * rw, p[1] * rh) for p in norm_points]
                o_pts = [(p[0] * orig_w, p[1] * orig_h) for p in norm_points]
                orig_poly_str = ";".join(f"{int(round(px))},{int(round(py))}" for px, py in o_pts)
                draw_ov.polygon(r_pts, fill=(prot_rgb[0], prot_rgb[1], prot_rgb[2], 46), outline=(prot_rgb[0], prot_rgb[1], prot_rgb[2], 245))
                draw_protect.polygon(o_pts, fill=255)
                anchor_rx, anchor_ry = int(round(r_pts[0][0])), int(round(r_pts[0][1]))
            else:
                shape = "rect"
                draw_ov.rectangle([rx1, ry1, rx2, ry2], fill=(prot_rgb[0], prot_rgb[1], prot_rgb[2], 46))
                _draw_dashed_rect(draw_ov, rx1, ry1, rx2, ry2, (prot_rgb[0], prot_rgb[1], prot_rgb[2], 250), width=max(3, stroke_w))
                draw_protect.rectangle([ox1, oy1, ox2, oy2], fill=255)
                anchor_rx, anchor_ry = rx1, ry1

            cx = min(rw - badge_r - 2, max(badge_r + 2, anchor_rx + badge_r))
            cy = min(rh - badge_r - 2, max(badge_r + 2, anchor_ry + badge_r))
            draw_ov.ellipse(
                [cx - badge_r, cy - badge_r, cx + badge_r, cy + badge_r],
                fill=(prot_rgb[0], prot_rgb[1], prot_rgb[2], 250),
                outline=(255, 255, 255, 255),
                width=max(2, stroke_w // 2),
            )
            p_lbl = f"P{prot_idx}"
            tb = draw_ov.textbbox((0, 0), p_lbl, font=small_font)
            draw_ov.text(
                (cx - (tb[2] - tb[0]) / 2 - tb[0], cy - (tb[3] - tb[1]) / 2 - tb[1]),
                p_lbl,
                fill=(255, 255, 255, 255),
                font=small_font,
            )
            lock_x = min(rw - 48, cx + badge_r + 4)
            lock_y = max(4, cy - 10)
            draw_ov.rounded_rectangle([lock_x, lock_y, lock_x + 44, lock_y + 20], radius=5, fill=(30, 58, 138, 225))
            draw_ov.text((lock_x + 6, lock_y + 2), "LOCK", fill=(255, 255, 255, 255), font=small_font)

            rec_p = {
                "id": p_lbl,
                "role": "protect",
                "shape": shape,
                "tag": (b.get("tag") or "硬保护锁定").strip(),
                "instruction": (b.get("instruction") or "绝对锁定此区域，严禁任何改动或模糊").strip(),
                "norm": [round(nx1, 4), round(ny1, 4), round(nx2, 4), round(ny2, 4)],
                "orig_rect": f"{ox1},{oy1},{ox2},{oy2}",
                "orig_polygon": orig_poly_str,
                "orig_px": {"x1": ox1, "y1": oy1, "x2": ox2, "y2": oy2, "w": ox2 - ox1, "h": oy2 - oy1},
            }
            exported_protects.append(rec_p)
            exported_boxes.append(rec_p)
            continue

        edit_idx += 1
        idx = edit_idx
        rgb = BOX_COLORS[(idx - 1) % len(BOX_COLORS)]
        anchor_rx, anchor_ry = rx1, ry1
        orig_poly_str = ""
        exported_line = None

        if shape == "light_strip" and norm_line is not None:
            has_irregular_mask = True
            rlx1 = norm_line["x1"] * rw
            rly1 = norm_line["y1"] * rh
            rlx2 = norm_line["x2"] * rw
            rly2 = norm_line["y2"] * rh
            olx1 = int(round(norm_line["x1"] * orig_w))
            oly1 = int(round(norm_line["y1"] * orig_h))
            olx2 = int(round(norm_line["x2"] * orig_w))
            oly2 = int(round(norm_line["y2"] * orig_h))
            exported_line = {
                "norm": [round(norm_line["x1"], 4), round(norm_line["y1"], 4), round(norm_line["x2"], 4), round(norm_line["y2"], 4)],
                "orig": [olx1, oly1, olx2, oly2],
            }
            l_rgb = _parse_hex_rgb(str(light_meta.get("colorHex") or b.get("hexColor") or "#FFE1A8"))
            w_px = float(light_meta.get("widthPx") or 18)
            glow_w = max(12, int(round(w_px * rw / 620.0)))
            core_w = max(4, int(round(stroke_w * 1.15)))
            draw_ov.line([(rlx1, rly1), (rlx2, rly2)], fill=(l_rgb[0], l_rgb[1], l_rgb[2], 95), width=glow_w)
            draw_ov.line([(rlx1, rly1), (rlx2, rly2)], fill=(l_rgb[0], l_rgb[1], l_rgb[2], 248), width=core_w)
            ar_end = max(6, stroke_w + 2)
            for ex, ey in ((rlx1, rly1), (rlx2, rly2)):
                draw_ov.ellipse([ex - ar_end, ey - ar_end, ex + ar_end, ey + ar_end], fill=(251, 191, 36, 255), outline=(255, 255, 255, 255), width=2)
            mask_w = max(14, int(round(w_px * orig_w / 760.0)))
            draw_mask.line([(olx1, oly1), (olx2, oly2)], fill=255, width=mask_w)
            mr_cap = max(6, mask_w // 2)
            draw_mask.ellipse([olx1 - mr_cap, oly1 - mr_cap, olx1 + mr_cap, oly1 + mr_cap], fill=255)
            draw_mask.ellipse([olx2 - mr_cap, oly2 - mr_cap, olx2 + mr_cap, oly2 + mr_cap], fill=255)
            anchor_rx, anchor_ry = int(round(rlx1)), int(round(rly1))
        elif shape == "pin":
            tx = int(round(((nx1 + nx2) / 2.0) * rw))
            ty = int(round(((ny1 + ny2) / 2.0) * rh))
            pl = b.get("pinLeader") if isinstance(b.get("pinLeader"), dict) else None
            lx = int(round(float(pl.get("fromX", (nx1 + nx2) / 2.0 + 0.06)) * rw)) if pl else min(rw - 24, tx + 42)
            ly = int(round(float(pl.get("fromY", (ny1 + ny2) / 2.0 - 0.06)) * rh)) if pl else max(24, ty - 42)
            draw_ov.line([(lx, ly), (tx, ty)], fill=(rgb[0], rgb[1], rgb[2], 250), width=max(3, stroke_w))
            r_dot = max(7, stroke_w * 2)
            draw_ov.ellipse([tx - r_dot, ty - r_dot, tx + r_dot, ty + r_dot], fill=(rgb[0], rgb[1], rgb[2], 255), outline=(255, 255, 255, 255), width=2)
            draw_mask.ellipse([ox1, oy1, ox2, oy2], fill=255)
            anchor_rx, anchor_ry = lx, ly
        elif shape == "polygon" and len(norm_points) >= 3:
            has_irregular_mask = True
            r_pts = [(p[0] * rw, p[1] * rh) for p in norm_points]
            o_pts = [(p[0] * orig_w, p[1] * orig_h) for p in norm_points]
            orig_poly_str = ";".join(f"{int(round(px))},{int(round(py))}" for px, py in o_pts)
            draw_ov.polygon(r_pts, fill=(rgb[0], rgb[1], rgb[2], 52), outline=(rgb[0], rgb[1], rgb[2], 245))
            draw_ov.line(r_pts + [r_pts[0]], fill=(rgb[0], rgb[1], rgb[2], 250), width=stroke_w, joint="curve")
            draw_mask.polygon(o_pts, fill=255)
            anchor_rx = int(round(r_pts[0][0]))
            anchor_ry = int(round(r_pts[0][1]))
        elif shape == "brush" and strokes_raw:
            has_irregular_mask = True
            reg_ov_mask = Image.new("L", (rw, rh), 0)
            _draw_brush_strokes(ImageDraw.Draw(reg_ov_mask), strokes_raw, rw, rh, 255)
            tint = Image.new("RGBA", (rw, rh), (rgb[0], rgb[1], rgb[2], 64))
            edge = ImageChops.subtract(reg_ov_mask.filter(ImageFilter.MaxFilter(5)), reg_ov_mask)
            edge_rgba = Image.new("RGBA", (rw, rh), (rgb[0], rgb[1], rgb[2], 240))
            overlay.paste(tint, (0, 0), reg_ov_mask)
            overlay.paste(edge_rgba, (0, 0), edge)
            _draw_brush_strokes(draw_mask, strokes_raw, orig_w, orig_h, 255)
            anchor_rx, anchor_ry = rx1, ry1
        elif shape == "wand" and mask_data_url:
            has_irregular_mask = True
            decoded_mask = _decode_mask_png(mask_data_url)
            if decoded_mask is not None:
                m_orig = decoded_mask.resize((orig_w, orig_h), Image.Resampling.NEAREST).point(lambda v: 255 if v > 127 else 0)
                full_mask = ImageChops.lighter(full_mask, m_orig)
                draw_mask = ImageDraw.Draw(full_mask)

                m_ren = decoded_mask.resize((rw, rh), Image.Resampling.NEAREST).point(lambda v: 255 if v > 127 else 0)
                tint = Image.new("RGBA", (rw, rh), (rgb[0], rgb[1], rgb[2], 74))
                edge = ImageChops.subtract(m_ren.filter(ImageFilter.MaxFilter(5)), m_ren)
                edge_rgba = Image.new("RGBA", (rw, rh), (rgb[0], rgb[1], rgb[2], 245))
                overlay.paste(tint, (0, 0), m_ren)
                overlay.paste(edge_rgba, (0, 0), edge)
                bbox_m = m_ren.getbbox()
                if bbox_m:
                    anchor_rx, anchor_ry = bbox_m[0], bbox_m[1]
            else:
                draw_ov.rectangle([rx1, ry1, rx2, ry2], fill=(rgb[0], rgb[1], rgb[2], 42), outline=(rgb[0], rgb[1], rgb[2], 245), width=stroke_w)
                draw_mask.rectangle([ox1, oy1, ox2, oy2], fill=255)
        else:
            shape = "rect"
            draw_ov.rectangle(
                [rx1, ry1, rx2, ry2],
                fill=(rgb[0], rgb[1], rgb[2], 42),
                outline=(rgb[0], rgb[1], rgb[2], 245),
                width=stroke_w,
            )
            draw_mask.rectangle([ox1, oy1, ox2, oy2], fill=255)

        cx = min(rw - badge_r - 2, max(badge_r + 2, anchor_rx + badge_r))
        cy = min(rh - badge_r - 2, max(badge_r + 2, anchor_ry + badge_r))
        draw_ov.ellipse(
            [cx - badge_r, cy - badge_r, cx + badge_r, cy + badge_r],
            fill=(rgb[0], rgb[1], rgb[2], 250),
            outline=(255, 255, 255, 255),
            width=max(2, stroke_w // 2),
        )
        label = str(idx)
        tb = draw_ov.textbbox((0, 0), label, font=font)
        tw = tb[2] - tb[0]
        th = tb[3] - tb[1]
        draw_ov.text((cx - tw / 2 - tb[0], cy - th / 2 - tb[1]), label, fill=(255, 255, 255, 255), font=font)

        arrow_obj = b.get("arrow") if isinstance(b.get("arrow"), dict) else None
        exported_arrow = None
        if arrow_obj and all(k in arrow_obj for k in ("fromX", "fromY", "toX", "toY")):
            afx = max(0.0, min(1.0, float(arrow_obj["fromX"])))
            afy = max(0.0, min(1.0, float(arrow_obj["fromY"])))
            atx = max(0.0, min(1.0, float(arrow_obj["toX"])))
            aty = max(0.0, min(1.0, float(arrow_obj["toY"])))
            if math.hypot((atx - afx) * rw, (aty - afy) * rh) >= 8.0:
                _draw_arrow_marker(draw_ov, afx * rw, afy * rh, atx * rw, aty * rh, rgb, stroke_w, idx, small_font)
                arrow_count += 1
                exported_arrow = {
                    "from": [round(afx, 4), round(afy, 4)],
                    "to": [round(atx, 4), round(aty, 4)],
                    "orig_from": [int(round(afx * orig_w)), int(round(afy * orig_h))],
                    "orig_to": [int(round(atx * orig_w)), int(round(aty * orig_h))],
                }

        hex_color = (b.get("hexColor") or "").strip().upper()
        if not HEX_COLOR_RE.match(hex_color):
            hex_color = ""
        else:
            hex_count += 1

        rec_e = {
            "id": idx,
            "role": "edit",
            "shape": shape,
            "tag": (b.get("tag") or "").strip(),
            "instruction": (b.get("instruction") or "").strip(),
            "hex_color": hex_color,
            "ref_image_path": (b.get("refImagePath") or "").strip(),
            "arrow": exported_arrow,
            "line": exported_line,
            "light_meta": light_meta if shape == "light_strip" else None,
            "wand_meta": wand_meta if shape == "wand" else None,
            "norm": [round(nx1, 4), round(ny1, 4), round(nx2, 4), round(ny2, 4)],
            "orig_rect": f"{ox1},{oy1},{ox2},{oy2}",
            "orig_polygon": orig_poly_str,
            "orig_px": {"x1": ox1, "y1": oy1, "x2": ox2, "y2": oy2, "w": ox2 - ox1, "h": oy2 - oy1},
        }
        exported_edits.append(rec_e)
        exported_boxes.append(rec_e)

    if task_mode == "edit" and not exported_edits and not global_note and not aspect_changed and not light_gizmo:
        return {"ok": False, "error": "请至少标注一个修改区域、启用 3D 主光源、切换目标画幅，或填写整图修改说明（仅标保护区无法确定修改目标）。"}

    if exported_protects:
        full_mask = ImageChops.subtract(full_mask, protect_mask)

    merged = Image.alpha_composite(canvas, overlay).convert("RGB")

    parent_dir = img_path.parent
    if parent_dir.name.lower() == "ai":
        ann_dir = parent_dir / "_annotations"
    else:
        ann_dir = parent_dir / "AI" / "_annotations"
    ann_dir.mkdir(parents=True, exist_ok=True)

    now_dt = datetime.now()
    base_ts = now_dt.strftime("%Y%m%d_%H%M%S_") + f"{now_dt.microsecond // 1000:03d}"
    stem = img_path.stem
    ts = base_ts
    seq = 2
    while (
        (ann_dir / f"{stem}_annotations_{ts}.json").exists()
        or (ann_dir / f"{stem}_annotated_{ts}.png").exists()
        or (ann_dir / f"{stem}_mask_{ts}.png").exists()
        or (ann_dir / f"{stem}_protect_mask_{ts}.png").exists()
    ):
        ts = f"{base_ts}_{seq:02d}"
        seq += 1
    ann_png = ann_dir / f"{stem}_annotated_{ts}.png"
    ann_json = ann_dir / f"{stem}_annotations_{ts}.json"
    mask_png = ann_dir / f"{stem}_mask_{ts}.png"
    protect_mask_png = ann_dir / f"{stem}_protect_mask_{ts}.png"

    mask_saved_path = ""
    protect_mask_saved_path = ""
    if task_mode != "segment" and exported_boxes:
        merged.save(ann_png, format="PNG", optimize=True)
        if exported_edits:
            full_mask.save(mask_png, format="PNG", optimize=True)
            mask_saved_path = str(mask_png.resolve())
        if exported_protects:
            protect_mask.save(protect_mask_png, format="PNG", optimize=True)
            protect_mask_saved_path = str(protect_mask_png.resolve())
    elif exported_boxes:
        merged.save(ann_png, format="PNG", optimize=True)

    meta = {
        "created_at": now_dt.isoformat(timespec="milliseconds"),
        "engine_mode": engine_mode,
        "comfy_edit_type": comfy_edit_type,
        "comfy_ai_strength": comfy_ai_strength,
        "comfy_fast": comfy_fast,
        "comfy_relight": comfy_relight,
        "task_mode": task_mode,
        "split_layers": split_layers,
        "source_image": str(img_path.resolve()),
        "base_hd_image": str(base_path.resolve()) if base_path else "",
        "id_map_image": str(id_map_path.resolve()) if id_map_path else "",
        "ref_images": [{"path": str(item["path"].resolve()), "role": item["role"]} for item in ref_items],
        "annotated_image": str(ann_png.resolve()) if exported_boxes else "",
        "mask_image": mask_saved_path,
        "protect_mask_image": protect_mask_saved_path,
        "has_irregular_mask": has_irregular_mask,
        "orig_size": {"width": orig_w, "height": orig_h},
        "orig_aspect_ratio": orig_aspect,
        "requested_aspect_ratio": requested_aspect,
        "aspect_ratio": aspect_ratio,
        "aspect_changed": aspect_changed,
        "expand_direction": expand_direction,
        "size_tier": size_tier,
        "thinking_level": thinking_level,
        "style_preset": style_preset,
        "restore_composite": restore_composite,
        "guard_switches": guard_switches,
        "recipe_hint": recipe_hint,
        "light_gizmo": light_gizmo,
        "global_note": global_note,
        "boxes": exported_boxes,
        "edit_boxes": exported_edits,
        "protect_boxes": exported_protects,
    }
    ann_json.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    cfg = load_local_config()
    prompt_engine = (os.environ.get("JOYUAN_ANNOTATOR_PROMPT_ENGINE") or cfg.get("promptEngine") or "").strip()
    composite_cmd = (os.environ.get("JOYUAN_ANNOTATOR_COMPOSITE_CMD") or cfg.get("compositeCmd") or "").strip()
    engine_prefix = f"通过 **{prompt_engine}** " if prompt_engine else ""

    lines: list[str] = []
    next_img_idx = 2

    effective_edit_type = comfy_edit_type
    effective_relight = comfy_relight
    if engine_mode == "comfy_route_c" and task_mode == "edit" and not aspect_changed:
        if effective_edit_type == "auto":
            light_keywords = ("光带", "灯带", "打光", "调光", "色温", "熄灭灯带", "仅亮已有灯", "暖光", "冷光", "lighting", "relight")
            has_light_strip = any(eb.get("shape") == "light_strip" for eb in exported_edits)
            joined_box_text = " ".join(
                f"{eb.get('tag', '')} {eb.get('instruction', '')}" for eb in exported_edits
            )
            all_text = f"{recipe_hint} {global_note} {joined_box_text}".lower()
            if comfy_relight or has_light_strip or light_gizmo or any(kw in all_text for kw in light_keywords):
                effective_edit_type = "lighting"
            elif (
                any("材质" in (eb.get("tag") or "") for eb in exported_edits)
                or any(item.get("role") == "material" for item in ref_items)
                or any(eb.get("ref_image_path") or eb.get("hex_color") for eb in exported_edits)
            ):
                effective_edit_type = "material"
            else:
                effective_edit_type = "object"
        if effective_edit_type == "lighting":
            effective_relight = True

    if task_mode == "segment":
        lines.append(
            f"请{engine_prefix}基于原图生成一张**像素级实例分割 / Color-ID 材质通道辅助图**（目标规格：**`{size_tier}`**，画幅：`--aspect {aspect_ratio}`，思考深度：`--thinking {thinking_level}`，质感预设：`--style {style_preset}`）："
        )
        lines.append("")
        lines.append(f"- **干净原图（`IMAGE 1`）**：`{img_path.resolve()}`（`{orig_w}x{orig_h}`）")
        lines.append(f"- **任务元数据**：`{ann_json.resolve()}`")
        lines.append("")
        lines.append("### 材质通道分割要求（Promptable Dense Visual Perception）")
        lines.append("- 将原图中每一类不同材质与独立区域（各面墙体、吊顶、地面、门窗玻璃框、木饰面、石材台面、软装家具、灯具、绿植等）分割为**高对比度纯平单色块（Color-ID Segmentation Mask）**。")
        lines.append("- **严格禁止阴影、光斑、高光、渐变与材质纹理**，同一材质面保持颜色均一平整，边缘保持像素级锐利边界，严格锁死原图构图、镜头透视与结构轮廓。")
        if global_note:
            lines.append(f"- **附加分割重点**：{global_note}")
        lines.append("- 生成保存后，可在画板工具栏切换「魔棒」并导入此通道图，一键点选整面墙/地面统一换材质（保存到同级 `AI\\` 新文件，绝不覆盖原图）。")

    elif task_mode == "cutout":
        aspect_cut_note = f"（由原图 {orig_aspect} 适配目标画幅居中留白）" if aspect_changed else ""
        lines.append(
            f"请{engine_prefix}从原图中**精准提取透明 PNG 素材**（目标规格：**`{size_tier}`**，画幅：`--aspect {aspect_ratio}`{aspect_cut_note}，思考深度：`--thinking {thinking_level}`，质感预设：`--style {style_preset}`）："
        )
        lines.append("")
        lines.append(f"- **干净原图（`IMAGE 1`）**：`{img_path.resolve()}`（`{orig_w}x{orig_h}`）")
        if exported_boxes:
            lines.append(f"- **标注定位指引图（`IMAGE {next_img_idx}`，仅定位目标物体，成图必须彻底移除标线）**：`{ann_png.resolve()}`")
            next_img_idx += 1
        if mask_saved_path and has_irregular_mask:
            lines.append(f"- **原生黑白精准蒙版（`IMAGE {next_img_idx}`，白色=待提取物体，黑色=背景舍弃）**：`{mask_saved_path}`")
            next_img_idx += 1
        lines.append(f"- **任务元数据**：`{ann_json.resolve()}`")
        lines.append("")
        lines.append("### 透明通道抠图要求（Native Alpha PNG Cutout）")
        lines.append("- 仅提取所标注的目标单品/物件，**完全独立置于纯透明背景 PNG 上（原生 Alpha 透明通道，无地面、无投射背景底色、无棋盘格假透明、无白边/黑边杂边）**。")
        lines.append("- 完整保留物体自身的原有结构比例、材质细节、透明/镂空/植物叶片或绒毛边缘细节，不改变单品本身造型。")
        if exported_boxes:
            for eb in exported_boxes:
                inst = eb["instruction"] or "完整提取该标定物件"
                hex_part = f"【统一主色调 HEX: {eb['hex_color']}】" if eb["hex_color"] else ""
                lines.append(f"- **提取区域 {eb['id']}**（`{eb['shape']}`，`--rect {eb['orig_rect']}`）：{inst}{hex_part}")
        if global_note:
            lines.append(f"- **补充要求**：{global_note}")
        lines.append("- **输出保存**：务必保留原始 `RGBA` 透明通道保存为新 PNG 文件到同级 `AI\\`（绝不覆盖原图）。")

    elif task_mode == "split":
        lines.append(
            f"请{engine_prefix}对这张图执行**场景多图层拆解（Canvas-Aligned Layer Decomposition）**（目标规格：**`{size_tier}`**，画幅：`--aspect {aspect_ratio}`，思考深度：`--thinking {thinking_level}`，质感预设：`--style {style_preset}`）："
        )
        lines.append("")
        lines.append(f"- **干净原图（`IMAGE 1`）**：`{img_path.resolve()}`（`{orig_w}x{orig_h}`）")
        if exported_boxes:
            lines.append(f"- **标注拆分指引图（`IMAGE {next_img_idx}`，仅定位参考）**：`{ann_png.resolve()}`")
            next_img_idx += 1
        if mask_saved_path and has_irregular_mask:
            lines.append(f"- **前景精准蒙版（`IMAGE {next_img_idx}`，白色=优先独立拆分出的前景区）**：`{mask_saved_path}`")
            next_img_idx += 1
        lines.append(f"- **任务元数据**：`{ann_json.resolve()}`")
        lines.append("")
        lines.append("### 分层拆解核心要求（务必保持原生透明通道与画布对齐）")
        lines.append("- 将画面拆分为多张**独立、带原生 Alpha 透明通道的 PNG 图层**，每张图层严格锁定原图的画布尺寸、透视角度、像素坐标与比例对齐。")
        lines.append("- 移除前景物体后，**自动高质量补全被前景遮挡的背景墙面、地面材质与建筑结构细节**，确保底图层与各前景层在 PPT/PS 中叠合时严丝合缝。")
        if exported_boxes:
            for eb in exported_boxes:
                inst = eb["instruction"] or f"作为独立透明图层 {eb['id']} 拆出并补全背后遮挡"
                lines.append(f"- **指定拆分图层 {eb['id']}**（`--rect {eb['orig_rect']}`）：{inst}")
        elif split_layers:
            lines.append(f"- **建议拆分的图层列表**：{'、'.join(split_layers)}（外加 1 张补全遮挡后的纯净空间背景底图）。")
        else:
            lines.append("- **建议自动拆分维度**：纯净空间建筑背景底图（含墙顶地面补全）、主要硬装/门窗层、软装家具层、绿植/灯具/文字层。")
        if global_note:
            lines.append(f"- **补充要求**：{global_note}")
        lines.append("- 保存各独立透明图层 PNG 到同级 `AI\\` 目录（带 `_layer01` 等后缀，绝不覆盖原图）。")

    else:
        if aspect_changed and not exported_boxes:
            if engine_mode == "standard":
                lines.append(
                    f"请使用当前可用的图像编辑 / 内置生图工具，将这张图由原图比例 `{orig_aspect}` 调整并智能扩图至目标画幅 **`{aspect_ratio}`**（参考规格：**`{size_tier}`**，质感偏好：`{style_preset}`）："
                )
            else:
                lines.append(
                    f"请{engine_prefix}对这张图执行**画幅比例调整与 AI 智能扩图（Outpainting）**（从原图 `{orig_aspect}` 扩展为目标画幅：**`{aspect_ratio}`**，参数：`--aspect {aspect_ratio}`，目标规格：**`{size_tier}`**，思考深度：`--thinking {thinking_level}`，质感预设：`--style {style_preset}`）："
                )
        elif engine_mode == "comfy_route_c" and not aspect_changed:
            comfy_cmd = (os.environ.get("JOYUAN_ANNOTATOR_COMFY_ENGINE_CMD") or cfg.get("comfyEngineCmd") or "").strip()
            comfy_label = (os.environ.get("JOYUAN_ANNOTATOR_COMFY_ENGINE_LABEL") or cfg.get("comfyEngineLabel") or "路线 C · 本地/局域网 ComfyUI").strip()
            edit_type_cn = {"material": "局部换材质", "lighting": "局部/氛围调光", "object": "局部改图/增删"}.get(effective_edit_type, effective_edit_type)
            lines.append(
                f"请优先通过 **{comfy_label}** 执行本次免费局改任务（模式：**`{edit_type_cn}`**，0 费用、蒙版外 0px 零漂移、严禁擅自增项）："
            )
        elif engine_mode == "standard":
            aspect_std_note = f"（由原图 `{orig_aspect}` 智能扩图至 `{aspect_ratio}`）" if aspect_changed else ""
            lines.append(
                f"请使用当前可用的图像编辑 / 内置生图工具，按我在改图画板里的标注局部修改这张图（目标画幅 `{aspect_ratio}`{aspect_std_note}，参考规格：**`{size_tier}`**，质感偏好：`{style_preset}`）："
            )
        else:
            aspect_b3_note = f"（由原图 {orig_aspect} 智能扩图调整）" if aspect_changed else ""
            lines.append(
                f"请{engine_prefix}按我在改图画板里的标注局部修改这张图（目标规格：**`{size_tier}`**，画幅：`--aspect {aspect_ratio}`{aspect_b3_note}，思考深度：`--thinking {thinking_level}`，质感预设：`--style {style_preset}`）："
            )
        lines.append("")
        lines.append(f"- **干净待改原图（`IMAGE 1`）**：`{img_path.resolve()}`（`{orig_w}x{orig_h}`）")
        if exported_boxes:
            lines.append(
                f"- **彩色标号指引图（`IMAGE {next_img_idx}`，仅定位与箭头方向参考，成图必须彻底移除所有框线、涂抹色块、数字与箭头）**：`{ann_png.resolve()}`"
            )
            next_img_idx += 1
        if mask_saved_path and has_irregular_mask:
            lines.append(
                f"- **原生黑白精准蒙版（`IMAGE {next_img_idx}`，白色区域=仅允许修改的部分，纯黑色区域=严格锁定严禁改动）**：`{mask_saved_path}`"
            )
            next_img_idx += 1
        if protect_mask_saved_path:
            lines.append(
                f"- **🛡️ 蓝色硬保护蒙版（白色=绝对锁定 0 改动区，LOGO/文字/构件严禁任何重绘或模糊）**：`{protect_mask_saved_path}`"
            )
        for r_idx, item in enumerate(ref_items, start=1):
            rp = item["path"]
            role = item["role"]
            if role == "font":
                lines.append(
                    f"- **自定义字体样式参考图 {r_idx}（`IMAGE {next_img_idx}`，严格参照此图字形、笔画粗细、字体气质替换对应标注区的招牌/导视文字）**：`{rp.resolve()}`"
                )
            else:
                lines.append(
                    f"- **材质/风格参考图 {r_idx}（`IMAGE {next_img_idx}`，仅提取其指定材质、软装或造型迁移至对应标注区，严禁带入无关建筑结构）**：`{rp.resolve()}`"
                )
            next_img_idx += 1
        if base_path and base_path.resolve() != img_path.resolve():
            lines.append(f"- **原始高清底图（如需升 2K/4K 主次反转锚定或原片回贴）**：`{base_path.resolve()}`")
        if mask_saved_path and not has_irregular_mask:
            lines.append(f"- **原图尺寸黑白蒙版（供无损回贴参考）**：`{mask_saved_path}`")
        lines.append(f"- **精确像素坐标文件**：`{ann_json.resolve()}`")
        lines.append("")

        if exported_edits:
            shape_cn = {
                "rect": "矩形框",
                "polygon": "多边形蒙版",
                "brush": "画笔蒙版",
                "wand": "同色魔棒蒙版",
                "pin": "引线点选",
                "light_strip": "矢量光带",
            }
            lines.append("### 分区域修改要求（选区外未标注区域请严格保持原结构、透视、材质与灯光不变）")
            for eb in exported_edits:
                tag_prefix = f"[{eb['tag']}] " if eb["tag"] else ""
                inst = eb["instruction"] or ("按箭头方向移动位置" if eb["arrow"] else "请按局部真实摄影质感优化")
                extras: list[str] = []
                if eb["hex_color"]:
                    extras.append(f"【精准指定色号 `HEX {eb['hex_color']}`，保留真实材质表面纹理、褶皱与自然光影】")
                if eb["arrow"]:
                    tx, ty = eb["arrow"]["orig_to"]
                    extras.append(f"【涂鸦箭头移动：将该区域物体沿图中箭头移至原图坐标 `({tx},{ty})` 附近，原位置用连续背景自然补全，并彻底擦除指引箭头】")
                if eb.get("ref_image_path"):
                    extras.append(f"【本编号专属参考图：`{eb['ref_image_path']}`，仅作用于本编号所指材质面/软装单品，请严格按此参考图替换】")
                if eb.get("shape") == "pin":
                    extras.append("【引线点选模式：请先自动识别箭头靶心所指的具体部位与原材质/软装，再对该整片连续材质面或整件软装单品做精准替换，成图彻底移除引线与圆标】")
                if eb.get("shape") == "light_strip":
                    lm = eb.get("light_meta") or {}
                    kel = str(lm.get("kelvin") or "").upper()
                    orig_line = (eb.get("line") or {}).get("orig")
                    seg_txt = f"起止像素 `({orig_line[0]},{orig_line[1]})→({orig_line[2]},{orig_line[3]})`" if orig_line else ""
                    if kel != "OFF":
                        intens = int(lm.get("intensity") or 100)
                        ldir = lm.get("direction") or "双侧漫射"
                        extras.append(
                            f"【矢量光带 · 见光不见灯两阶段解耦：{seg_txt}，{ldir}，亮度 {intens}%；阶段1仅在隐蔽灯槽边缘出光，严禁生成外露灯管/发光条/假灯罩实体；阶段2按物理平方反比自然衰减照亮相邻饰面肌理，成图彻底擦除矢量锚点与指引线】"
                        )
                    elif seg_txt:
                        extras.append(f"【矢量路径熄灯：{seg_txt}，彻底关闭该处灯槽发光并还原自然暗槽阴影】")
                extra_txt = " ".join(extras)
                if engine_mode == "standard":
                    opx = eb["orig_px"]
                    coord_desc = f"`{shape_cn.get(eb['shape'], eb['shape'])}`，原图位置范围 `x={opx['x1']}..{opx['x2']}, y={opx['y1']}..{opx['y2']}`"
                else:
                    coord_desc = f"`{shape_cn.get(eb['shape'], eb['shape'])}`，外接 `--rect {eb['orig_rect']}`"
                    if eb["orig_polygon"]:
                        coord_desc += f"，顶点 `--polygon {eb['orig_polygon']}`"
                lines.append(f"- **区域 {eb['id']}**（{coord_desc}）：{tag_prefix}{inst}" + (f" {extra_txt}" if extra_txt else ""))
            lines.append("")

        if exported_protects:
            lines.append("### 🛡️ 硬保护区（红改蓝保 · 严禁任何改动或像素漂移）")
            for ep in exported_protects:
                lines.append(
                    f"- **保护区 {ep['id']}**（蓝色虚线锁定，`--protect-rect {ep['orig_rect']}`）：{ep['instruction']}（0px 严格锁死原图清晰度、文字笔画与原色，绝不重绘）"
                )
            lines.append("")

        if aspect_changed:
            if expand_direction == "horizontal":
                expand_desc = "以原图完整主体为基准，向左右两侧自然延伸扩展画面（Outpainting），延续原有的建筑空间结构、墙顶地面材质纹理、透视灭点与自然光影，严禁拉伸变形、压扁或强行裁切原图核心主体。"
            elif expand_direction == "vertical":
                expand_desc = "以原图核心主体为基准，向上下（天花吊顶与地面前景）自然延伸扩展画面（Outpainting），延续原有的建筑透视、材质纹理与光影氛围，严禁拉伸变形或强行裁切原图核心主体。"
            else:
                expand_desc = "保持原图主体比例与透视严禁拉伸变形，自然微调并延伸边缘画面以适配目标画幅。"
            lines.append(f"### 画幅比例调整与 AI 智能扩图要求（{orig_aspect} → {aspect_ratio}）")
            lines.append(f"- **目标画幅**：`{aspect_ratio}`（原图尺寸 `{orig_w}x{orig_h}`，约 `{orig_aspect}`）。")
            lines.append(f"- **画面延伸策略**：{expand_desc}")
            lines.append("- **边缘融合**：原图边界与新生成延伸区之间必须无缝过渡、光照色温与镜头畸变保持完全一致，不得出现生硬接缝或重复伪影。")
            lines.append("")

        if global_note:
            lines.append(f"### 整图补充说明\n{global_note}\n")

        if light_gizmo:
            lines.append("### ☀️ 3D 主光源方向与物理影调控制（3D Light Gizmo）")
            lines.append(f"- **中文打光方向**：{light_gizmo['promptZh']}（严禁改变原建筑结构几何、材质造型与品牌标识，仅按此主光入射角重塑空间明暗过渡与真实投影落向）。")
            lines.append(f"- **物理布光英文描述**：`{light_gizmo['promptEn']}`")
            lines.append("")

        if guard_switches:
            guard_desc_map = {
                "lock_geometry": "严格锁死原图相机机位、两点透视、墙柱结构、开口比例与构图，严禁任何几何漂移",
                "existing_lights_only": "仅点亮原图已有的灯具与灯槽，严禁擅自新增任何额外灯具、吊灯或筒灯",
                "preserve_coarse_texture": "严格保留原片手批粗肌理艺术漆、石材孔洞与木纹凹凸，绝不磨皮变平",
                "json_guard": "启用五层 JSON 结构化防跑偏约束（执行生图脚本时建议附加 --json-guard）",
            }
            active_descs = [guard_desc_map[g] for g in guard_switches if g in guard_desc_map]
            if active_descs:
                lines.append("### 防跑偏硬约束开关（不可违背）")
                for desc in active_descs:
                    lines.append(f"- {desc}")
                if "json_guard" in guard_switches:
                    guard_json = {
                        "layer1_project_context": {
                            "recipe_hint": recipe_hint or "annotator_local_edit",
                            "target_aspect": aspect_ratio,
                            "size_tier": size_tier,
                        },
                        "layer2_hard_constraints": {
                            "geometry_fidelity": "LOCKED_STRICT" if "lock_geometry" in guard_switches else "PRESERVE_INTENT",
                            "existing_lights_only": "existing_lights_only" in guard_switches,
                            "preserve_coarse_texture": "preserve_coarse_texture" in guard_switches,
                            "edit_region_count": len(exported_edits),
                            "protect_region_count": len(exported_protects),
                            "hard_protect_regions": [ep["orig_rect"] for ep in exported_protects],
                            "protect_mask_image": protect_mask_saved_path,
                            "remove_all_guide_overlays": True,
                        },
                        "layer3_scene_lighting": {
                            "light_gizmo": light_gizmo,
                        } if light_gizmo else None,
                        "layer5_camera_photography": {
                            "exclusions": "No CGI plastic gloss, no extra unrequested light fixtures, no remaining colored boxes/badges/arrows."
                        },
                    }
                    lines.append("```json")
                    lines.append(json.dumps(guard_json, ensure_ascii=False, indent=2))
                    lines.append("```")
                lines.append("")

        if engine_mode == "comfy_route_c" and not aspect_changed:
            comfy_cmd = (os.environ.get("JOYUAN_ANNOTATOR_COMFY_ENGINE_CMD") or cfg.get("comfyEngineCmd") or "").strip()
            cmd_parts = [comfy_cmd or "python joyuan_comfy_edit.py"]
            cmd_parts.append(f'--image "{img_path.resolve()}"')
            cmd_parts.append(f"--edit-type {effective_edit_type}")
            if mask_saved_path:
                cmd_parts.append(f'--mask "{mask_saved_path}"')
            if protect_mask_saved_path:
                cmd_parts.append(f'--protect-mask "{protect_mask_saved_path}"')
            for item in ref_items:
                cmd_parts.append(f'--ref "{item["path"].resolve()}"')
            if comfy_ai_strength is not None:
                cmd_parts.append(f"--ai-strength {comfy_ai_strength:.2f}")
            if comfy_fast:
                cmd_parts.append("--fast")
            if effective_relight:
                cmd_parts.append("--relight")
            lines.append("### 路线 C 执行参数建议（2K/4K 大图自动启用局部裁切无损回贴）")
            lines.append("```text")
            lines.append(" ".join(cmd_parts))
            lines.append("```")
            if effective_relight:
                lines.append("- **Relight 调光说明**：脚本将自动挂载 Relighting LoRA；若仅在灯槽处画线，将自动温和扩张受光影响区并柔化羽化，严禁在未标注处新增任何灯具。")
            lines.append("- **回退边界**：若路线 C 节点离线（退出码 `43`），或本次任务涉及在蒙版内新写复杂中文字，请自动平滑回退路线 A（Nano Banana）执行。")
            lines.append("- **输出保存**：生成新版本文件到同级 `AI\\` 目录（绝不覆盖原图），并验收像素与零增项。")
        elif restore_composite and exported_boxes:
            cmd_hint = f"请使用 {composite_cmd} " if composite_cmd else "请"
            if mask_saved_path:
                lines.append(
                    f"- **开启原片无损局部回贴**：出图验收通过后，{cmd_hint}直接使用导出的黑白蒙版 `--mask \"{mask_saved_path}\"`（搭配适当 `--feather` 羽化与 `--match-color` 色温对齐）将改好的局部无损回贴到原图，确保选区外 100% 保持原片原始像素清晰度。"
                )
            else:
                rects_str = " / ".join(eb["orig_rect"] for eb in exported_boxes)
                lines.append(
                    f"- **开启原片无损局部回贴**：出图验收通过后，{cmd_hint}按上述框选坐标（`{rects_str}`，搭配适当羽化与色温对齐）将改好的区域羽化回贴到原图，确保框外 100% 保持原片原始像素清晰度。"
                )
        else:
            if aspect_changed and not exported_boxes:
                lines.append("- 成图严格保持原图主体不变形，保存到同级 `AI\\` 新版本文件（绝不覆盖原图）并验收扩图边缘过渡自然度。")
            else:
                lines.append("- 成图务必移除所有彩色方框、涂抹色块、数字圆标与移动箭头，保存到同级 `AI\\` 新版本文件（绝不覆盖原图）并验收像素。")

    return {
        "ok": True,
        "engineMode": engine_mode,
        "comfyEditType": effective_edit_type if engine_mode == "comfy_route_c" else "",
        "comfyAiStrength": comfy_ai_strength if engine_mode == "comfy_route_c" else None,
        "comfyFast": comfy_fast if engine_mode == "comfy_route_c" else False,
        "comfyRelight": effective_relight if engine_mode == "comfy_route_c" else False,
        "taskMode": task_mode,
        "annotatedImagePath": str(ann_png.resolve()) if exported_boxes else "",
        "maskImagePath": mask_saved_path,
        "protectMaskImagePath": protect_mask_saved_path,
        "annotationJsonPath": str(ann_json.resolve()),
        "boxCount": len(exported_boxes),
        "editCount": len(exported_edits),
        "protectCount": len(exported_protects),
        "hasIrregularMask": has_irregular_mask,
        "arrowCount": arrow_count,
        "hexCount": hex_count,
        "origAspectRatio": orig_aspect,
        "aspectRatio": aspect_ratio,
        "aspectChanged": aspect_changed,
        "thinkingLevel": thinking_level,
        "stylePreset": style_preset,
        "guardSwitches": guard_switches,
        "recipeHint": recipe_hint,
        "lightGizmo": light_gizmo,
        "refCount": len(ref_items),
        "message": "\n".join(lines),
        "meta": meta,
    }


def parse_semver(ver: str) -> tuple[int, int, int]:
    cleaned = str(ver or "").strip().lstrip("vV").split("-", 1)[0]
    parts = cleaned.split(".")
    if len(parts) != 3:
        return (0, 0, 0)
    try:
        return (int(parts[0]), int(parts[1]), int(parts[2]))
    except ValueError:
        return (0, 0, 0)


def _cache_file_path() -> Path:
    return Path.home() / ".gemini" / "plugin_data" / "joyuan-annotator" / "update_check_cache.json"


def _write_update_cache(payload: dict) -> None:
    try:
        fp = _cache_file_path()
        fp.parent.mkdir(parents=True, exist_ok=True)
        fp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def cmd_check_update(req: dict) -> dict:
    current_ver = str(req.get("currentVersion") or "0.0.0").strip().lstrip("vV")
    force = bool(req.get("force", False))
    cfg = load_local_config()
    if os.environ.get("JOYUAN_ANNOTATOR_NO_UPDATE_CHECK") == "1" or cfg.get("checkUpdates") is False:
        return {
            "ok": True,
            "checked": False,
            "disabled": True,
            "currentVersion": current_ver,
            "hasUpdate": False,
        }

    cache_fp = _cache_file_path()
    now_ts = time.time()
    if not force and cache_fp.is_file():
        try:
            cached = json.loads(cache_fp.read_text(encoding="utf-8"))
            if (now_ts - float(cached.get("checkedAt", 0))) < UPDATE_CACHE_TTL_SEC:
                latest_ver = str(cached.get("latestVersion") or "").lstrip("vV")
                has_upd = parse_semver(latest_ver) > parse_semver(current_ver)
                return {
                    "ok": True,
                    "checked": True,
                    "fromCache": True,
                    "currentVersion": current_ver,
                    "latestVersion": latest_ver,
                    "hasUpdate": has_upd,
                    "releaseUrl": str(cached.get("releaseUrl") or ""),
                    "downloadUrl": str(cached.get("downloadUrl") or ""),
                    "releaseNotes": str(cached.get("releaseNotes") or ""),
                }
        except Exception:
            pass

    try:
        request = urllib.request.Request(
            RELEASE_API_URL,
            headers={
                "User-Agent": f"joyuan-annotator/{current_ver}",
                "Accept": "application/vnd.github+json",
            },
        )
        with urllib.request.urlopen(request, timeout=4) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return {
            "ok": True,
            "checked": False,
            "currentVersion": current_ver,
            "hasUpdate": False,
        }

    tag_name = str(data.get("tag_name") or "").strip()
    latest_ver = tag_name.lstrip("vV")
    release_url = str(data.get("html_url") or f"https://github.com/{GITHUB_REPO}/releases").strip()
    notes_raw = str(data.get("body") or "").strip()
    release_notes = (notes_raw[:400] + "...") if len(notes_raw) > 400 else notes_raw

    download_url = ""
    for asset in (data.get("assets") or []):
        if not isinstance(asset, dict):
            continue
        cand = str(asset.get("browser_download_url") or "").strip()
        if cand.startswith(ALLOWED_DOWNLOAD_PREFIX) and cand.lower().endswith(".zip"):
            download_url = cand
            break

    cache_payload = {
        "checkedAt": now_ts,
        "latestVersion": latest_ver,
        "releaseUrl": release_url,
        "downloadUrl": download_url,
        "releaseNotes": release_notes,
    }
    _write_update_cache(cache_payload)

    return {
        "ok": True,
        "checked": True,
        "fromCache": False,
        "currentVersion": current_ver,
        "latestVersion": latest_ver,
        "hasUpdate": parse_semver(latest_ver) > parse_semver(current_ver),
        "releaseUrl": release_url,
        "downloadUrl": download_url,
        "releaseNotes": release_notes,
    }


def cmd_apply_update(req: dict) -> dict:
    download_url = str(req.get("downloadUrl") or "").strip()
    plugin_root_raw = str(req.get("pluginRoot") or "").strip()
    target_ver = str(req.get("latestVersion") or "").strip().lstrip("vV")

    if not (download_url.startswith(ALLOWED_DOWNLOAD_PREFIX) and download_url.lower().endswith(".zip")):
        return {"ok": False, "error": "拒绝非官方来源的更新包地址"}

    plugin_root = Path(plugin_root_raw).resolve() if plugin_root_raw else Path("")
    if not plugin_root_raw or not (plugin_root / "plugin.json").is_file():
        return {"ok": False, "error": f"无效的插件安装目录: {plugin_root_raw}"}

    try:
        with tempfile.TemporaryDirectory(prefix="joyuan-annotator-upd-") as tmp_str:
            tmp_dir = Path(tmp_str)
            zip_path = tmp_dir / "release.zip"
            request = urllib.request.Request(
                download_url,
                headers={"User-Agent": "joyuan-annotator-updater"},
            )
            with urllib.request.urlopen(request, timeout=30) as resp, open(zip_path, "wb") as out_f:
                shutil.copyfileobj(resp, out_f)

            with zipfile.ZipFile(zip_path, "r") as zf:
                names = zf.namelist()
                for member in names:
                    norm_m = member.replace("\\", "/")
                    if norm_m.startswith("/") or ".." in norm_m.split("/"):
                        return {"ok": False, "error": "更新包包含非法路径，已中止安装"}
                if "joyuan-annotator/plugin.json" not in names or "joyuan-annotator/dist/server.mjs" not in names:
                    return {"ok": False, "error": "更新包结构不完整，已中止安装"}
                zf.extractall(tmp_dir)

            src_pkg = tmp_dir / "joyuan-annotator"
            for fname in ("plugin.json", "mcp_config.json"):
                src_f = src_pkg / fname
                if src_f.is_file():
                    shutil.copy2(src_f, plugin_root / fname)
            for dname in ("assets", "dist"):
                src_d = src_pkg / dname
                if src_d.is_dir():
                    dst_d = plugin_root / dname
                    shutil.copytree(src_d, dst_d, dirs_exist_ok=True)
                    pycache = dst_d / "__pycache__"
                    if pycache.is_dir():
                        shutil.rmtree(pycache, ignore_errors=True)
    except Exception as exc:
        return {"ok": False, "error": f"在线更新失败: {exc}"}

    _write_update_cache(
        {
            "checkedAt": time.time(),
            "latestVersion": target_ver,
            "releaseUrl": f"https://github.com/{GITHUB_REPO}/releases/tag/v{target_ver}" if target_ver else "",
            "downloadUrl": download_url,
            "releaseNotes": "",
        }
    )
    return {
        "ok": True,
        "updatedTo": target_ver,
        "pluginRoot": str(plugin_root),
        "restartRequired": True,
    }


def main() -> int:
    raw = sys.stdin.read()
    try:
        req = json.loads(raw) if raw.strip() else {}
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"无效 JSON 输入: {exc}"}, ensure_ascii=False))
        return 1

    action = (req.get("action") or "").strip().lower()
    try:
        if action == "load":
            res = cmd_load(req)
        elif action == "browse":
            res = cmd_browse(req)
        elif action == "recent":
            res = cmd_recent(req)
        elif action == "pick_file":
            res = cmd_pick_file(req)
        elif action == "export":
            res = cmd_export(req)
        elif action == "check_update":
            res = cmd_check_update(req)
        elif action == "apply_update":
            res = cmd_apply_update(req)
        else:
            res = {"ok": False, "error": f"未知 action: {action}"}
    except Exception as exc:
        res = {"ok": False, "error": f"执行失败: {exc}"}

    sys.stdout.write(json.dumps(res, ensure_ascii=False))
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
