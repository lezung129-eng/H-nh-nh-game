import type { PixelRect } from './bounds';

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface ErasePatch {
  x: number;
  y: number;
  imageData: ImageData;
}

type PixelSource = HTMLImageElement | HTMLCanvasElement;

function getSourceSize(src: PixelSource): { w: number; h: number } {
  if (src instanceof HTMLImageElement) {
    return { w: src.naturalWidth, h: src.naturalHeight };
  }
  return { w: src.width, h: src.height };
}

export interface SliceBox {
  id: string;
  label: string;
  x: number; // integer pixel in source image space
  y: number;
  w: number;
  h: number;
  selected: boolean;
  edgeTol?: number; // per-box white border removal strength (0..90)
}

export type BgRemoveMode = 'boxEdge' | 'global' | 'none';

export interface DetectOptions {
  bgColor: RgbColor;
  tolerance: number; // 0..150 RGB distance
  mergeGap: number; // source-image pixels to merge nearby pieces (e.g. eyes + brows)
  minSize: number; // minimum width/height in source pixels to filter dust/specks
  suppressGridLines: boolean; // ignore long straight table divider lines during detection
}

export interface ExtractOptions {
  bgColor: RgbColor;
  bgMode: BgRemoveMode;
  tolerance: number; // 0..150 RGB distance
  defringe: boolean; // reduce white/bg halo on anti-aliased edge pixels
  trimToContent: boolean; // trim transparent margins cleanly
  padding: number; // transparent margin around trimmed content
}

export interface ExtractedSprite {
  label: string;
  blob: Blob;
  width: number;
  height: number;
  contentBounds: PixelRect;
}

function colorDist(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/** Samples dominant background color around the image perimeter & common bright spots. */
export function sampleBorderBgColor(img: HTMLImageElement): RgbColor {
  const maxDim = 256;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { r: 255, g: 255, b: 255 };
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  // Quantize perimeter + interior sample buckets (coarse 8-step) to find the dominant flat sheet bg
  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
  const addPixel = (x: number, y: number, weight: number) => {
    const idx = (y * w + x) * 4;
    if (data[idx + 3] < 200) return;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const key = `${r >> 3}_${g >> 3}_${b >> 3}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.count += weight;
      existing.r += r * weight;
      existing.g += g * weight;
      existing.b += b * weight;
    } else {
      buckets.set(key, { count: weight, r: r * weight, g: g * weight, b: b * weight });
    }
  };

  for (let x = 0; x < w; x += 2) {
    addPixel(x, 0, 2);
    addPixel(x, h - 1, 2);
  }
  for (let y = 0; y < h; y += 2) {
    addPixel(0, y, 2);
    addPixel(w - 1, y, 2);
  }
  for (let y = 0; y < h; y += 6) {
    for (let x = 0; x < w; x += 6) {
      addPixel(x, y, 1);
    }
  }

  let best: { count: number; r: number; g: number; b: number } | null = null;
  for (const b of buckets.values()) {
    if (!best || b.count > best.count) best = b;
  }
  if (!best) return { r: 255, g: 255, b: 255 };
  return {
    r: Math.round(best.r / best.count),
    g: Math.round(best.g / best.count),
    b: Math.round(best.b / best.count),
  };
}

/**
 * Auto-detects sprite regions inside a sheet image (including white-background tables with grid lines).
 * Suppresses long straight divider rows/cols in the analysis mask only so adjacent cells don't fuse.
 */
export function detectSpriteRegions(
  img: PixelSource,
  opts: DetectOptions
): SliceBox[] {
  const { w: natW, h: natH } = getSourceSize(img);
  if (natW <= 0 || natH <= 0) return [];

  const maxDim = 960;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  const { r: br, g: bg, b: bb } = opts.bgColor;
  const tol = Math.max(4, opts.tolerance);
  const fg = new Uint8Array(w * h);

  for (let i = 0; i < w * h; i++) {
    const idx = i * 4;
    const a = data[idx + 3];
    if (a < 25) continue;
    if (colorDist(data[idx], data[idx + 1], data[idx + 2], br, bg, bb) > tol) {
      fg[i] = 1;
    }
  }

  // Optional straight table-grid line suppression (only affects detection mask, never source pixels)
  if (opts.suppressGridLines) {
    const rowDark = new Int32Array(h);
    const colDark = new Int32Array(w);
    const rowLine = new Uint8Array(h);
    const colLine = new Uint8Array(w);

    for (let y = 0; y < h; y++) {
      let run = 0;
      let maxRun = 0;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const idx = i * 4;
        const lum = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
        const sat = Math.max(data[idx], data[idx + 1], data[idx + 2]) - Math.min(data[idx], data[idx + 1], data[idx + 2]);
        // Table divider lines are long continuous low-saturation neutral strokes distinct from white bg
        const isLinePx = fg[i] === 1 && sat < 30 && lum < 235;
        if (isLinePx) {
          rowDark[y]++;
          run++;
          if (run > maxRun) maxRun = run;
        } else {
          run = 0;
        }
      }
      if (maxRun >= w * 0.22 || rowDark[y] >= w * 0.58) {
        rowLine[y] = 1;
      }
    }

    for (let x = 0; x < w; x++) {
      let run = 0;
      let maxRun = 0;
      for (let y = 0; y < h; y++) {
        const i = y * w + x;
        const idx = i * 4;
        const lum = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
        const sat = Math.max(data[idx], data[idx + 1], data[idx + 2]) - Math.min(data[idx], data[idx + 1], data[idx + 2]);
        const isLinePx = fg[i] === 1 && sat < 30 && lum < 235;
        if (isLinePx) {
          colDark[x]++;
          run++;
          if (run > maxRun) maxRun = run;
        } else {
          run = 0;
        }
      }
      if (maxRun >= h * 0.22 || colDark[x] >= h * 0.58) {
        colLine[x] = 1;
      }
    }

    // Clear thin table-grid lines (and immediate 1px AA neighbors) so sprites in adjacent cells split cleanly
    for (let y = 0; y < h; y++) {
      if (rowLine[y]) {
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let x = 0; x < w; x++) {
            const idx = (yy * w + x) * 4;
            const sat = Math.max(data[idx], data[idx + 1], data[idx + 2]) - Math.min(data[idx], data[idx + 1], data[idx + 2]);
            if (sat < 35) fg[yy * w + x] = 0;
          }
        }
      }
    }
    for (let x = 0; x < w; x++) {
      if (colLine[x]) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          for (let y = 0; y < h; y++) {
            const idx = (y * w + xx) * 4;
            const sat = Math.max(data[idx], data[idx + 1], data[idx + 2]) - Math.min(data[idx], data[idx + 1], data[idx + 2]);
            if (sat < 35) fg[y * w + xx] = 0;
          }
        }
      }
    }
  }

  // BFS connected components
  const visited = new Uint8Array(w * h);
  const rawBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number; area: number }> = [];
  const queue = new Int32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (!fg[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const n1 = cur - 1;
        if (cx > 0 && fg[n1] && !visited[n1]) { visited[n1] = 1; queue[tail++] = n1; }
        const n2 = cur + 1;
        if (cx < w - 1 && fg[n2] && !visited[n2]) { visited[n2] = 1; queue[tail++] = n2; }
        const n3 = cur - w;
        if (cy > 0 && fg[n3] && !visited[n3]) { visited[n3] = 1; queue[tail++] = n3; }
        const n4 = cur + w;
        if (cy < h - 1 && fg[n4] && !visited[n4]) { visited[n4] = 1; queue[tail++] = n4; }
      }

      if (area >= 6) {
        rawBoxes.push({ minX, minY, maxX, maxY, area });
      }
    }
  }

  // Convert to source image space
  const invS = 1 / scale;
  let boxes = rawBoxes.map((b) => ({
    x: b.minX * invS,
    y: b.minY * invS,
    x2: (b.maxX + 1) * invS,
    y2: (b.maxY + 1) * invS,
    area: b.area,
  }));

  // Drop tiny dust/text specks before merging? No — keep small bits like eyes/blush/pebbles for merge first,
  // then filter final merged boxes by minSize!
  const gap = Math.max(0, opts.mergeGap);
  if (gap > 0) {
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i];
          const b = boxes[j];
          const overlapX = a.x - gap <= b.x2 && b.x - gap <= a.x2;
          const overlapY = a.y - gap <= b.y2 && b.y - gap <= a.y2;
          if (overlapX && overlapY) {
            a.x = Math.min(a.x, b.x);
            a.y = Math.min(a.y, b.y);
            a.x2 = Math.max(a.x2, b.x2);
            a.y2 = Math.max(a.y2, b.y2);
            a.area += b.area;
            boxes.splice(j, 1);
            merged = true;
            j--;
          }
        }
      }
    }
  }

  const minPx = Math.max(4, opts.minSize);
  boxes = boxes.filter((b) => {
    const bw = b.x2 - b.x;
    const bh = b.y2 - b.y;
    // Ignore huge full-sheet accidental background frames
    if (bw > natW * 0.92 && bh > natH * 0.92) return false;
    return bw >= minPx && bh >= minPx;
  });

  // Sort naturally top-to-bottom by row band, then left-to-right
  const rowSnap = Math.max(24, natH * 0.06);
  boxes.sort((a, b) => {
    const ay = (a.y + a.y2) / 2;
    const by = (b.y + b.y2) / 2;
    if (Math.abs(ay - by) > rowSnap) return ay - by;
    return a.x - b.x;
  });

  const pad = 4;
  return boxes.map((b, i) => {
    const x = Math.max(0, Math.floor(b.x - pad));
    const y = Math.max(0, Math.floor(b.y - pad));
    const x2 = Math.min(natW, Math.ceil(b.x2 + pad));
    const y2 = Math.min(natH, Math.ceil(b.y2 + pad));
    return {
      id: `slice_${Date.now().toString(36)}_${i}`,
      label: `part_${String(i + 1).padStart(2, '0')}`,
      x,
      y,
      w: Math.max(1, x2 - x),
      h: Math.max(1, y2 - y),
      selected: true,
    };
  });
}

/**
 * Renders a single slice box onto a canvas with background removal applied cleanly.
 * 'boxEdge' flood-fills from the 4 edges OF THIS BOX, keeping enclosed whites (eyes, armor, faces) solid!
 */
export function renderRegionToCanvas(
  img: PixelSource,
  box: Pick<SliceBox, 'x' | 'y' | 'w' | 'h'>,
  opts: ExtractOptions
): { canvas: HTMLCanvasElement; contentBounds: PixelRect } {
  const { w: natW, h: natH } = getSourceSize(img);
  const bx = Math.max(0, Math.round(box.x));
  const by = Math.max(0, Math.round(box.y));
  const bw = Math.max(1, Math.min(natW - bx, Math.round(box.w)));
  const bh = Math.max(1, Math.min(natH - by, Math.round(box.h)));

  const c = document.createElement('canvas');
  c.width = bw;
  c.height = bh;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, bx, by, bw, bh, 0, 0, bw, bh);

  if (opts.bgMode !== 'none') {
    const imgData = ctx.getImageData(0, 0, bw, bh);
    const data = imgData.data;
    const { r: br, g: bg, b: bb } = opts.bgColor;
    const tol = Math.max(0, opts.tolerance);
    const softTol = tol + (opts.defringe ? 22 : 0);

    const isBgMatch = (idx: number, t: number) =>
      data[idx + 3] < 20 || colorDist(data[idx], data[idx + 1], data[idx + 2], br, bg, bb) <= t;

    const removed = new Uint8Array(bw * bh);

    if (opts.bgMode === 'global') {
      for (let i = 0; i < bw * bh; i++) {
        const idx = i * 4;
        if (isBgMatch(idx, tol)) {
          data[idx + 3] = 0;
          removed[i] = 1;
        }
      }
    } else {
      // Per-box BFS edge flood-fill: protects white interiors inside dark outlines!
      const q = new Int32Array(bw * bh);
      let head = 0;
      let tail = 0;
      const trySeed = (x: number, y: number) => {
        const i = y * bw + x;
        if (removed[i]) return;
        if (isBgMatch(i * 4, tol)) {
          removed[i] = 1;
          q[tail++] = i;
        }
      };

      for (let x = 0; x < bw; x++) {
        trySeed(x, 0);
        trySeed(x, bh - 1);
      }
      for (let y = 0; y < bh; y++) {
        trySeed(0, y);
        trySeed(bw - 1, y);
      }

      while (head < tail) {
        const cur = q[head++];
        const cx = cur % bw;
        const cy = (cur - cx) / bw;
        data[cur * 4 + 3] = 0;

        if (cx > 0) {
          const n = cur - 1;
          if (!removed[n] && isBgMatch(n * 4, tol)) { removed[n] = 1; q[tail++] = n; }
        }
        if (cx < bw - 1) {
          const n = cur + 1;
          if (!removed[n] && isBgMatch(n * 4, tol)) { removed[n] = 1; q[tail++] = n; }
        }
        if (cy > 0) {
          const n = cur - bw;
          if (!removed[n] && isBgMatch(n * 4, tol)) { removed[n] = 1; q[tail++] = n; }
        }
        if (cy < bh - 1) {
          const n = cur + bw;
          if (!removed[n] && isBgMatch(n * 4, tol)) { removed[n] = 1; q[tail++] = n; }
        }
      }
    }

    // Gentle defringe: feather pixels immediately bordering removed background if close to bg color
    if (opts.defringe) {
      for (let y = 0; y < bh; y++) {
        for (let x = 0; x < bw; x++) {
          const i = y * bw + x;
          if (removed[i]) continue;
          const idx = i * 4;
          const a = data[idx + 3];
          if (a === 0) continue;
          const touchesBg =
            (x > 0 && removed[i - 1]) ||
            (x < bw - 1 && removed[i + 1]) ||
            (y > 0 && removed[i - bw]) ||
            (y < bh - 1 && removed[i + bw]);
          if (!touchesBg) continue;
          const d = colorDist(data[idx], data[idx + 1], data[idx + 2], br, bg, bb);
          if (d <= softTol && softTol > tol) {
            const factor = Math.max(0, Math.min(1, (d - tol * 0.6) / (softTol - tol * 0.6)));
            data[idx + 3] = Math.round(a * factor * factor);
          }
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }

  // Compute tight non-transparent pixel bounds
  const finalData = ctx.getImageData(0, 0, bw, bh).data;
  let minX = bw;
  let minY = bh;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      if (finalData[(y * bw + x) * 4 + 3] > 12) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return {
      canvas: c,
      contentBounds: { x: 0, y: 0, width: bw, height: bh },
    };
  }

  if (!opts.trimToContent) {
    return {
      canvas: c,
      contentBounds: {
        x: minX,
        y: minY,
        width: maxX - minX + 1,
        height: maxY - minY + 1,
      },
    };
  }

  const pad = Math.max(0, Math.round(opts.padding));
  const tx = Math.max(0, minX - pad);
  const ty = Math.max(0, minY - pad);
  const tw = Math.max(1, Math.min(bw, maxX + 1 + pad) - tx);
  const th = Math.max(1, Math.min(bh, maxY + 1 + pad) - ty);

  const out = document.createElement('canvas');
  out.width = tw;
  out.height = th;
  out.getContext('2d')!.drawImage(c, tx, ty, tw, th, 0, 0, tw, th);

  return {
    canvas: out,
    contentBounds: {
      x: minX - tx,
      y: minY - ty,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    },
  };
}

export async function extractRegionToPng(
  img: PixelSource,
  box: SliceBox,
  opts: ExtractOptions
): Promise<ExtractedSprite> {
  const { canvas, contentBounds } = renderRegionToCanvas(img, box, opts);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Không xuất được PNG.'));
    }, 'image/png');
  });
  return {
    label: box.label.trim() || 'part',
    blob,
    width: canvas.width,
    height: canvas.height,
    contentBounds,
  };
}

/**
 * Flood-fill erases the contiguous color patch clicked at (startX, startY) directly on `canvas`.
 * Returns a lightweight bounding-rect ImageData patch for instant 1-step Undo (Ctrl+Z), or null if nothing erased.
 */
export function eraseColorRegion(
  canvas: HTMLCanvasElement,
  startX: number,
  startY: number,
  tolerance = 34
): ErasePatch | null {
  const w = canvas.width;
  const h = canvas.height;
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  const startIdx = (sy * w + sx) * 4;
  if (data[startIdx + 3] < 10) return null;

  const tr = data[startIdx];
  const tg = data[startIdx + 1];
  const tb = data[startIdx + 2];

  const visited = new Uint8Array(w * h);
  const removed = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0;
  let tail = 0;

  const startFlat = sy * w + sx;
  visited[startFlat] = 1;
  removed[startFlat] = 1;
  queue[tail++] = startFlat;

  let minX = sx;
  let maxX = sx;
  let minY = sy;
  let maxY = sy;

  const matches = (i: number, t: number) => {
    const idx = i * 4;
    if (data[idx + 3] < 10) return false;
    return colorDist(data[idx], data[idx + 1], data[idx + 2], tr, tg, tb) <= t;
  };

  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % w;
    const cy = (cur - cx) / w;
    if (cx < minX) minX = cx;
    if (cx > maxX) maxX = cx;
    if (cy < minY) minY = cy;
    if (cy > maxY) maxY = cy;

    if (cx > 0) {
      const n = cur - 1;
      if (!visited[n] && matches(n, tolerance)) {
        visited[n] = 1;
        removed[n] = 1;
        queue[tail++] = n;
      }
    }
    if (cx < w - 1) {
      const n = cur + 1;
      if (!visited[n] && matches(n, tolerance)) {
        visited[n] = 1;
        removed[n] = 1;
        queue[tail++] = n;
      }
    }
    if (cy > 0) {
      const n = cur - w;
      if (!visited[n] && matches(n, tolerance)) {
        visited[n] = 1;
        removed[n] = 1;
        queue[tail++] = n;
      }
    }
    if (cy < h - 1) {
      const n = cur + w;
      if (!visited[n] && matches(n, tolerance)) {
        visited[n] = 1;
        removed[n] = 1;
        queue[tail++] = n;
      }
    }
  }

  // Save compact undo patch covering affected region + 1px soft edge
  const px = Math.max(0, minX - 1);
  const py = Math.max(0, minY - 1);
  const pw = Math.min(w, maxX + 2) - px;
  const ph = Math.min(h, maxY + 2) - py;
  const undoPatch: ErasePatch = {
    x: px,
    y: py,
    imageData: ctx.getImageData(px, py, pw, ph),
  };

  for (let i = 0; i < tail; i++) {
    data[queue[i] * 4 + 3] = 0;
  }

  // Subtle 1px edge defringe right next to erased patch
  const softTol = tolerance + 20;
  for (let y = py; y < py + ph; y++) {
    for (let x = px; x < px + pw; x++) {
      const i = y * w + x;
      if (removed[i]) continue;
      const idx = i * 4;
      const a = data[idx + 3];
      if (a === 0) continue;
      const touches =
        (x > 0 && removed[i - 1]) ||
        (x < w - 1 && removed[i + 1]) ||
        (y > 0 && removed[i - w]) ||
        (y < h - 1 && removed[i + w]);
      if (!touches) continue;
      const d = colorDist(data[idx], data[idx + 1], data[idx + 2], tr, tg, tb);
      if (d <= softTol) {
        const f = Math.max(0, Math.min(1, (d - tolerance * 0.5) / (softTol - tolerance * 0.5)));
        data[idx + 3] = Math.round(a * f * f);
      }
    }
  }

  ctx.putImageData(imgData, 0, 0, px, py, pw, ph);
  return undoPatch;
}

/** Computes the tightest bounding rect containing non-transparent pixels (alpha > 8). */
export function computeCanvasTightBounds(canvas: HTMLCanvasElement): PixelRect {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || w === 0 || h === 0) return { x: 0, y: 0, width: w, height: h };
  const data = ctx.getImageData(0, 0, w, h).data;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return { x: 0, y: 0, width: w, height: h };
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

/** Stamps a soft/crisp circular eraser stroke segment using destination-out compositing. */
export function stampEraserSegment(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  radius: number
): void {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.strokeStyle = 'rgba(0,0,0,1)';
  ctx.fillStyle = 'rgba(0,0,0,1)';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1, radius * 2);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  if (x1 === x2 && y1 === y2) {
    ctx.beginPath();
    ctx.arc(x1, y1, Math.max(0.5, radius), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// --- Zero-dependency STORE ZIP archive builder (UTF-8 filenames + CRC32) ---

const ZIP_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function zipCrc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = ZIP_CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export async function buildZipBlob(
  entries: Array<{ name: string; blob: Blob }>
): Promise<Blob> {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = new Uint8Array(await entry.blob.arrayBuffer());
    const crc = zipCrc32(data);

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 flag
    lv.setUint16(8, 0, true); // STORE (no compression needed for already-compressed PNGs)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    // Central directory header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    localParts.push(lh, data);
    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd] as BlobPart[], {
    type: 'application/zip',
  });
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return { r: 255, g: 255, b: 255 };
  return {
    r: parseInt(clean.slice(0, 2), 16) || 0,
    g: parseInt(clean.slice(2, 4), 16) || 0,
    b: parseInt(clean.slice(4, 6), 16) || 0,
  };
}
