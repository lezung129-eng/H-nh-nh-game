import { AnimationClip, SceneNode } from '../types/layer';
import { sampleNodesAtFrame } from './animationMath';
import { getActiveLayerMedia, getEffectivePivot, getMediaPivot, getNodeBoundsInParent, getRootCanvasBounds, hasMediaDeform, parentLocalToWorld } from './treeMath';

export type ExportCropMode = 'safe' | 'original';
export type ExportLayoutMode = 'grid' | 'strip';
export type ExportBgMode = 'transparent' | 'dark' | 'light';

export interface ExportOptions {
  scale: number; // e.g. 0.25, 0.5, 1, 2
  cropMode: ExportCropMode;
  layout: ExportLayoutMode;
  bgMode: ExportBgMode;
  padding: number; // px margin around safe bounds (in source pixels)
}

export interface ExportedFrameMeta {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  durationMs: number;
}

export interface ExportResult {
  clipName: string;
  fps: number;
  loop: boolean;
  frameCount: number;
  frameWidth: number;
  frameHeight: number;
  sheetWidth: number;
  sheetHeight: number;
  columns: number;
  rows: number;
  cropOriginX: number;
  cropOriginY: number;
  frames: HTMLCanvasElement[];
  sheetCanvas: HTMLCanvasElement;
  metadata: {
    name: string;
    fps: number;
    loop: boolean;
    frameCount: number;
    frameWidth: number;
    frameHeight: number;
    sheetWidth: number;
    sheetHeight: number;
    columns: number;
    rows: number;
    frames: ExportedFrameMeta[];
  };
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function computeSampledWorldBounds(
  sampled: SceneNode[]
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const isVisibleInTree = (node: SceneNode): boolean => {
    let cur: SceneNode | undefined = node;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (!cur.visible) return false;
      cur = cur.parentId ? sampled.find((n) => n.id === cur!.parentId) : undefined;
    }
    return true;
  };

  for (const node of sampled) {
    if (node.kind !== 'layer' || !node.src || !isVisibleInTree(node)) continue;
    const local = getNodeBoundsInParent(sampled, node.id);
    if (!local) continue;
    const corners = [
      parentLocalToWorld(sampled, node.parentId, local.x, local.y),
      parentLocalToWorld(sampled, node.parentId, local.x + local.width, local.y),
      parentLocalToWorld(sampled, node.parentId, local.x + local.width, local.y + local.height),
      parentLocalToWorld(sampled, node.parentId, local.x, local.y + local.height),
    ];
    for (const c of corners) {
      if (c.x < minX) minX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.x > maxX) maxX = c.x;
      if (c.y > maxY) maxY = c.y;
    }
  }

  if (!Number.isFinite(minX)) return null;
  return { minX, minY, maxX, maxY };
}

function drawScene(
  ctx: CanvasRenderingContext2D,
  sceneNodes: SceneNode[],
  imgs: Map<string, HTMLImageElement>
) {
  const drawSubtree = (parentId: string | null) => {
    const children = sceneNodes.filter((n) => n.parentId === parentId);
    for (const node of children) {
      if (!node.visible) continue;
      ctx.save();
      ctx.globalAlpha *= node.opacity;
      const ox = node.offsetX ?? 0;
      const oy = node.offsetY ?? 0;
      if (ox !== 0 || oy !== 0) {
        ctx.translate(ox, oy);
      }
      const sx = (node.scaleX ?? 1) * (node.flipX ? -1 : 1);
      const sy = (node.scaleY ?? 1) * (node.flipY ? -1 : 1);
      const skx = node.skewX ?? 0;
      if (node.rotation !== 0 || sx !== 1 || sy !== 1 || skx !== 0) {
        const piv = getEffectivePivot(sceneNodes, node);
        ctx.translate(piv.x, piv.y);
        if (node.rotation !== 0) ctx.rotate((node.rotation * Math.PI) / 180);
        if (sx !== 1 || sy !== 1) ctx.scale(sx, sy);
        if (skx !== 0) ctx.transform(1, 0, Math.tan((skx * Math.PI) / 180), 1, 0, 0);
        ctx.translate(-piv.x, -piv.y);
      }
      if (node.kind === 'group') {
        drawSubtree(node.id);
      } else {
        const media = getActiveLayerMedia(node);
        const img = media.src ? imgs.get(media.src) : undefined;
        if (img && media.width && media.height) {
          if (media.offsetX !== 0 || media.offsetY !== 0) {
            ctx.translate(media.offsetX, media.offsetY);
          }
          if (hasMediaDeform(media)) {
            const mPiv = getMediaPivot(media);
            const msx = media.scaleX * (media.flipX ? -1 : 1);
            const msy = media.scaleY * (media.flipY ? -1 : 1);
            ctx.translate(mPiv.x, mPiv.y);
            if (media.rotation !== 0) ctx.rotate((media.rotation * Math.PI) / 180);
            if (msx !== 1 || msy !== 1) ctx.scale(msx, msy);
            if (media.skewX !== 0) ctx.transform(1, 0, Math.tan((media.skewX * Math.PI) / 180), 1, 0, 0);
            ctx.translate(-mPiv.x, -mPiv.y);
          }
          ctx.drawImage(img, 0, 0, media.width, media.height);
        }
      }
      ctx.restore();
    }
  };
  drawSubtree(null);
}

/**
 * Renders every integer frame of `clip` into individual offscreen canvases
 * and packs them into a Sprite Sheet PNG + JSON metadata.
 * For looping clips, emits frames 0..durationFrames-1 so the loop never pauses on a duplicate seam frame.
 */
export async function renderClipExport(
  baseNodes: SceneNode[],
  clip: AnimationClip,
  options: ExportOptions
): Promise<ExportResult> {
  const imgs = new Map<string, HTMLImageElement>();
  const srcsToLoad = new Set<string>();
  for (const n of baseNodes) {
    if (n.kind === 'layer') {
      if (n.src) srcsToLoad.add(n.src);
      if (n.variants) {
        for (const v of n.variants) {
          if (v.src) srcsToLoad.add(v.src);
        }
      }
    }
  }
  await Promise.all(
    Array.from(srcsToLoad).map(async (src) => {
      const img = await loadImage(src);
      if (img) imgs.set(src, img);
    })
  );

  const frameCount = clip.loop
    ? Math.max(1, Math.round(clip.durationFrames))
    : Math.max(1, Math.round(clip.durationFrames) + 1);

  const sampledFrames: SceneNode[][] = [];
  for (let i = 0; i < frameCount; i++) {
    sampledFrames.push(sampleNodesAtFrame(baseNodes, clip, i));
  }

  let originX = 0;
  let originY = 0;
  let srcW = 512;
  let srcH = 512;

  if (options.cropMode === 'original') {
    const root = getRootCanvasBounds(baseNodes);
    srcW = Math.max(1, Math.ceil(root.width));
    srcH = Math.max(1, Math.ceil(root.height));
  } else {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const sf of sampledFrames) {
      const b = computeSampledWorldBounds(sf);
      if (!b) continue;
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    if (Number.isFinite(minX)) {
      const pad = Math.max(0, options.padding);
      originX = Math.floor(minX - pad);
      originY = Math.floor(minY - pad);
      srcW = Math.max(1, Math.ceil(maxX + pad) - originX);
      srcH = Math.max(1, Math.ceil(maxY + pad) - originY);
    } else {
      const root = getRootCanvasBounds(baseNodes);
      srcW = Math.max(1, Math.ceil(root.width));
      srcH = Math.max(1, Math.ceil(root.height));
    }
  }

  const scale = Math.max(0.1, Math.min(4, options.scale));
  const frameWidth = Math.max(1, Math.round(srcW * scale));
  const frameHeight = Math.max(1, Math.round(srcH * scale));

  const frames: HTMLCanvasElement[] = [];
  for (let i = 0; i < frameCount; i++) {
    const c = document.createElement('canvas');
    c.width = frameWidth;
    c.height = frameHeight;
    const ctx = c.getContext('2d')!;
    if (options.bgMode === 'dark') {
      ctx.fillStyle = '#181A1F';
      ctx.fillRect(0, 0, frameWidth, frameHeight);
    } else if (options.bgMode === 'light') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, frameWidth, frameHeight);
    }
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-originX, -originY);
    drawScene(ctx, sampledFrames[i], imgs);
    ctx.restore();
    frames.push(c);
  }

  // Compute packed sheet layout
  let columns = frameCount;
  let rows = 1;
  if (options.layout === 'grid') {
    const targetAspect = frameWidth / frameHeight;
    let bestCols = Math.ceil(Math.sqrt(frameCount));
    let bestScore = Infinity;
    for (let cols = 1; cols <= frameCount; cols++) {
      const r = Math.ceil(frameCount / cols);
      const sheetAspect = (cols * targetAspect) / r;
      const waste = cols * r - frameCount;
      const score = Math.abs(Math.log(Math.max(0.05, sheetAspect))) + waste * 0.08;
      if (score < bestScore) {
        bestScore = score;
        bestCols = cols;
      }
    }
    columns = bestCols;
    rows = Math.ceil(frameCount / columns);
  }

  const sheetWidth = columns * frameWidth;
  const sheetHeight = rows * frameHeight;
  const sheetCanvas = document.createElement('canvas');
  sheetCanvas.width = sheetWidth;
  sheetCanvas.height = sheetHeight;
  const sctx = sheetCanvas.getContext('2d')!;
  const durationMs = Math.round(1000 / Math.max(1, clip.fps));

  const frameMetas: ExportedFrameMeta[] = [];
  for (let i = 0; i < frameCount; i++) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const x = col * frameWidth;
    const y = row * frameHeight;
    sctx.drawImage(frames[i], x, y);
    frameMetas.push({
      index: i,
      x,
      y,
      w: frameWidth,
      h: frameHeight,
      durationMs,
    });
  }

  return {
    clipName: clip.name,
    fps: clip.fps,
    loop: clip.loop,
    frameCount,
    frameWidth,
    frameHeight,
    sheetWidth,
    sheetHeight,
    columns,
    rows,
    cropOriginX: originX,
    cropOriginY: originY,
    frames,
    sheetCanvas,
    metadata: {
      name: clip.name,
      fps: clip.fps,
      loop: clip.loop,
      frameCount,
      frameWidth,
      frameHeight,
      sheetWidth,
      sheetHeight,
      columns,
      rows,
      frames: frameMetas,
    },
  };
}

// --- Pure-TS lossless Animated PNG (APNG) encoder using native browser PNG chunks ---

const CRC_TABLE = (() => {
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

function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out, 4, 8 + data.length);
  view.setUint32(8 + data.length, crc, false);
  return out;
}

function extractPngChunks(bytes: Uint8Array): Array<{ type: string; data: Uint8Array }> {
  const chunks: Array<{ type: string; data: Uint8Array }> = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8; // skip PNG signature
  while (pos + 8 <= bytes.length) {
    const len = view.getUint32(pos, false);
    const type = String.fromCharCode(
      bytes[pos + 4],
      bytes[pos + 5],
      bytes[pos + 6],
      bytes[pos + 7]
    );
    const data = bytes.subarray(pos + 8, pos + 8 + len);
    chunks.push({ type, data });
    pos += 12 + len;
    if (type === 'IEND') break;
  }
  return chunks;
}

function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('Không tạo được dữ liệu PNG.'));
        return;
      }
      const buf = await blob.arrayBuffer();
      resolve(new Uint8Array(buf));
    }, 'image/png');
  });
}

/**
 * Encodes rendered frames into a lossless RGBA Animated PNG (.png / APNG)
 * that plays smoothly with full transparency in modern browsers, Discord, etc.
 */
export async function encodeApngBlob(
  frames: HTMLCanvasElement[],
  fps: number,
  loop: boolean
): Promise<Blob> {
  if (frames.length === 0) throw new Error('Không có khung hình để xuất.');
  const firstChunks = extractPngChunks(await canvasToPngBytes(frames[0]));
  const ihdr = firstChunks.find((c) => c.type === 'IHDR');
  if (!ihdr) throw new Error('PNG header không hợp lệ.');

  const view0 = new DataView(ihdr.data.buffer, ihdr.data.byteOffset, ihdr.data.byteLength);
  const w = view0.getUint32(0, false);
  const h = view0.getUint32(4, false);
  const delayNum = 1;
  const delayDen = Math.max(1, Math.round(fps));

  const outParts: Uint8Array[] = [];
  // Standard PNG signature
  outParts.push(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]));
  outParts.push(makeChunk('IHDR', ihdr.data));

  // acTL: num_frames, num_plays (0 = loop forever, 1 = play once)
  const acTL = new Uint8Array(8);
  const acView = new DataView(acTL.buffer);
  acView.setUint32(0, frames.length, false);
  acView.setUint32(4, loop ? 0 : 1, false);
  outParts.push(makeChunk('acTL', acTL));

  let seq = 0;
  const buildFctl = (frameW: number, frameH: number) => {
    const fctl = new Uint8Array(26);
    const fv = new DataView(fctl.buffer);
    fv.setUint32(0, seq++, false);
    fv.setUint32(4, frameW, false);
    fv.setUint32(8, frameH, false);
    fv.setUint32(12, 0, false); // x_offset
    fv.setUint32(16, 0, false); // y_offset
    fv.setUint16(20, delayNum, false);
    fv.setUint16(22, delayDen, false);
    fctl[24] = 1; // dispose_op = BACKGROUND (clear before next frame)
    fctl[25] = 0; // blend_op = SOURCE
    return makeChunk('fcTL', fctl);
  };

  for (let i = 0; i < frames.length; i++) {
    const chunks = i === 0 ? firstChunks : extractPngChunks(await canvasToPngBytes(frames[i]));
    const idats = chunks.filter((c) => c.type === 'IDAT');
    outParts.push(buildFctl(w, h));
    for (const idat of idats) {
      if (i === 0) {
        outParts.push(makeChunk('IDAT', idat.data));
      } else {
        const fdat = new Uint8Array(4 + idat.data.length);
        new DataView(fdat.buffer).setUint32(0, seq++, false);
        fdat.set(idat.data, 4);
        outParts.push(makeChunk('fdAT', fdat));
      }
    }
  }

  outParts.push(makeChunk('IEND', new Uint8Array(0)));
  return new Blob(outParts as BlobPart[], { type: 'image/apng' });
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Không tạo được file PNG.'));
    }, 'image/png');
  });
}

export function sanitizeFileName(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\-_]+/gi, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'animation';
}
