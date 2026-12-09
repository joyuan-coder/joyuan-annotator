#!/usr/bin/env python3
"""JOYUAN Annotator - Pure Pillow image loader, fast folder browser, recent-ledger picker, and red-box renderer."""

from __future__ import annotations

import base64
import io
import json
import math
import os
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

from PIL import Image, ImageDraw, ImageFont, ImageOps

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


def cmd_export(req: dict) -> dict:
    img_path = normalize_path(req.get("imagePath", ""))
    if not img_path.is_file():
        return {"ok": False, "error": f"源图片不存在: {img_path}"}

    base_raw = (req.get("baseImagePath") or "").strip()
    base_path = normalize_path(base_raw) if base_raw else None
    if base_path and not base_path.is_file():
        base_path = None

    boxes = req.get("boxes") or []
    global_note = (req.get("globalNote") or "").strip()
    size_tier = (req.get("sizeTier") or "1K").upper()
    if size_tier not in ("1K", "2K", "4K", "8K"):
        size_tier = "1K"
    thinking_level = (req.get("thinkingLevel") or "auto").strip().lower()
    if thinking_level not in ("auto", "minimal", "low", "medium", "high"):
        thinking_level = "auto"
    style_preset = (req.get("stylePreset") or "auto").strip()
    restore_composite = bool(req.get("restoreComposite", False))

    raw_refs = req.get("refImagePaths") or []
    ref_paths: list[Path] = []
    seen_refs: set[str] = {str(img_path.resolve()).lower()}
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
            ref_paths.append(rp)
            if len(ref_paths) >= 3:
                break

    if not boxes and not global_note:
        return {"ok": False, "error": "请至少框选一个修改区域，或填写整图修改说明。"}

    with Image.open(img_path) as raw_img:
        src_img = ImageOps.exif_transpose(raw_img)
        src_img.load()
    orig_w, orig_h = src_img.size
    aspect_ratio = infer_aspect_ratio(orig_w, orig_h)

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

    stroke_w = max(3, int(round(min(rw, rh) * 0.0042)))
    badge_r = max(16, int(round(min(rw, rh) * 0.022)))
    font = load_font(max(18, int(round(badge_r * 1.25))))

    exported_boxes: list[dict] = []
    for idx, b in enumerate(boxes, start=1):
        nx1 = max(0.0, min(1.0, float(b.get("x1", 0.0))))
        ny1 = max(0.0, min(1.0, float(b.get("y1", 0.0))))
        nx2 = max(0.0, min(1.0, float(b.get("x2", 0.0))))
        ny2 = max(0.0, min(1.0, float(b.get("y2", 0.0))))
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

        rgb = BOX_COLORS[(idx - 1) % len(BOX_COLORS)]
        draw_ov.rectangle(
            [rx1, ry1, rx2, ry2],
            fill=(rgb[0], rgb[1], rgb[2], 42),
            outline=(rgb[0], rgb[1], rgb[2], 245),
            width=stroke_w,
        )

        cx = min(rw - badge_r - 2, max(badge_r + 2, rx1 + badge_r))
        cy = min(rh - badge_r - 2, max(badge_r + 2, ry1 + badge_r))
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

        exported_boxes.append(
            {
                "id": idx,
                "tag": (b.get("tag") or "").strip(),
                "instruction": (b.get("instruction") or "").strip(),
                "norm": [round(nx1, 4), round(ny1, 4), round(nx2, 4), round(ny2, 4)],
                "orig_rect": f"{ox1},{oy1},{ox2},{oy2}",
                "orig_px": {"x1": ox1, "y1": oy1, "x2": ox2, "y2": oy2, "w": ox2 - ox1, "h": oy2 - oy1},
            }
        )

    merged = Image.alpha_composite(canvas, overlay).convert("RGB")

    parent_dir = img_path.parent
    if parent_dir.name.lower() == "ai":
        ann_dir = parent_dir / "_annotations"
    else:
        ann_dir = parent_dir / "AI" / "_annotations"
    ann_dir.mkdir(parents=True, exist_ok=True)

    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    stem = img_path.stem
    ann_png = ann_dir / f"{stem}_annotated_{ts}.png"
    ann_json = ann_dir / f"{stem}_annotations_{ts}.json"

    merged.save(ann_png, format="PNG", optimize=True)

    meta = {
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "source_image": str(img_path.resolve()),
        "base_hd_image": str(base_path.resolve()) if base_path else "",
        "ref_images": [str(rp.resolve()) for rp in ref_paths],
        "annotated_image": str(ann_png.resolve()),
        "orig_size": {"width": orig_w, "height": orig_h},
        "aspect_ratio": aspect_ratio,
        "size_tier": size_tier,
        "thinking_level": thinking_level,
        "style_preset": style_preset,
        "restore_composite": restore_composite,
        "global_note": global_note,
        "boxes": exported_boxes,
    }
    ann_json.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    cfg = load_local_config()
    prompt_engine = (os.environ.get("JOYUAN_ANNOTATOR_PROMPT_ENGINE") or cfg.get("promptEngine") or "").strip()
    composite_cmd = (os.environ.get("JOYUAN_ANNOTATOR_COMPOSITE_CMD") or cfg.get("compositeCmd") or "").strip()

    first_line = (
        f"请通过 **{prompt_engine}** 按我在改图画板里的编号框选修改这张图（目标规格：**`{size_tier}`**，画幅：`--aspect {aspect_ratio}`，思考深度：`--thinking {thinking_level}`，质感预设：`--style {style_preset}`）："
        if prompt_engine
        else f"请按我在改图画板里的编号框选局部修改这张图（目标规格：**`{size_tier}`**，画幅：`--aspect {aspect_ratio}`，思考深度：`--thinking {thinking_level}`，质感预设：`{style_preset}`）："
    )

    lines: list[str] = [
        first_line,
        "",
        f"- **干净待改原图（`IMAGE 1`）**：`{img_path.resolve()}`（`{orig_w}x{orig_h}`）",
        f"- **红框编号指引图（`IMAGE 2`，仅定位参考，成图必须彻底移除所有红框与编号）**：`{ann_png.resolve()}`",
    ]
    for r_idx, rp in enumerate(ref_paths, start=1):
        lines.append(
            f"- **材质/风格参考图 {r_idx}（`IMAGE {r_idx + 2}`，仅提取其指定材质、软装或造型迁移至对应红框，严禁带入无关建筑结构）**：`{rp.resolve()}`"
        )
    if base_path and base_path.resolve() != img_path.resolve():
        lines.append(f"- **原始高清底图（如需升 2K/4K 主次反转锚定或原片回贴）**：`{base_path.resolve()}`")
    lines.append(f"- **精确像素坐标文件**：`{ann_json.resolve()}`")
    lines.append("")

    if exported_boxes:
        lines.append("### 分区域修改要求（框外未标注区域请严格保持原结构、透视、材质与灯光不变）")
        for eb in exported_boxes:
            tag_prefix = f"[{eb['tag']}] " if eb["tag"] else ""
            inst = eb["instruction"] or "请按局部真实摄影质感优化"
            lines.append(f"- **区域 {eb['id']}**（原图坐标 `--rect {eb['orig_rect']}`）：{tag_prefix}{inst}")
        lines.append("")

    if global_note:
        lines.append(f"### 整图补充说明\n{global_note}\n")

    if restore_composite:
        rects_str = " / ".join(eb["orig_rect"] for eb in exported_boxes)
        cmd_hint = f"请使用 {composite_cmd} " if composite_cmd else "请"
        lines.append(
            f"- **开启原片无损局部回贴**：出图验收通过后，{cmd_hint}按上述框选坐标（`{rects_str}`，搭配适当羽化与色温对齐）将改好的区域羽化回贴到原图，确保框外 100% 保持原片原始像素清晰度。"
        )
    else:
        lines.append("- 成图务必移除所有彩色方框与数字圆标，保存到同级 `AI\\` 新版本文件（绝不覆盖原图）并验收像素。")

    return {
        "ok": True,
        "annotatedImagePath": str(ann_png.resolve()),
        "annotationJsonPath": str(ann_json.resolve()),
        "boxCount": len(exported_boxes),
        "aspectRatio": aspect_ratio,
        "thinkingLevel": thinking_level,
        "refCount": len(ref_paths),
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
