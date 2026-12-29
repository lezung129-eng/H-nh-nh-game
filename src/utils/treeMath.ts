import type { SceneNode } from '../types/layer';
import type { PixelRect } from './bounds';

export interface ActiveLayerMedia {
  variantId: string;
  isBase: boolean;
  label: string;
  slotNumber: number;
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  src?: string;
  width: number;
  height: number;
  contentBounds?: PixelRect;
}

export interface LayerImageSlotEntry {
  variantId: string; // 'default' for base image
  isBase: boolean;
  label: string;
  slotNumber: number;
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  skewX: number;
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  src?: string;
  width: number;
  height: number;
  contentBounds?: PixelRect;
}

/** Returns true when a layer holds multiple switchable skin/variant images. */
export function hasLayerVariants(node: SceneNode | null | undefined): boolean {
  return Boolean(node && node.kind === 'layer' && node.variants && node.variants.length > 0);
}

/**
 * Returns true when transforms should edit ONLY the currently selected image slot.
 * When `variantsLinked` is ON (or while animating), transforms edit the whole layer node
 * so ALL images in the cluster AND the bone move/scale/rotate together.
 */
export function isLayerPerImageMode(
  node: SceneNode | null | undefined,
  animOpen: boolean
): boolean {
  return Boolean(!animOpen && hasLayerVariants(node) && !node?.variantsLinked);
}

/** Returns the local pivot point (tight content center) of a single sprite image. */
export function getMediaPivot(
  media: Pick<ActiveLayerMedia, 'contentBounds' | 'width' | 'height'>
): { x: number; y: number } {
  if (media.contentBounds) {
    return {
      x: media.contentBounds.x + media.contentBounds.width / 2,
      y: media.contentBounds.y + media.contentBounds.height / 2,
    };
  }
  return { x: media.width / 2, y: media.height / 2 };
}

/** Returns true if a sprite image has non-default rotation, scale, skew, or flip. */
export function hasMediaDeform(
  media: Pick<ActiveLayerMedia, 'rotation' | 'scaleX' | 'scaleY' | 'skewX' | 'flipX' | 'flipY'>
): boolean {
  return (
    (media.rotation ?? 0) !== 0 ||
    (media.scaleX ?? 1) !== 1 ||
    (media.scaleY ?? 1) !== 1 ||
    (media.skewX ?? 0) !== 0 ||
    Boolean(media.flipX) ||
    Boolean(media.flipY)
  );
}

/** Lists all images inside a layer (original + variants) sorted ascending by slotNumber. */
export function getLayerImageSlots(node: SceneNode): LayerImageSlotEntry[] {
  const entries: LayerImageSlotEntry[] = [
    {
      variantId: 'default',
      isBase: true,
      label: node.baseLabel ?? 'Ảnh gốc',
      slotNumber: node.baseSlotNumber ?? 1,
      offsetX: node.baseOffsetX ?? 0,
      offsetY: node.baseOffsetY ?? 0,
      scaleX: node.baseScaleX ?? 1,
      scaleY: node.baseScaleY ?? 1,
      skewX: node.baseSkewX ?? 0,
      rotation: node.baseRotation ?? 0,
      flipX: Boolean(node.baseFlipX),
      flipY: Boolean(node.baseFlipY),
      src: node.src,
      width: node.width ?? 0,
      height: node.height ?? 0,
      contentBounds: node.contentBounds,
    },
  ];
  (node.variants ?? []).forEach((v, idx) => {
    entries.push({
      variantId: v.id,
      isBase: false,
      label: v.label,
      slotNumber: v.slotNumber ?? idx + 2,
      offsetX: v.offsetX ?? 0,
      offsetY: v.offsetY ?? 0,
      scaleX: v.scaleX ?? 1,
      scaleY: v.scaleY ?? 1,
      skewX: v.skewX ?? 0,
      rotation: v.rotation ?? 0,
      flipX: Boolean(v.flipX),
      flipY: Boolean(v.flipY),
      src: v.src,
      width: v.width ?? node.width ?? 0,
      height: v.height ?? node.height ?? 0,
      contentBounds: v.contentBounds ?? node.contentBounds,
    });
  });
  entries.sort((a, b) => a.slotNumber - b.slotNumber);
  return entries;
}

/** Returns the next sequential positive integer slot number for a layer. */
export function getNextSlotNumber(node: SceneNode): number {
  const slots = getLayerImageSlots(node);
  let max = 0;
  for (const s of slots) {
    if (s.slotNumber > max) max = s.slotNumber;
  }
  return max + 1;
}

/** Resolves the variantId to activate when requesting skin slot N (falls back to the highest slot if N doesn't exist). */
export function resolveLayerVariantForSlot(node: SceneNode, targetSlot: number): string {
  const slots = getLayerImageSlots(node);
  if (slots.length === 0) return 'default';
  const exact = slots.find((s) => s.slotNumber === targetSlot);
  if (exact) return exact.variantId;
  return slots[slots.length - 1].variantId;
}

/** Returns all descendant layer nodes inside a group (including nested groups). */
export function getDescendantLayers(nodes: SceneNode[], groupId: string): SceneNode[] {
  const ids = collectSubtreeIds(nodes, groupId);
  return nodes.filter((n) => n.kind === 'layer' && ids.has(n.id));
}

/** Returns sorted unique skin slot numbers available across all descendant layers in a group. */
export function getGroupAvailableSlots(nodes: SceneNode[], groupId: string): number[] {
  const layers = getDescendantLayers(nodes, groupId);
  const set = new Set<number>();
  for (const l of layers) {
    for (const s of getLayerImageSlots(l)) {
      set.add(s.slotNumber);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

/** Resolves the currently active sprite image for a layer node ('default' falls back to the original image). */
export function getActiveLayerMedia(node: SceneNode): ActiveLayerMedia {
  const activeId = node.activeVariantId;
  if (activeId && activeId !== 'default' && node.variants && node.variants.length > 0) {
    const idx = node.variants.findIndex((v) => v.id === activeId);
    if (idx !== -1) {
      const found = node.variants[idx];
      if (found.src) {
        return {
          variantId: found.id,
          isBase: false,
          label: found.label,
          slotNumber: found.slotNumber ?? idx + 2,
          offsetX: found.offsetX ?? 0,
          offsetY: found.offsetY ?? 0,
          scaleX: found.scaleX ?? 1,
          scaleY: found.scaleY ?? 1,
          skewX: found.skewX ?? 0,
          rotation: found.rotation ?? 0,
          flipX: Boolean(found.flipX),
          flipY: Boolean(found.flipY),
          src: found.src,
          width: found.width ?? node.width ?? 0,
          height: found.height ?? node.height ?? 0,
          contentBounds: found.contentBounds ?? node.contentBounds,
        };
      }
    }
  }
  return {
    variantId: 'default',
    isBase: true,
    label: node.baseLabel ?? 'Ảnh gốc',
    slotNumber: node.baseSlotNumber ?? 1,
    offsetX: node.baseOffsetX ?? 0,
    offsetY: node.baseOffsetY ?? 0,
    scaleX: node.baseScaleX ?? 1,
    scaleY: node.baseScaleY ?? 1,
    skewX: node.baseSkewX ?? 0,
    rotation: node.baseRotation ?? 0,
    flipX: Boolean(node.baseFlipX),
    flipY: Boolean(node.baseFlipY),
    src: node.src,
    width: node.width ?? 0,
    height: node.height ?? 0,
    contentBounds: node.contentBounds,
  };
}

export function rotatePoint(
  px: number,
  py: number,
  cx: number,
  cy: number,
  deg: number
): { x: number; y: number } {
  if (deg === 0) return { x: px, y: py };
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

export function normalizeDeg(deg: number): number {
  let d = deg;
  while (d > 180) d -= 360;
  while (d <= -180) d += 360;
  return d;
}

/** Returns ancestor chain ordered from root -> immediate parent (excluding self). */
export function getAncestorChain(
  nodes: SceneNode[],
  nodeId: string | null
): SceneNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const chain: SceneNode[] = [];
  const visited = new Set<string>();
  let curr = nodeId ? byId.get(nodeId) : undefined;
  while (curr && !visited.has(curr.id)) {
    visited.add(curr.id);
    chain.unshift(curr);
    curr = curr.parentId ? byId.get(curr.parentId) : undefined;
  }
  return chain;
}

/**
 * Forward transform matching CSS:
 * transform-origin: piv.x piv.y
 * transform: translate(ox, oy) rotate(deg) scale(sx, sy) skewX(skxDeg)
 */
export function applyNodeTransform(
  px: number,
  py: number,
  piv: { x: number; y: number },
  node: Pick<SceneNode, 'rotation' | 'offsetX' | 'offsetY' | 'scaleX' | 'scaleY' | 'skewX' | 'flipX' | 'flipY'>
): { x: number; y: number } {
  const sx = (node.scaleX ?? 1) * (node.flipX ? -1 : 1);
  const sy = (node.scaleY ?? 1) * (node.flipY ? -1 : 1);
  const skx = node.skewX ?? 0;
  const rot = node.rotation ?? 0;
  const ox = node.offsetX ?? 0;
  const oy = node.offsetY ?? 0;

  let dx = px - piv.x;
  let dy = py - piv.y;

  if (skx !== 0) {
    dx += dy * Math.tan((skx * Math.PI) / 180);
  }
  if (sx !== 1 || sy !== 1) {
    dx *= sx;
    dy *= sy;
  }
  if (rot !== 0) {
    const rad = (rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    dx = rx;
    dy = ry;
  }

  return { x: piv.x + dx + ox, y: piv.y + dy + oy };
}

/** Exact inverse of applyNodeTransform. */
export function inverseNodeTransform(
  px: number,
  py: number,
  piv: { x: number; y: number },
  node: Pick<SceneNode, 'rotation' | 'offsetX' | 'offsetY' | 'scaleX' | 'scaleY' | 'skewX' | 'flipX' | 'flipY'>
): { x: number; y: number } {
  const rawSx = (node.scaleX ?? 1) * (node.flipX ? -1 : 1);
  const rawSy = (node.scaleY ?? 1) * (node.flipY ? -1 : 1);
  const sx = Math.abs(rawSx) < 0.01 ? (rawSx < 0 ? -0.01 : 0.01) : rawSx;
  const sy = Math.abs(rawSy) < 0.01 ? (rawSy < 0 ? -0.01 : 0.01) : rawSy;
  const skx = node.skewX ?? 0;
  const rot = node.rotation ?? 0;
  const ox = node.offsetX ?? 0;
  const oy = node.offsetY ?? 0;

  let dx = px - ox - piv.x;
  let dy = py - oy - piv.y;

  if (rot !== 0) {
    const rad = (-rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    dx = rx;
    dy = ry;
  }
  if (sx !== 1 || sy !== 1) {
    dx /= sx;
    dy /= sy;
  }
  if (skx !== 0) {
    dx -= dy * Math.tan((skx * Math.PI) / 180);
  }

  return { x: piv.x + dx, y: piv.y + dy };
}

/** Converts a point in `parentId`'s local coordinate space into root world pixel space. */
export function parentLocalToWorld(
  nodes: SceneNode[],
  parentId: string | null,
  x: number,
  y: number
): { x: number; y: number } {
  const chain = getAncestorChain(nodes, parentId);
  let px = x;
  let py = y;
  // Apply from deepest parent up to root
  for (let i = chain.length - 1; i >= 0; i--) {
    const p = chain[i];
    const hasTransform =
      p.rotation !== 0 ||
      (p.offsetX ?? 0) !== 0 ||
      (p.offsetY ?? 0) !== 0 ||
      (p.scaleX ?? 1) !== 1 ||
      (p.scaleY ?? 1) !== 1 ||
      (p.skewX ?? 0) !== 0 ||
      Boolean(p.flipX) ||
      Boolean(p.flipY);
    if (hasTransform) {
      const piv = getEffectivePivot(nodes, p);
      const r = applyNodeTransform(px, py, piv, p);
      px = r.x;
      py = r.y;
    }
  }
  return { x: px, y: py };
}

/** Converts a root world pixel point into `parentId`'s local coordinate space. */
export function worldToParentLocal(
  nodes: SceneNode[],
  parentId: string | null,
  wx: number,
  wy: number
): { x: number; y: number } {
  const chain = getAncestorChain(nodes, parentId);
  let px = wx;
  let py = wy;
  // Inverse from root down to deepest parent
  for (let i = 0; i < chain.length; i++) {
    const p = chain[i];
    const hasTransform =
      p.rotation !== 0 ||
      (p.offsetX ?? 0) !== 0 ||
      (p.offsetY ?? 0) !== 0 ||
      (p.scaleX ?? 1) !== 1 ||
      (p.scaleY ?? 1) !== 1 ||
      (p.skewX ?? 0) !== 0 ||
      Boolean(p.flipX) ||
      Boolean(p.flipY);
    if (hasTransform) {
      const piv = getEffectivePivot(nodes, p);
      const r = inverseNodeTransform(px, py, piv, p);
      px = r.x;
      py = r.y;
    }
  }
  return { x: px, y: py };
}

/** Converts a root world pixel point into `node`'s own local coordinate space (inside node's transform). */
export function worldToNodeLocal(
  nodes: SceneNode[],
  node: SceneNode,
  wx: number,
  wy: number
): { x: number; y: number } {
  const inParent = worldToParentLocal(nodes, node.parentId, wx, wy);
  const hasTransform =
    node.rotation !== 0 ||
    (node.offsetX ?? 0) !== 0 ||
    (node.offsetY ?? 0) !== 0 ||
    (node.scaleX ?? 1) !== 1 ||
    (node.scaleY ?? 1) !== 1 ||
    (node.skewX ?? 0) !== 0 ||
    Boolean(node.flipX) ||
    Boolean(node.flipY);
  if (!hasTransform) return inParent;
  const piv = getEffectivePivot(nodes, node);
  return inverseNodeTransform(inParent.x, inParent.y, piv, node);
}

export function isDescendantOf(
  nodes: SceneNode[],
  candidateId: string,
  ancestorId: string
): boolean {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let curr = byId.get(candidateId);
  const visited = new Set<string>();
  while (curr && curr.parentId) {
    if (visited.has(curr.id)) return false;
    visited.add(curr.id);
    if (curr.parentId === ancestorId) return true;
    curr = byId.get(curr.parentId);
  }
  return false;
}

export function collectSubtreeIds(nodes: SceneNode[], rootId: string): Set<string> {
  const set = new Set<string>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodes) {
      if (n.parentId && set.has(n.parentId) && !set.has(n.id)) {
        set.add(n.id);
        changed = true;
      }
    }
  }
  return set;
}

/**
 * Computes the bounding rectangle of a node (layer or group) inside its parent's
 * local space, accounting for all nested children's tight content bounds & rotations.
 */
export function getNodeBoundsInParent(
  nodes: SceneNode[],
  nodeId: string
): PixelRect | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const node = byId.get(nodeId);
  if (!node) return null;

  const transformCorners = (rect: PixelRect, target: SceneNode) => {
    const corners = [
      { x: rect.x, y: rect.y },
      { x: rect.x + rect.width, y: rect.y },
      { x: rect.x + rect.width, y: rect.y + rect.height },
      { x: rect.x, y: rect.y + rect.height },
    ];
    const hasDeform =
      target.rotation !== 0 ||
      (target.scaleX ?? 1) !== 1 ||
      (target.scaleY ?? 1) !== 1 ||
      (target.skewX ?? 0) !== 0;
    const piv = hasDeform ? getEffectivePivot(nodes, target) : { x: 0, y: 0 };
    const pts = corners.map((c) =>
      hasDeform
        ? applyNodeTransform(c.x, c.y, piv, target)
        : { x: c.x + (target.offsetX ?? 0), y: c.y + (target.offsetY ?? 0) }
    );
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  };

  if (node.kind === 'layer') {
    const media = getActiveLayerMedia(node);
    const base: PixelRect = media.contentBounds ?? {
      x: 0,
      y: 0,
      width: media.width,
      height: media.height,
    };
    const mDeform = hasMediaDeform(media);
    if (!mDeform) {
      if (media.offsetX !== 0 || media.offsetY !== 0) {
        return {
          x: base.x + media.offsetX,
          y: base.y + media.offsetY,
          width: base.width,
          height: base.height,
        };
      }
      return base;
    }
    const mPiv = getMediaPivot(media);
    const pts = [
      { x: base.x, y: base.y },
      { x: base.x + base.width, y: base.y },
      { x: base.x + base.width, y: base.y + base.height },
      { x: base.x, y: base.y + base.height },
    ].map((c) => applyNodeTransform(c.x, c.y, mPiv, media));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  // Group: union of visible children (after each child's own local rotation)
  const children = nodes.filter((n) => n.parentId === nodeId && n.visible);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const child of children) {
    const childLocal = getNodeBoundsInParent(nodes, child.id);
    if (!childLocal) continue;
    const rotated = transformCorners(childLocal, child);
    if (rotated.x < minX) minX = rotated.x;
    if (rotated.y < minY) minY = rotated.y;
    if (rotated.x + rotated.width > maxX) maxX = rotated.x + rotated.width;
    if (rotated.y + rotated.height > maxY) maxY = rotated.y + rotated.height;
  }

  if (!isFinite(minX)) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * Returns the exact pivot point (in parent's local pixel space) around which
 * a node rotates: uses bone start (x1, y1) if present, otherwise tight content center.
 */
export function getEffectivePivot(
  nodes: SceneNode[],
  node: SceneNode
): { x: number; y: number } {
  if (node.bone) return { x: node.bone.x1, y: node.bone.y1 };
  if (node.kind === 'layer') {
    if (node.contentBounds) {
      return {
        x: node.contentBounds.x + node.contentBounds.width / 2,
        y: node.contentBounds.y + node.contentBounds.height / 2,
      };
    }
    return { x: (node.width ?? 0) / 2, y: (node.height ?? 0) / 2 };
  }
  const b = getNodeBoundsInParent(nodes, node.id);
  if (b) return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  return { x: (node.width ?? 0) / 2, y: (node.height ?? 0) / 2 };
}

export function getRootCanvasBounds(nodes: SceneNode[]): { width: number; height: number } {
  const layers = nodes.filter((n) => n.kind === 'layer');
  if (layers.length === 0) return { width: 0, height: 0 };
  return {
    width: Math.max(...layers.map((l) => l.width ?? 0)),
    height: Math.max(...layers.map((l) => l.height ?? 0)),
  };
}
