import { SceneNode, SpriteVariantCategory } from '../types/layer';
import { getActiveLayerMedia, getEffectivePivot, getMediaPivot, getNodeBoundsInParent, getRootCanvasBounds, hasMediaDeform } from './treeMath';

export interface AiNodeVariantMeta {
  id: string;
  label: string;
  category: SpriteVariantCategory;
}

export interface AiNodeMeta {
  id: string;
  kind: 'layer' | 'group';
  name: string;
  parentId: string | null;
  visible: boolean;
  hasBone: boolean;
  pivot: { x: number; y: number } | null;
  boneAngleDeg: number | null;
  bounds: { x: number; y: number; width: number; height: number } | null;
  variants?: AiNodeVariantMeta[];
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/**
 * Renders the character's current rest hierarchy to a compact PNG data URL (<= 512px)
 * so Gemini can visually see the character's orientation, proportions, and parts.
 */
export async function captureRigSnapshot(nodes: SceneNode[]): Promise<string | null> {
  const { width, height } = getRootCanvasBounds(nodes);
  if (width <= 0 || height <= 0) return null;

  const maxDim = 512;
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const cw = Math.max(1, Math.round(width * scale));
  const ch = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Subtle neutral backdrop so dark outlines remain clearly readable to the model
  ctx.fillStyle = '#23262D';
  ctx.fillRect(0, 0, cw, ch);

  const imgs = new Map<string, HTMLImageElement>();
  const layers = nodes.filter((n) => n.kind === 'layer');
  await Promise.all(
    layers.map(async (l) => {
      const media = getActiveLayerMedia(l);
      if (!media.src) return;
      const img = await loadImage(media.src);
      if (img) imgs.set(l.id, img);
    })
  );

  ctx.save();
  ctx.scale(scale, scale);

  const drawSubtree = (parentId: string | null) => {
    const children = nodes.filter((n) => n.parentId === parentId);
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
        const piv = getEffectivePivot(nodes, node);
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
        const img = imgs.get(node.id);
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
  ctx.restore();

  return canvas.toDataURL('image/png');
}

export function buildAiNodeMetadata(nodes: SceneNode[]): AiNodeMeta[] {
  return nodes.map((n) => {
    const bounds = getNodeBoundsInParent(nodes, n.id);
    const piv = getEffectivePivot(nodes, n);
    let boneAngleDeg: number | null = null;
    if (n.bone) {
      boneAngleDeg =
        Math.round(
          ((Math.atan2(n.bone.y2 - n.bone.y1, n.bone.x2 - n.bone.x1) * 180) / Math.PI) * 10
        ) / 10;
    }
    const variants =
      n.kind === 'layer' && n.variants && n.variants.length > 0
        ? n.variants.map((v) => ({
            id: v.id,
            label: v.label,
            category: v.category,
          }))
        : undefined;
    return {
      id: n.id,
      kind: n.kind,
      name: n.name,
      parentId: n.parentId,
      visible: n.visible,
      hasBone: Boolean(n.bone),
      pivot: piv ? { x: piv.x, y: piv.y } : null,
      boneAngleDeg,
      bounds,
      ...(variants ? { variants } : {}),
    };
  });
}
