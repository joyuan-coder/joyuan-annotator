// Pure JS mask, polygon, brush & magic-wand pixel selection engine (zero runtime dependencies)

export function extractImageData(imgEl, targetW = 0, targetH = 0) {
  if (!imgEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return null;
  const maxEdge = 1280;
  let w = targetW > 0 ? Math.round(targetW) : imgEl.naturalWidth;
  let h = targetH > 0 ? Math.round(targetH) : imgEl.naturalHeight;
  if (Math.max(w, h) > maxEdge) {
    const scale = maxEdge / Math.max(w, h);
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
  }
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(imgEl, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

function toHexByte(v) {
  return Math.max(0, Math.min(255, v | 0))
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

export function sampleHexAt(imageData, nx, ny) {
  if (!imageData) return "";
  const { width, height, data } = imageData;
  const sx = Math.max(0, Math.min(width - 1, Math.round(nx * (width - 1))));
  const sy = Math.max(0, Math.min(height - 1, Math.round(ny * (height - 1))));
  const idx = (sy * width + sx) * 4;
  return `#${toHexByte(data[idx])}${toHexByte(data[idx + 1])}${toHexByte(data[idx + 2])}`;
}

export function magicWandSelect(imageData, nx, ny, opts = {}) {
  if (!imageData) return null;
  const { width, height, data } = imageData;
  const tolerance = Math.max(0, Math.min(255, Number(opts.tolerance ?? 24)));
  const contiguous = opts.contiguous !== false;
  const existingMask = opts.existingMask;

  const sx = Math.max(0, Math.min(width - 1, Math.round(nx * (width - 1))));
  const sy = Math.max(0, Math.min(height - 1, Math.round(ny * (height - 1))));
  const seedPos = (sy * width + sx) * 4;
  const sr = data[seedPos];
  const sg = data[seedPos + 1];
  const sb = data[seedPos + 2];
  const colorHex = `#${toHexByte(sr)}${toHexByte(sg)}${toHexByte(sb)}`;

  const total = width * height;
  const mask =
    existingMask && existingMask.length === total
      ? new Uint8Array(existingMask)
      : new Uint8Array(total);

  const matchAt = (p) => {
    const i = p * 4;
    return (
      Math.max(
        Math.abs(data[i] - sr),
        Math.abs(data[i + 1] - sg),
        Math.abs(data[i + 2] - sb)
      ) <= tolerance
    );
  };

  if (contiguous) {
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    const startP = sy * width + sx;
    if (matchAt(startP)) {
      visited[startP] = 1;
      mask[startP] = 1;
      queue[tail++] = startP;
    }
    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const y = (p - x) / width;

      if (x > 0) {
        const np = p - 1;
        if (!visited[np] && matchAt(np)) {
          visited[np] = 1;
          mask[np] = 1;
          queue[tail++] = np;
        }
      }
      if (x + 1 < width) {
        const np = p + 1;
        if (!visited[np] && matchAt(np)) {
          visited[np] = 1;
          mask[np] = 1;
          queue[tail++] = np;
        }
      }
      if (y > 0) {
        const np = p - width;
        if (!visited[np] && matchAt(np)) {
          visited[np] = 1;
          mask[np] = 1;
          queue[tail++] = np;
        }
      }
      if (y + 1 < height) {
        const np = p + width;
        if (!visited[np] && matchAt(np)) {
          visited[np] = 1;
          mask[np] = 1;
          queue[tail++] = np;
        }
      }
    }
  } else {
    for (let p = 0; p < total; p++) {
      if (matchAt(p)) mask[p] = 1;
    }
  }

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let pixelCount = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[rowOff + x]) {
        pixelCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const bbox =
    pixelCount > 0
      ? {
          x1: minX / width,
          y1: minY / height,
          x2: (maxX + 1) / width,
          y2: (maxY + 1) / height,
        }
      : { x1: nx, y1: ny, x2: nx, y2: ny };

  return { mask, width, height, pixelCount, bbox, colorHex };
}

export function maskToColoredCanvas(mask, width, height, rgbTuple = [239, 68, 68]) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  const d = imgData.data;
  const [r, g, b] = rgbTuple;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      if (!mask[p]) continue;
      const isEdge =
        x === 0 ||
        x === width - 1 ||
        y === 0 ||
        y === height - 1 ||
        !mask[p - 1] ||
        !mask[p + 1] ||
        !mask[p - width] ||
        !mask[p + width];
      const o = p * 4;
      d[o] = r;
      d[o + 1] = g;
      d[o + 2] = b;
      d[o + 3] = isEdge ? 235 : 88;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return c;
}

export function maskToBinaryDataUrl(mask, width, height) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  const d = imgData.data;
  const total = width * height;
  for (let p = 0; p < total; p++) {
    const v = mask[p] ? 255 : 0;
    const o = p * 4;
    d[o] = v;
    d[o + 1] = v;
    d[o + 2] = v;
    d[o + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return c.toDataURL("image/png");
}

export function computeRegionBbox(region) {
  if (!region) return { x1: 0, y1: 0, x2: 0, y2: 0 };
  const shape = region.shape || "rect";
  if (shape === "light_strip" && region.line) {
    const pad = Math.max(0.012, Number(region.lightMeta?.widthPx || 18) / 1000);
    const x1 = Math.min(Number(region.line.x1 ?? 0), Number(region.line.x2 ?? 0)) - pad;
    const y1 = Math.min(Number(region.line.y1 ?? 0), Number(region.line.y2 ?? 0)) - pad;
    const x2 = Math.max(Number(region.line.x1 ?? 0), Number(region.line.x2 ?? 0)) + pad;
    const y2 = Math.max(Number(region.line.y1 ?? 0), Number(region.line.y2 ?? 0)) + pad;
    return {
      x1: Math.max(0, Math.min(1, x1)),
      y1: Math.max(0, Math.min(1, y1)),
      x2: Math.max(0, Math.min(1, x2)),
      y2: Math.max(0, Math.min(1, y2)),
    };
  }
  if (shape === "polygon" && Array.isArray(region.points) && region.points.length) {
    let x1 = 1;
    let y1 = 1;
    let x2 = 0;
    let y2 = 0;
    for (const pt of region.points) {
      x1 = Math.min(x1, pt[0]);
      y1 = Math.min(y1, pt[1]);
      x2 = Math.max(x2, pt[0]);
      y2 = Math.max(y2, pt[1]);
    }
    return {
      x1: Math.max(0, Math.min(1, x1)),
      y1: Math.max(0, Math.min(1, y1)),
      x2: Math.max(0, Math.min(1, x2)),
      y2: Math.max(0, Math.min(1, y2)),
    };
  }
  if (shape === "brush" && Array.isArray(region.strokes) && region.strokes.length) {
    let x1 = 1;
    let y1 = 1;
    let x2 = 0;
    let y2 = 0;
    for (const st of region.strokes) {
      const r = Number(st.radius || 0.02);
      for (const pt of st.points || []) {
        x1 = Math.min(x1, pt[0] - r);
        y1 = Math.min(y1, pt[1] - r);
        x2 = Math.max(x2, pt[0] + r);
        y2 = Math.max(y2, pt[1] + r);
      }
    }
    return {
      x1: Math.max(0, Math.min(1, x1)),
      y1: Math.max(0, Math.min(1, y1)),
      x2: Math.max(0, Math.min(1, x2)),
      y2: Math.max(0, Math.min(1, y2)),
    };
  }
  return {
    x1: Math.max(0, Math.min(1, Number(region.x1 ?? 0))),
    y1: Math.max(0, Math.min(1, Number(region.y1 ?? 0))),
    x2: Math.max(0, Math.min(1, Number(region.x2 ?? 0))),
    y2: Math.max(0, Math.min(1, Number(region.y2 ?? 0))),
  };
}

export function pointInPolygon(px, py, points) {
  if (!Array.isArray(points) || points.length < 3) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i][0];
    const yi = points[i][1];
    const xj = points[j][0];
    const yj = points[j][1];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegmentSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

export function hitTestRegion(region, nx, ny) {
  const shape = region.shape || "rect";
  if (shape === "light_strip" && region.line) {
    const r = Math.max(0.018, Number(region.lightMeta?.widthPx || 18) / 900);
    return distToSegmentSq(nx, ny, region.line.x1, region.line.y1, region.line.x2, region.line.y2) <= r * r;
  }
  if (shape === "polygon") {
    return pointInPolygon(nx, ny, region.points || []);
  }
  if (shape === "brush") {
    for (const st of region.strokes || []) {
      const r = Number(st.radius || 0.02);
      const rSq = r * r;
      const pts = st.points || [];
      if (pts.length === 1) {
        const dx = nx - pts[0][0];
        const dy = ny - pts[0][1];
        if (dx * dx + dy * dy <= rSq) return true;
      }
      for (let i = 1; i < pts.length; i++) {
        if (distToSegmentSq(nx, ny, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= rSq) {
          return true;
        }
      }
    }
    return false;
  }
  if (shape === "wand" && region._mask && region._maskWidth && region._maskHeight) {
    const mx = Math.max(0, Math.min(region._maskWidth - 1, Math.round(nx * (region._maskWidth - 1))));
    const my = Math.max(0, Math.min(region._maskHeight - 1, Math.round(ny * (region._maskHeight - 1))));
    return Boolean(region._mask[my * region._maskWidth + mx]);
  }
  return nx >= region.x1 && nx <= region.x2 && ny >= region.y1 && ny <= region.y2;
}
