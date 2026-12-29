import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  ImagePlus,
  Maximize2,
  MousePointer2,
  PenTool,
  RotateCw,
  Scissors,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { BoneSegment, CanvasTool, SceneNode } from '../types/layer';
import {
  applyNodeTransform,
  getActiveLayerMedia,
  getAncestorChain,
  getEffectivePivot,
  getMediaPivot,
  getNodeBoundsInParent,
  getRootCanvasBounds,
  hasMediaDeform,
  inverseNodeTransform,
  isDescendantOf,
  isLayerPerImageMode,
  normalizeDeg,
  parentLocalToWorld,
  worldToNodeLocal,
  worldToParentLocal,
} from '../utils/treeMath';

interface OpenCanvasProps {
  nodes: SceneNode[]; // bottom-to-top render order per parentId
  onionPrevNodes?: SceneNode[] | null;
  onionNextNodes?: SceneNode[] | null;
  selectedId: string | null;
  selectedIds: string[];
  animOpen: boolean;
  tool: CanvasTool;
  onChangeTool: (tool: CanvasTool) => void;
  onSelectionChange: (ids: string[], primaryId: string | null) => void;
  fitTrigger: number;
  onBeginInteraction: () => void;
  onEndInteraction: (didChange: boolean) => void;
  onUpdateBone: (id: string, bone: BoneSegment | undefined) => void;
  onUpdateRotation: (id: string, rotation: number, target?: 'node' | 'media') => void;
  onUpdateOffsetsBatch: (
    updates: Array<{ id: string; offsetX: number; offsetY: number; target?: 'node' | 'media' }>
  ) => void;
  onUpdateScale: (id: string, scaleX: number, scaleY: number, target?: 'node' | 'media') => void;
  onUpdateSkew: (id: string, skewX: number, target?: 'node' | 'media') => void;
  onToggleFlip: (id: string, axis: 'x' | 'y', target?: 'node' | 'media') => void;
  onDeleteBone: (id: string) => void;
  onMergeLayerIntoTarget: (dragId: string, targetId: string) => void;
  onTriggerSelectFolder: (files: FileList) => void;
  onTriggerAddPngFiles: (files: FileList) => void;
  onOpenSlicer: () => void;
}

export const OpenCanvas: React.FC<OpenCanvasProps> = ({
  nodes,
  onionPrevNodes,
  onionNextNodes,
  selectedId,
  selectedIds,
  animOpen,
  tool,
  onChangeTool,
  onSelectionChange,
  fitTrigger,
  onBeginInteraction,
  onEndInteraction,
  onUpdateBone,
  onUpdateRotation,
  onUpdateOffsetsBatch,
  onUpdateScale,
  onUpdateSkew,
  onToggleFlip,
  onDeleteBone,
  onMergeLayerIntoTarget,
  onTriggerSelectFolder,
  onTriggerAddPngFiles,
  onOpenSlicer,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const addFilesInputRef = useRef<HTMLInputElement>(null);
  const hitCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [spacePressed, setSpacePressed] = useState(false);
  const [marquee, setMarquee] = useState<{
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState<string | null>(null);

  const dragRef = useRef<
    | {
        kind: 'pan';
        startX: number;
        startY: number;
        startPanX: number;
        startPanY: number;
        moved: boolean;
      }
    | {
        kind: 'marquee';
        startClientX: number;
        startClientY: number;
        startWorldX: number;
        startWorldY: number;
        additive: boolean;
        baseSelectedIds: string[];
        moved: boolean;
      }
    | { kind: 'drawNew'; nodeId: string; parentId: string | null; ox: number; oy: number; x1: number; y1: number }
    | { kind: 'moveStart'; nodeId: string; parentId: string | null; ox: number; oy: number; x2: number; y2: number }
    | { kind: 'moveEnd'; nodeId: string; parentId: string | null; ox: number; oy: number; x1: number; y1: number }
    | {
        kind: 'moveNodes';
        parentId: string | null; // unused for multi-node, each item tracks its own parentId
        startClientX: number;
        startClientY: number;
        startWorldX: number;
        startWorldY: number;
        hitId: string;
        started: boolean;
        items: Array<{
          nodeId: string;
          parentId: string | null;
          target: 'node' | 'media';
          startPtrX: number;
          startPtrY: number;
          startOffsetX: number;
          startOffsetY: number;
        }>;
      }
    | {
        kind: 'rotate';
        nodeId: string;
        parentId: string | null;
        target: 'node' | 'media';
        cx: number;
        cy: number;
        startAngleDeg: number;
        startRotation: number;
      }
    | {
        kind: 'scale';
        nodeId: string;
        parentId: string | null;
        target: 'node' | 'media';
        pivX: number;
        pivY: number;
        rotation: number;
        axis: 'both' | 'x' | 'y';
        startDx: number;
        startDy: number;
        startScaleX: number;
        startScaleY: number;
      }
    | {
        kind: 'skew';
        nodeId: string;
        parentId: string | null;
        target: 'node' | 'media';
        pivX: number;
        pivY: number;
        rotation: number;
        halfH: number;
        startDx: number;
        startSkewX: number;
      }
    | null
  >(null);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedId) ?? null,
    [nodes, selectedId]
  );

  const isEditingPerImage = useCallback(
    (node: SceneNode | null | undefined): boolean => isLayerPerImageMode(node, animOpen),
    [animOpen]
  );

  // Cache HTMLImageElements (base + variants) for instant alpha-aware pixel hit-testing on click
  useEffect(() => {
    const cache = imgCacheRef.current;
    const validSrcs = new Set<string>();
    const ensure = (src?: string) => {
      if (!src) return;
      validSrcs.add(src);
      if (!cache.has(src)) {
        const img = new Image();
        img.src = src;
        cache.set(src, img);
      }
    };
    for (const n of nodes) {
      if (n.kind === 'layer') {
        ensure(n.src);
        if (n.variants) {
          for (const v of n.variants) ensure(v.src);
        }
      }
    }
    for (const key of Array.from(cache.keys())) {
      if (!validSrcs.has(key)) cache.delete(key);
    }
  }, [nodes]);

  useEffect(() => {
    const el = folderInputRef.current;
    if (!el) return;
    el.setAttribute('webkitdirectory', '');
    el.setAttribute('directory', '');
  }, []);

  useEffect(() => {
    const onDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && document.activeElement?.tagName !== 'INPUT') {
        setSpacePressed(true);
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    return () => {
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
    };
  }, []);

  const bounds = useMemo(() => getRootCanvasBounds(nodes), [nodes]);
  const layerCount = useMemo(
    () => nodes.filter((n) => n.kind === 'layer').length,
    [nodes]
  );

  const clientToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    },
    [pan.x, pan.y, zoom]
  );

  // Build exact top-to-bottom visible layer list respecting group visibility & order
  const isNodeEffectivelyVisible = useCallback(
    (node: SceneNode): boolean => {
      if (!node.visible) return false;
      const ancestors = getAncestorChain(nodes, node.parentId);
      return ancestors.every((a) => a.visible);
    },
    [nodes]
  );

  const hitTestTopLayer = useCallback(
    (worldX: number, worldY: number, excludeId?: string): SceneNode | null => {
      // Collect rendered layers in exact paint order (bottom -> top), then scan reverse
      const painted: SceneNode[] = [];
      const visit = (parentId: string | null) => {
        const children = nodes.filter((n) => n.parentId === parentId);
        for (const c of children) {
          if (!c.visible) continue;
          if (c.kind === 'group') visit(c.id);
          else if (c.id !== excludeId) painted.push(c);
        }
      };
      visit(null);

      if (!hitCanvasRef.current) {
        hitCanvasRef.current = document.createElement('canvas');
        hitCanvasRef.current.width = 1;
        hitCanvasRef.current.height = 1;
      }
      const hctx = hitCanvasRef.current.getContext('2d', { willReadFrequently: true });

      for (let i = painted.length - 1; i >= 0; i--) {
        const layer = painted[i];
        const media = getActiveLayerMedia(layer);
        if (!media.src || !media.width || !media.height) continue;
        // Transform world click into layer's parent space, then exact inverse of layer & active image transforms
        const inParent = worldToParentLocal(nodes, layer.parentId, worldX, worldY);
        const piv = getEffectivePivot(nodes, layer);
        const inNode = inverseNodeTransform(inParent.x, inParent.y, piv, layer);
        const mPiv = getMediaPivot(media);
        const local = inverseNodeTransform(inNode.x, inNode.y, mPiv, media);

        const px = Math.floor(local.x);
        const py = Math.floor(local.y);
        if (px < 0 || py < 0 || px >= media.width || py >= media.height) continue;

        const img = imgCacheRef.current.get(media.src);
        if (hctx && img && img.complete && img.naturalWidth > 0) {
          hctx.clearRect(0, 0, 1, 1);
          hctx.drawImage(img, px, py, 1, 1, 0, 0, 1, 1);
          const alpha = hctx.getImageData(0, 0, 1, 1).data[3];
          if (alpha > 15) return layer;
        } else if (media.contentBounds) {
          const b = media.contentBounds;
          if (px >= b.x && py >= b.y && px <= b.x + b.width && py <= b.y + b.height) {
            return layer;
          }
        }
      }
      return null;
    },
    [nodes]
  );

  // Find all effectively visible layers whose tight content bounds intersect a world-space rect
  const findLayersInWorldRect = useCallback(
    (x1: number, y1: number, x2: number, y2: number): string[] => {
      const rx1 = Math.min(x1, x2);
      const ry1 = Math.min(y1, y2);
      const rx2 = Math.max(x1, x2);
      const ry2 = Math.max(y1, y2);

      const matched: string[] = [];
      const visit = (parentId: string | null) => {
        const children = nodes.filter((n) => n.parentId === parentId);
        for (const c of children) {
          if (!c.visible) continue;
          if (c.kind === 'group') {
            visit(c.id);
          } else {
            const media = getActiveLayerMedia(c);
            if (!media.src || !media.width || !media.height) continue;
            const b = media.contentBounds ?? {
              x: 0,
              y: 0,
              width: media.width,
              height: media.height,
            };
            const mPiv = getMediaPivot(media);
            const piv = getEffectivePivot(nodes, c);
            const corners = [
              { x: b.x, y: b.y },
              { x: b.x + b.width, y: b.y },
              { x: b.x + b.width, y: b.y + b.height },
              { x: b.x, y: b.y + b.height },
            ].map((pt) => {
              const afterMedia = applyNodeTransform(pt.x, pt.y, mPiv, media);
              const afterSelf = applyNodeTransform(afterMedia.x, afterMedia.y, piv, c);
              return parentLocalToWorld(nodes, c.parentId, afterSelf.x, afterSelf.y);
            });
            const minX = Math.min(...corners.map((p) => p.x));
            const maxX = Math.max(...corners.map((p) => p.x));
            const minY = Math.min(...corners.map((p) => p.y));
            const maxY = Math.max(...corners.map((p) => p.y));
            if (!(maxX < rx1 || minX > rx2 || maxY < ry1 || minY > ry2)) {
              matched.push(c.id);
            }
          }
        }
      };
      visit(null);
      return matched;
    },
    [nodes]
  );

  // Filter selection to top-most nodes so dragging a group + its child never double-moves the child
  const getTopSelectedNodes = useCallback(
    (ids: string[]): SceneNode[] => {
      const selSet = new Set(ids);
      return nodes.filter((n) => {
        if (!selSet.has(n.id)) return false;
        let p = n.parentId;
        const visited = new Set<string>();
        while (p && !visited.has(p)) {
          visited.add(p);
          if (selSet.has(p)) return false;
          p = nodes.find((x) => x.id === p)?.parentId ?? null;
        }
        return true;
      });
    },
    [nodes]
  );

  const handleFitView = useCallback(() => {
    const el = containerRef.current;
    if (!el || bounds.width === 0 || bounds.height === 0) return;
    const rect = el.getBoundingClientRect();
    const pad = 64;
    const availW = Math.max(100, rect.width - pad);
    const availH = Math.max(100, rect.height - pad);
    const nextZoom = Math.max(
      0.02,
      Math.min(4, Math.min(availW / bounds.width, availH / bounds.height))
    );
    const rounded = Math.round(nextZoom * 1000) / 1000;
    setZoom(rounded);
    setPan({
      x: (rect.width - bounds.width * rounded) / 2,
      y: (rect.height - bounds.height * rounded) / 2,
    });
  }, [bounds.width, bounds.height]);

  const handleReset100 = useCallback(() => {
    const el = containerRef.current;
    if (!el || bounds.width === 0 || bounds.height === 0) return;
    const rect = el.getBoundingClientRect();
    setZoom(1);
    setPan({
      x: (rect.width - bounds.width) / 2,
      y: (rect.height - bounds.height) / 2,
    });
  }, [bounds.width, bounds.height]);

  useEffect(() => {
    if (fitTrigger > 0 && bounds.width > 0 && bounds.height > 0) {
      handleFitView();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitTrigger]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (layerCount === 0) return;
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoom((prevZoom) => {
      const nextZoom = Math.max(0.02, Math.min(32, prevZoom * factor));
      const ratio = nextZoom / prevZoom;
      setPan((p) => ({
        x: mx - (mx - p.x) * ratio,
        y: my - (my - p.y) * ratio,
      }));
      return nextZoom;
    });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (layerCount === 0) return;

    if (e.button === 1 || spacePressed) {
      dragRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
        moved: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    const world = clientToWorld(e.clientX, e.clientY);
    const hitRadius = 22 / Math.max(0.02, zoom);

    if (selectedNode) {
      const piv = getEffectivePivot(nodes, selectedNode);
      const ox = selectedNode.offsetX ?? 0;
      const oy = selectedNode.offsetY ?? 0;
      const pivInParent = { x: piv.x + ox, y: piv.y + oy };

      if (selectedNode.bone) {
        const b = selectedNode.bone;
        const tipInParent = applyNodeTransform(b.x2, b.y2, { x: b.x1, y: b.y1 }, selectedNode);
        const startWorld = parentLocalToWorld(nodes, selectedNode.parentId, b.x1 + ox, b.y1 + oy);
        const tipWorld = parentLocalToWorld(nodes, selectedNode.parentId, tipInParent.x, tipInParent.y);
        const distStart = Math.hypot(world.x - startWorld.x, world.y - startWorld.y);
        const distEnd = Math.hypot(world.x - tipWorld.x, world.y - tipWorld.y);

        if (tool === 'drawBone') {
          if (distStart <= hitRadius) {
            onBeginInteraction();
            dragRef.current = {
              kind: 'moveStart',
              nodeId: selectedNode.id,
              parentId: selectedNode.parentId,
              ox,
              oy,
              x2: b.x2,
              y2: b.y2,
            };
            e.currentTarget.setPointerCapture(e.pointerId);
            return;
          }
          if (distEnd <= hitRadius && selectedNode.rotation === 0) {
            onBeginInteraction();
            dragRef.current = {
              kind: 'moveEnd',
              nodeId: selectedNode.id,
              parentId: selectedNode.parentId,
              ox,
              oy,
              x1: b.x1,
              y1: b.y1,
            };
            e.currentTarget.setPointerCapture(e.pointerId);
            return;
          }
        } else if (distEnd <= hitRadius) {
          // Clicking blue handle rotates immediately in select OR rotate mode
          onBeginInteraction();
          const localPtr = worldToParentLocal(nodes, selectedNode.parentId, world.x, world.y);
          const startAngleDeg =
            (Math.atan2(localPtr.y - pivInParent.y, localPtr.x - pivInParent.x) * 180) / Math.PI;
          dragRef.current = {
            kind: 'rotate',
            nodeId: selectedNode.id,
            parentId: selectedNode.parentId,
            target: 'node',
            cx: pivInParent.x,
            cy: pivInParent.y,
            startAngleDeg,
            startRotation: selectedNode.rotation,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      }

      // In unified Chọn / Di chuyển mode, dragging any corner/edge handle scales X/Y, and dragging top amber diamond skews!
      if (tool === 'select' && selectedIds.length <= 1) {
        const editMedia = isEditingPerImage(selectedNode);
        const media = editMedia ? getActiveLayerMedia(selectedNode) : null;
        const b = editMedia && media
          ? media.contentBounds ?? { x: 0, y: 0, width: media.width, height: media.height }
          : getNodeBoundsInParent(nodes, selectedNode.id);
        if (b) {
          const mPiv = editMedia && media ? getMediaPivot(media) : null;
          const spacePtr =
            editMedia
              ? worldToNodeLocal(nodes, selectedNode, world.x, world.y)
              : worldToParentLocal(nodes, selectedNode.parentId, world.x, world.y);
          const activeRot = editMedia && media ? media.rotation : selectedNode.rotation;
          const sx0 = editMedia && media ? media.scaleX : selectedNode.scaleX ?? 1;
          const sy0 = editMedia && media ? media.scaleY : selectedNode.scaleY ?? 1;
          const activeSkew = editMedia && media ? media.skewX : selectedNode.skewX ?? 0;
          const activePiv =
            editMedia && media && mPiv
              ? { x: mPiv.x + media.offsetX, y: mPiv.y + media.offsetY }
              : pivInParent;

          const unrotPtr =
            activeRot !== 0
              ? rotatePoint(spacePtr.x, spacePtr.y, activePiv.x, activePiv.y, -activeRot)
              : spacePtr;

          const cornersW = [
            { x: b.x, y: b.y },
            { x: b.x + b.width, y: b.y },
            { x: b.x + b.width, y: b.y + b.height },
            { x: b.x, y: b.y + b.height },
          ].map((pt) => {
            const afterMedia =
              editMedia && media && mPiv ? applyNodeTransform(pt.x, pt.y, mPiv, media) : pt;
            const afterSelf = applyNodeTransform(afterMedia.x, afterMedia.y, piv, selectedNode);
            return parentLocalToWorld(nodes, selectedNode.parentId, afterSelf.x, afterSelf.y);
          });

          const mid = (a: { x: number; y: number }, c: { x: number; y: number }) => ({
            x: (a.x + c.x) / 2,
            y: (a.y + c.y) / 2,
          });
          const topW = mid(cornersW[0], cornersW[1]);
          const rightW = mid(cornersW[1], cornersW[2]);
          const botW = mid(cornersW[2], cornersW[3]);
          const leftW = mid(cornersW[3], cornersW[0]);
          const edgeVx = topW.x - botW.x;
          const edgeVy = topW.y - botW.y;
          const edgeLen = Math.hypot(edgeVx, edgeVy) || 1;
          const skewWorld = {
            x: topW.x + (edgeVx / edgeLen) * (28 * invZ),
            y: topW.y + (edgeVy / edgeLen) * (28 * invZ),
          };
          const handleHitRadius = 12 * invZ;
          const halfH = Math.max(20, Math.abs(b.height * sy0) / 2);

          if (Math.hypot(world.x - skewWorld.x, world.y - skewWorld.y) <= handleHitRadius) {
            onBeginInteraction();
            dragRef.current = {
              kind: 'skew',
              nodeId: selectedNode.id,
              parentId: selectedNode.parentId,
              target: editMedia ? 'media' : 'node',
              pivX: activePiv.x,
              pivY: activePiv.y,
              rotation: activeRot,
              halfH,
              startDx: unrotPtr.x - activePiv.x,
              startSkewX: activeSkew,
            };
            e.currentTarget.setPointerCapture(e.pointerId);
            return;
          }

          let scaleMode: 'both' | 'x' | 'y' | null = null;
          if (cornersW.some((c) => Math.hypot(world.x - c.x, world.y - c.y) <= handleHitRadius)) {
            scaleMode = 'both';
          } else if (
            Math.hypot(world.x - leftW.x, world.y - leftW.y) <= handleHitRadius ||
            Math.hypot(world.x - rightW.x, world.y - rightW.y) <= handleHitRadius
          ) {
            scaleMode = 'x';
          } else if (
            Math.hypot(world.x - topW.x, world.y - topW.y) <= handleHitRadius ||
            Math.hypot(world.x - botW.x, world.y - botW.y) <= handleHitRadius
          ) {
            scaleMode = 'y';
          }

          if (scaleMode) {
            const startDx = unrotPtr.x - activePiv.x;
            const startDy = unrotPtr.y - activePiv.y;
            onBeginInteraction();
            dragRef.current = {
              kind: 'scale',
              nodeId: selectedNode.id,
              parentId: selectedNode.parentId,
              target: editMedia ? 'media' : 'node',
              pivX: activePiv.x,
              pivY: activePiv.y,
              rotation: activeRot,
              axis: scaleMode,
              startDx: Math.abs(startDx) < 6 ? (startDx < 0 ? -6 : 6) : startDx,
              startDy: Math.abs(startDy) < 6 ? (startDy < 0 ? -6 : 6) : startDy,
              startScaleX: sx0,
              startScaleY: sy0,
            };
            e.currentTarget.setPointerCapture(e.pointerId);
            return;
          }
        }
      }

      // In Rotate mode, dragging ANYWHERE spins the selected image (when calibrating skins) or the Layer/Group around its bone or center pivot!
      if (tool === 'rotate') {
        const editMedia = isEditingPerImage(selectedNode);
        const media = editMedia ? getActiveLayerMedia(selectedNode) : null;
        const mPiv = editMedia && media ? getMediaPivot(media) : null;
        const spacePtr = editMedia
          ? worldToNodeLocal(nodes, selectedNode, world.x, world.y)
          : worldToParentLocal(nodes, selectedNode.parentId, world.x, world.y);
        const cx = editMedia && media && mPiv ? mPiv.x + media.offsetX : pivInParent.x;
        const cy = editMedia && media && mPiv ? mPiv.y + media.offsetY : pivInParent.y;
        const startRotation = editMedia && media ? media.rotation : selectedNode.rotation;
        onBeginInteraction();
        const startAngleDeg =
          (Math.atan2(spacePtr.y - cy, spacePtr.x - cx) * 180) / Math.PI;
        dragRef.current = {
          kind: 'rotate',
          nodeId: selectedNode.id,
          parentId: selectedNode.parentId,
          target: editMedia ? 'media' : 'node',
          cx,
          cy,
          startAngleDeg,
          startRotation,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      if (tool === 'drawBone') {
        onBeginInteraction();
        const inParent = worldToParentLocal(nodes, selectedNode.parentId, world.x, world.y);
        const localX = inParent.x - ox;
        const localY = inParent.y - oy;
        onUpdateBone(selectedNode.id, {
          x1: localX,
          y1: localY,
          x2: localX,
          y2: localY,
        });
        dragRef.current = {
          kind: 'drawNew',
          nodeId: selectedNode.id,
          parentId: selectedNode.parentId,
          ox,
          oy,
          x1: localX,
          y1: localY,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }

    // Unified Chọn / Di chuyển mode:
    // - Hit a visible part -> select (or toggle with Shift/Ctrl) & drag to move single / group / multi-selection immediately
    // - Drag on empty space -> marquee box sweep to select multiple parts at once
    if (tool === 'select') {
      const hit = hitTestTopLayer(world.x, world.y);
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;

      if (hit) {
        if (additive) {
          const isAlready = selectedIds.includes(hit.id);
          const next = isAlready
            ? selectedIds.filter((s) => s !== hit.id)
            : [...selectedIds, hit.id];
          onSelectionChange(next, next[next.length - 1] ?? null);
          return;
        }

        let targetIds: string[];
        if (selectedIds.includes(hit.id) && selectedIds.length > 0) {
          targetIds = selectedIds;
        } else if (
          selectedNode &&
          selectedNode.kind === 'group' &&
          isDescendantOf(nodes, hit.id, selectedNode.id)
        ) {
          targetIds = [selectedNode.id];
        } else {
          onSelectionChange([hit.id], hit.id);
          targetIds = [hit.id];
        }

        const moveTargets = getTopSelectedNodes(targetIds);
        const items = moveTargets.map((n) => {
          const editMedia = isEditingPerImage(n);
          const media = editMedia ? getActiveLayerMedia(n) : null;
          const startPtr = editMedia
            ? worldToNodeLocal(nodes, n, world.x, world.y)
            : worldToParentLocal(nodes, n.parentId, world.x, world.y);
          return {
            nodeId: n.id,
            parentId: n.parentId,
            target: editMedia ? ('media' as const) : ('node' as const),
            startPtrX: startPtr.x,
            startPtrY: startPtr.y,
            startOffsetX: editMedia && media ? media.offsetX : n.offsetX ?? 0,
            startOffsetY: editMedia && media ? media.offsetY : n.offsetY ?? 0,
          };
        });

        dragRef.current = {
          kind: 'moveNodes',
          parentId: null,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startWorldX: world.x,
          startWorldY: world.y,
          hitId: hit.id,
          started: false,
          items,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      // Clicked empty canvas -> start marquee sweep selection
      dragRef.current = {
        kind: 'marquee',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startWorldX: world.x,
        startWorldY: world.y,
        additive,
        baseSelectedIds: additive ? [...selectedIds] : [],
        moved: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    dragRef.current = {
      kind: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;

    if (drag.kind === 'pan') {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      if (drag.moved) {
        setPan({
          x: drag.startPanX + dx,
          y: drag.startPanY + dy,
        });
      }
      return;
    }

    if (drag.kind === 'marquee') {
      const dx = e.clientX - drag.startClientX;
      const dy = e.clientY - drag.startClientY;
      if (!drag.moved && Math.hypot(dx, dy) > 3) drag.moved = true;
      if (drag.moved) {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          const sx = drag.startClientX - rect.left;
          const sy = drag.startClientY - rect.top;
          const cx = e.clientX - rect.left;
          const cy = e.clientY - rect.top;
          setMarquee({
            x: Math.min(sx, cx),
            y: Math.min(sy, cy),
            w: Math.abs(cx - sx),
            h: Math.abs(cy - sy),
          });
        }
        const worldNow = clientToWorld(e.clientX, e.clientY);
        const swept = findLayersInWorldRect(
          drag.startWorldX,
          drag.startWorldY,
          worldNow.x,
          worldNow.y
        );
        const combined = drag.additive
          ? Array.from(new Set([...drag.baseSelectedIds, ...swept]))
          : swept;
        onSelectionChange(combined, combined[combined.length - 1] ?? null);
      }
      return;
    }

    const world = clientToWorld(e.clientX, e.clientY);

    if (drag.kind === 'moveNodes') {
      if (!drag.started) {
        if (Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) < 3) {
          return;
        }
        drag.started = true;
        onBeginInteraction();
      }
      const updates = drag.items.map((item) => {
        const targetNode =
          item.target === 'media' ? nodes.find((n) => n.id === item.nodeId) : undefined;
        const ptr =
          item.target === 'media' && targetNode
            ? worldToNodeLocal(nodes, targetNode, world.x, world.y)
            : worldToParentLocal(nodes, item.parentId, world.x, world.y);
        let dx = ptr.x - item.startPtrX;
        let dy = ptr.y - item.startPtrY;
        if (e.shiftKey) {
          if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        return {
          id: item.nodeId,
          target: item.target,
          offsetX: item.startOffsetX + dx,
          offsetY: item.startOffsetY + dy,
        };
      });
      onUpdateOffsetsBatch(updates);

      // Hold Alt while dragging a single layer over another layer to merge it inside as a skin image
      if (e.altKey && drag.items.length === 1) {
        const draggedNode = nodes.find((n) => n.id === drag.items[0].nodeId);
        if (draggedNode?.kind === 'layer') {
          const under = hitTestTopLayer(world.x, world.y, draggedNode.id);
          setMergeTargetId(under ? under.id : null);
        } else {
          setMergeTargetId(null);
        }
      } else if (mergeTargetId !== null) {
        setMergeTargetId(null);
      }
      return;
    }

    const inParent = worldToParentLocal(nodes, drag.parentId, world.x, world.y);
    const activeSpace =
      (drag.kind === 'scale' || drag.kind === 'skew' || drag.kind === 'rotate') &&
      drag.target === 'media'
        ? (() => {
            const dn = nodes.find((n) => n.id === drag.nodeId);
            return dn ? worldToNodeLocal(nodes, dn, world.x, world.y) : inParent;
          })()
        : inParent;

    if (drag.kind === 'drawNew') {
      onUpdateBone(drag.nodeId, {
        x1: drag.x1,
        y1: drag.y1,
        x2: inParent.x - drag.ox,
        y2: inParent.y - drag.oy,
      });
    } else if (drag.kind === 'moveStart') {
      onUpdateBone(drag.nodeId, {
        x1: inParent.x - drag.ox,
        y1: inParent.y - drag.oy,
        x2: drag.x2,
        y2: drag.y2,
      });
    } else if (drag.kind === 'moveEnd') {
      onUpdateBone(drag.nodeId, {
        x1: drag.x1,
        y1: drag.y1,
        x2: inParent.x - drag.ox,
        y2: inParent.y - drag.oy,
      });
    } else if (drag.kind === 'scale') {
      const unrot =
        drag.rotation !== 0
          ? rotatePoint(activeSpace.x, activeSpace.y, drag.pivX, drag.pivY, -drag.rotation)
          : activeSpace;
      const curDx = unrot.x - drag.pivX;
      const curDy = unrot.y - drag.pivY;
      const rx = curDx / drag.startDx;
      const ry = curDy / drag.startDy;
      const clampS = (v: number) => Math.max(0.1, Math.min(3.5, Math.round(v * 100) / 100));

      let nextSx = drag.startScaleX;
      let nextSy = drag.startScaleY;
      if (drag.axis === 'x') {
        nextSx = clampS(drag.startScaleX * rx);
      } else if (drag.axis === 'y') {
        nextSy = clampS(drag.startScaleY * ry);
      } else if (e.shiftKey) {
        const uniform = Math.abs(rx - 1) >= Math.abs(ry - 1) ? rx : ry;
        nextSx = clampS(drag.startScaleX * uniform);
        nextSy = clampS(drag.startScaleY * uniform);
      } else {
        nextSx = clampS(drag.startScaleX * rx);
        nextSy = clampS(drag.startScaleY * ry);
      }
      onUpdateScale(drag.nodeId, nextSx, nextSy, drag.target);
    } else if (drag.kind === 'skew') {
      const unrot =
        drag.rotation !== 0
          ? rotatePoint(activeSpace.x, activeSpace.y, drag.pivX, drag.pivY, -drag.rotation)
          : activeSpace;
      const deltaX = unrot.x - drag.pivX - drag.startDx;
      const deg = -(Math.atan2(deltaX, drag.halfH) * 180) / Math.PI;
      const nextSkew = Math.max(-70, Math.min(70, Math.round((drag.startSkewX + deg) * 10) / 10));
      onUpdateSkew(drag.nodeId, nextSkew, drag.target);
    } else if (drag.kind === 'rotate') {
      const curAngleDeg =
        (Math.atan2(activeSpace.y - drag.cy, activeSpace.x - drag.cx) * 180) / Math.PI;
      let nextRot = normalizeDeg(drag.startRotation + (curAngleDeg - drag.startAngleDeg));
      if (e.shiftKey) nextRot = Math.round(nextRot / 15) * 15;
      onUpdateRotation(drag.nodeId, nextRot, drag.target);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (drag.kind === 'marquee') {
      setMarquee(null);
      if (!drag.moved && !drag.additive && e.button === 0) {
        onSelectionChange([], null);
      }
      return;
    }

    if (drag.kind === 'moveNodes') {
      const targetMerge = mergeTargetId;
      setMergeTargetId(null);
      if (targetMerge && e.altKey && drag.items.length === 1) {
        onEndInteraction(false);
        onMergeLayerIntoTarget(drag.items[0].nodeId, targetMerge);
        return;
      }
      if (drag.started) {
        onEndInteraction(true);
      } else {
        // Plain click without dragging narrows selection precisely to the clicked layer
        onSelectionChange([drag.hitId], drag.hitId);
      }
      return;
    }

    // Plain click (no drag) in pan fallback selects clicked colored part
    if (drag.kind === 'pan' && !drag.moved && e.button === 0 && !spacePressed) {
      const world = clientToWorld(e.clientX, e.clientY);
      const hit = hitTestTopLayer(world.x, world.y);
      if (hit) {
        onSelectionChange([hit.id], hit.id);
      }
      return;
    }

    if (drag.kind === 'drawNew') {
      const world = clientToWorld(e.clientX, e.clientY);
      const inParent = worldToParentLocal(nodes, drag.parentId, world.x, world.y);
      const lenPx = Math.hypot(inParent.x - drag.ox - drag.x1, inParent.y - drag.oy - drag.y1) * zoom;
      if (lenPx < 8) {
        onUpdateBone(drag.nodeId, undefined);
        onEndInteraction(false);
      } else {
        onEndInteraction(true);
        onChangeTool('rotate');
      }
    } else if (
      drag.kind === 'moveStart' ||
      drag.kind === 'moveEnd' ||
      drag.kind === 'scale' ||
      drag.kind === 'skew' ||
      drag.kind === 'rotate'
    ) {
      onEndInteraction(true);
    }
  };

  const zoomStep = (multiplier: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    setZoom((prevZoom) => {
      const nextZoom = Math.max(0.02, Math.min(32, prevZoom * multiplier));
      const ratio = nextZoom / prevZoom;
      setPan((p) => ({
        x: cx - (cx - p.x) * ratio,
        y: cy - (cy - p.y) * ratio,
      }));
      return nextZoom;
    });
  };

  const invZ = 1 / Math.max(0.02, zoom);

  const renderBoneWorld = (node: SceneNode, isSelected: boolean) => {
    const ox = node.offsetX ?? 0;
    const oy = node.offsetY ?? 0;
    if (!node.bone) {
      // In rotate mode without a bone yet, show the center pivot dot clearly
      if (isSelected && tool === 'rotate') {
        const piv = getEffectivePivot(nodes, node);
        const startW = parentLocalToWorld(nodes, node.parentId, piv.x + ox, piv.y + oy);
        const dotColor = node.kind === 'group' ? '#38BDF8' : '#F59E0B';
        return (
          <div
            key={`piv_${node.id}`}
            style={{
              position: 'absolute',
              left: startW.x - 6 * invZ,
              top: startW.y - 6 * invZ,
              width: 12 * invZ,
              height: 12 * invZ,
              borderRadius: '9999px',
              backgroundColor: dotColor,
              border: `${2 * invZ}px solid #141517`,
              boxShadow: `0 0 0 ${1 * invZ}px rgba(255,255,255,0.8)`,
            }}
          />
        );
      }
      return null;
    }

    const b = node.bone;
    const tipInParent = applyNodeTransform(b.x2, b.y2, { x: b.x1, y: b.y1 }, node);
    const startW = parentLocalToWorld(nodes, node.parentId, b.x1 + ox, b.y1 + oy);
    const tipW = parentLocalToWorld(nodes, node.parentId, tipInParent.x, tipInParent.y);
    const dx = tipW.x - startW.x;
    const dy = tipW.y - startW.y;
    const len = Math.hypot(dx, dy);
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const shaftColor = isSelected
      ? node.kind === 'group'
        ? '#38BDF8'
        : '#F59E0B'
      : 'rgba(255,255,255,0.4)';
    const handleColor =
      isSelected && tool === 'rotate' ? '#3B82F6' : isSelected ? '#60A5FA' : 'rgba(255,255,255,0.5)';

    return (
      <div
        key={`bone_${node.id}`}
        style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0 }}
      >
        {len > 0.5 && (
          <div
            style={{
              position: 'absolute',
              left: startW.x,
              top: startW.y - 2 * invZ,
              width: len,
              height: 4 * invZ,
              transformOrigin: `0 ${2 * invZ}px`,
              transform: `rotate(${angle}deg)`,
              backgroundColor: shaftColor,
              borderRadius: 9999,
              boxShadow: `0 0 0 ${1 * invZ}px rgba(0,0,0,0.6)`,
            }}
          />
        )}

        <div
          style={{
            position: 'absolute',
            left: startW.x - (isSelected ? 7.5 : 4) * invZ,
            top: startW.y - (isSelected ? 7.5 : 4) * invZ,
            width: (isSelected ? 15 : 8) * invZ,
            height: (isSelected ? 15 : 8) * invZ,
            borderRadius: '9999px',
            backgroundColor: isSelected ? shaftColor : 'rgba(255,255,255,0.6)',
            border: `${2 * invZ}px solid #141517`,
            boxShadow: isSelected ? `0 0 0 ${1 * invZ}px rgba(255,255,255,0.85)` : undefined,
          }}
        />

        <div
          style={{
            position: 'absolute',
            left: tipW.x - (isSelected ? 8.5 : 4) * invZ,
            top: tipW.y - (isSelected ? 8.5 : 4) * invZ,
            width: (isSelected ? 17 : 8) * invZ,
            height: (isSelected ? 17 : 8) * invZ,
            borderRadius: '9999px',
            backgroundColor: isSelected ? '#141517' : 'rgba(255,255,255,0.4)',
            border: `${2.5 * invZ}px solid ${handleColor}`,
            boxShadow: isSelected ? `0 0 0 ${1 * invZ}px rgba(0,0,0,0.65)` : undefined,
          }}
        />
      </div>
    );
  };

  // Recursive DOM hierarchy — reusable for live character AND Onion Skin ghosts!
  const renderSubtree = (
    sourceNodes: SceneNode[],
    parentId: string | null,
    keyPrefix = ''
  ): React.ReactNode => {
    const children = sourceNodes.filter((n) => n.parentId === parentId);
    return children.map((node) => {
      if (!node.visible) return null;

      const ox = node.offsetX ?? 0;
      const oy = node.offsetY ?? 0;
      const sx = (node.scaleX ?? 1) * (node.flipX ? -1 : 1);
      const sy = (node.scaleY ?? 1) * (node.flipY ? -1 : 1);
      const skx = node.skewX ?? 0;
      const hasDeform = node.rotation !== 0 || sx !== 1 || sy !== 1 || skx !== 0;
      const piv = hasDeform ? getEffectivePivot(sourceNodes, node) : null;
      const origin = piv ? `${piv.x}px ${piv.y}px` : undefined;
      const parts: string[] = [];
      if (ox !== 0 || oy !== 0) parts.push(`translate(${ox}px, ${oy}px)`);
      if (node.rotation !== 0) parts.push(`rotate(${node.rotation}deg)`);
      if (sx !== 1 || sy !== 1) parts.push(`scale(${sx}, ${sy})`);
      if (skx !== 0) parts.push(`skewX(${skx}deg)`);
      const transform = parts.length > 0 ? parts.join(' ') : undefined;

      if (node.kind === 'group') {
        return (
          <div
            key={`${keyPrefix}${node.id}`}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: bounds.width,
              height: bounds.height,
              opacity: node.opacity,
              transformOrigin: origin,
              transform,
            }}
          >
            {renderSubtree(sourceNodes, node.id, keyPrefix)}
          </div>
        );
      }

      const media = getActiveLayerMedia(node);
      const mHasDeform = hasMediaDeform(media);
      const mPiv = mHasDeform ? getMediaPivot(media) : null;
      const msx = media.scaleX * (media.flipX ? -1 : 1);
      const msy = media.scaleY * (media.flipY ? -1 : 1);
      const mParts: string[] = [];
      if (media.offsetX !== 0 || media.offsetY !== 0) {
        mParts.push(`translate(${media.offsetX}px, ${media.offsetY}px)`);
      }
      if (media.rotation !== 0) mParts.push(`rotate(${media.rotation}deg)`);
      if (msx !== 1 || msy !== 1) {
        mParts.push(`scale(${msx}, ${msy})`);
      }
      if (media.skewX !== 0) mParts.push(`skewX(${media.skewX}deg)`);
      const mTransform = mParts.length > 0 ? mParts.join(' ') : undefined;
      const mOrigin = mPiv ? `${mPiv.x}px ${mPiv.y}px` : undefined;

      if (!transform && !mTransform) {
        return (
          <img
            key={`${keyPrefix}${node.id}`}
            src={media.src}
            alt={node.name}
            draggable={false}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: media.width,
              height: media.height,
              maxWidth: 'none',
              maxHeight: 'none',
              opacity: node.opacity,
              imageRendering: zoom >= 2 ? 'pixelated' : 'auto',
            }}
          />
        );
      }

      return (
        <div
          key={`${keyPrefix}${node.id}`}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            width: 0,
            height: 0,
            opacity: node.opacity,
            transformOrigin: origin,
            transform,
          }}
        >
          <img
            src={media.src}
            alt={node.name}
            draggable={false}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: media.width,
              height: media.height,
              maxWidth: 'none',
              maxHeight: 'none',
              transformOrigin: mOrigin,
              transform: mTransform,
              imageRendering: zoom >= 2 ? 'pixelated' : 'auto',
            }}
          />
        </div>
      );
    });
  };

  const renderSelectedBounds = () => {
    const idsToDraw =
      selectedIds.length > 0 ? selectedIds : selectedNode ? [selectedNode.id] : [];
    if (idsToDraw.length === 0) return null;

    const showScaleHandles = tool === 'select' && idsToDraw.length === 1 && selectedNode;

    return (
      <svg
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: 1,
          height: 1,
          overflow: 'visible',
        }}
      >
        {idsToDraw.map((id) => {
          const node = nodes.find((n) => n.id === id);
          if (!node) return null;
          const editMedia = isEditingPerImage(node);
          const media = editMedia ? getActiveLayerMedia(node) : null;
          const b =
            editMedia && media
              ? media.contentBounds ?? { x: 0, y: 0, width: media.width, height: media.height }
              : getNodeBoundsInParent(nodes, node.id);
          if (!b) return null;

          const piv = getEffectivePivot(nodes, node);
          const mPiv = editMedia && media ? getMediaPivot(media) : null;
          const localCorners = [
            { x: b.x, y: b.y },
            { x: b.x + b.width, y: b.y },
            { x: b.x + b.width, y: b.y + b.height },
            { x: b.x, y: b.y + b.height },
          ];
          const worldCorners = localCorners.map((pt) => {
            const afterMedia =
              editMedia && media && mPiv ? applyNodeTransform(pt.x, pt.y, mPiv, media) : pt;
            const afterSelf = applyNodeTransform(afterMedia.x, afterMedia.y, piv, node);
            return parentLocalToWorld(nodes, node.parentId, afterSelf.x, afterSelf.y);
          });

          const isPrimary = node.id === selectedNode?.id;
          const stroke = node.kind === 'group' ? '#38BDF8' : '#3B82F6';
          const d = `M ${worldCorners[0].x} ${worldCorners[0].y} L ${worldCorners[1].x} ${worldCorners[1].y} L ${worldCorners[2].x} ${worldCorners[2].y} L ${worldCorners[3].x} ${worldCorners[3].y} Z`;

          const mid = (a: { x: number; y: number }, c: { x: number; y: number }) => ({
            x: (a.x + c.x) / 2,
            y: (a.y + c.y) / 2,
          });
          const topW = mid(worldCorners[0], worldCorners[1]);
          const rightW = mid(worldCorners[1], worldCorners[2]);
          const botW = mid(worldCorners[2], worldCorners[3]);
          const leftW = mid(worldCorners[3], worldCorners[0]);
          const edgeLen = Math.hypot(topW.x - botW.x, topW.y - botW.y) || 1;
          const skewW = {
            x: topW.x + ((topW.x - botW.x) / edgeLen) * (28 * invZ),
            y: topW.y + ((topW.y - botW.y) / edgeLen) * (28 * invZ),
          };
          const handleSize = showScaleHandles && isPrimary ? 8 * invZ : 6 * invZ;

          return (
            <g key={`sel_${node.id}`}>
              <path
                d={d}
                fill={
                  node.kind === 'group'
                    ? 'rgba(56,189,248,0.05)'
                    : 'rgba(59,130,246,0.05)'
                }
                stroke="rgba(0,0,0,0.45)"
                strokeWidth={3 * invZ}
                strokeLinejoin="miter"
              />
              <path
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={1.5 * invZ}
                strokeDasharray={node.kind === 'group' ? `${6 * invZ} ${3 * invZ}` : undefined}
                strokeLinejoin="miter"
                opacity={isPrimary || idsToDraw.length > 1 ? 1 : 0.7}
              />
              {showScaleHandles && isPrimary && (
                <>
                  <line
                    x1={topW.x}
                    y1={topW.y}
                    x2={skewW.x}
                    y2={skewW.y}
                    stroke="#F59E0B"
                    strokeWidth={1.5 * invZ}
                  />
                  {[topW, rightW, botW, leftW].map((m, i) => (
                    <rect
                      key={`e_${i}`}
                      x={m.x - handleSize / 2}
                      y={m.y - handleSize / 2}
                      width={handleSize}
                      height={handleSize}
                      fill="#FCD34D"
                      stroke="#141517"
                      strokeWidth={1.5 * invZ}
                    />
                  ))}
                  <polygon
                    points={`${skewW.x},${skewW.y - 6 * invZ} ${skewW.x + 6 * invZ},${skewW.y} ${skewW.x},${skewW.y + 6 * invZ} ${skewW.x - 6 * invZ},${skewW.y}`}
                    fill="#F59E0B"
                    stroke="#141517"
                    strokeWidth={1.5 * invZ}
                  />
                </>
              )}
              {(isPrimary || idsToDraw.length === 1) &&
                worldCorners.map((c, idx) => (
                  <rect
                    key={idx}
                    x={c.x - handleSize / 2}
                    y={c.y - handleSize / 2}
                    width={handleSize}
                    height={handleSize}
                    fill="#FFFFFF"
                    stroke={stroke}
                    strokeWidth={1.25 * invZ}
                  />
                ))}
            </g>
          );
        })}
      </svg>
    );
  };

  return (
    <main className="flex-1 min-w-0 min-h-0 relative overflow-hidden checker-bg">
      <div
        ref={containerRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={`w-full h-full relative touch-none ${
          layerCount === 0
            ? ''
            : spacePressed
            ? 'cursor-grab active:cursor-grabbing'
            : tool === 'select'
            ? 'cursor-default'
            : tool === 'drawBone'
            ? 'cursor-crosshair'
            : 'cursor-pointer'
        }`}
      >
        {layerCount > 0 && (
          <div
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              width: bounds.width,
              height: bounds.height,
              transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              transformOrigin: '0 0',
              overflow: 'visible',
            }}
            className="pointer-events-none"
          >
            <div
              style={{
                width: bounds.width,
                height: bounds.height,
                boxShadow: `0 0 0 ${invZ}px rgba(255,255,255,0.2)`,
              }}
              className="absolute left-0 top-0"
            />

            {/* Onion Skin ghosts behind live character */}
            {onionPrevNodes && (
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: bounds.width,
                  height: bounds.height,
                  opacity: 0.28,
                  filter: 'sepia(1) hue-rotate(-52deg) saturate(4)',
                }}
              >
                {renderSubtree(onionPrevNodes, null, 'prev_')}
              </div>
            )}
            {onionNextNodes && (
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 0,
                  width: bounds.width,
                  height: bounds.height,
                  opacity: 0.26,
                  filter: 'sepia(1) hue-rotate(92deg) saturate(3.6)',
                }}
              >
                {renderSubtree(onionNextNodes, null, 'next_')}
              </div>
            )}

            {renderSubtree(nodes, null)}
            {renderSelectedBounds()}

            {(tool === 'drawBone' || tool === 'rotate') &&
              nodes.map((node) => {
                if (!isNodeEffectivelyVisible(node) || node.id === selectedId || !node.bone) {
                  return null;
                }
                return renderBoneWorld(node, false);
              })}

            {selectedNode && renderBoneWorld(selectedNode, true)}

            {/* Amber outline around the layer receiving an Alt+drag merge */}
            {mergeTargetId && (() => {
              const targetNode = nodes.find((n) => n.id === mergeTargetId);
              if (!targetNode) return null;
              const b = getNodeBoundsInParent(nodes, targetNode.id);
              if (!b) return null;
              const piv = getEffectivePivot(nodes, targetNode);
              const worldCorners = [
                { x: b.x, y: b.y },
                { x: b.x + b.width, y: b.y },
                { x: b.x + b.width, y: b.y + b.height },
                { x: b.x, y: b.y + b.height },
              ].map((pt) => {
                const afterSelf = applyNodeTransform(pt.x, pt.y, piv, targetNode);
                return parentLocalToWorld(nodes, targetNode.parentId, afterSelf.x, afterSelf.y);
              });
              const d = `M ${worldCorners[0].x} ${worldCorners[0].y} L ${worldCorners[1].x} ${worldCorners[1].y} L ${worldCorners[2].x} ${worldCorners[2].y} L ${worldCorners[3].x} ${worldCorners[3].y} Z`;
              return (
                <svg
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: 1,
                    height: 1,
                    overflow: 'visible',
                    pointerEvents: 'none',
                  }}
                >
                  <path
                    d={d}
                    fill="rgba(245,158,11,0.16)"
                    stroke="#F59E0B"
                    strokeWidth={2.5 * invZ}
                    strokeDasharray={`${6 * invZ} ${4 * invZ}`}
                  />
                </svg>
              );
            })()}
          </div>
        )}

        {/* Top-center floating badge when Alt-dragging to merge onto another layer */}
        {mergeTargetId && (() => {
          const targetNode = nodes.find((n) => n.id === mergeTargetId);
          if (!targetNode) return null;
          return (
            <div className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-md bg-[#453112] border border-[#F59E0B] text-[#FCD34D] text-[12px] font-medium shadow-lg">
              Thả để gộp ảnh vào &ldquo;{targetNode.name}&rdquo;
            </div>
          );
        })()}

        {/* Crisp screen-space marquee sweep box */}
        {marquee && (
          <div
            style={{
              position: 'absolute',
              left: marquee.x,
              top: marquee.y,
              width: marquee.w,
              height: marquee.h,
              border: '1.5px solid #3B82F6',
              backgroundColor: 'rgba(59,130,246,0.14)',
              pointerEvents: 'none',
            }}
          />
        )}
      </div>

      {/* Empty state */}
      {layerCount === 0 && (
        <div className="absolute inset-0 flex items-center justify-center p-6 pointer-events-none">
          <div className="pointer-events-auto bg-[#1B1D21]/95 border border-[#2F343D] rounded-lg p-6 max-w-sm w-full text-center space-y-4">
            <div className="space-y-1.5">
              <h1 className="text-[15px] font-semibold text-[#F0F2F5]">
                Thêm ảnh PNG nhân vật
              </h1>
              <p className="text-[12px] text-[#9BA1AC] leading-relaxed">
                Tất cả ảnh PNG sẽ được giữ nguyên kích thước gốc và xếp chồng khớp nhau tại tọa độ (0, 0).
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                className="w-full py-2.5 px-4 rounded-md bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[13px] font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <FolderOpen className="w-4 h-4" />
                <span>Chọn thư mục PNG từ máy</span>
              </button>
              <button
                type="button"
                onClick={() => addFilesInputRef.current?.click()}
                className="w-full py-2 px-4 rounded-md bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] text-[12px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <ImagePlus className="w-4 h-4" />
                <span>Chọn file PNG lẻ</span>
              </button>
              <button
                type="button"
                onClick={onOpenSlicer}
                className="w-full py-2 px-4 rounded-md bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 text-[#93C5FD] text-[12px] font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <Scissors className="w-4 h-4" />
                <span>Chỉnh ảnh / Tách khung</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean mode switcher */}
      {layerCount > 0 && (
        <div className="absolute top-3 left-3 bg-[#1B1D21]/95 border border-[#2A2D34] rounded-md p-0.5 flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => onChangeTool('select')}
            title="Bấm/kéo để dời · Kéo góc/cạnh để co giãn · Chấm vàng đỉnh để nghiêng · Quét vùng trống chọn nhiều · Space + kéo dời góc nhìn"
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              tool === 'select'
                ? 'bg-[#253147] text-[#93C5FD]'
                : 'text-[#9BA1AC] hover:text-white'
            }`}
          >
            <MousePointer2 className="w-3.5 h-3.5" />
            <span>Chọn / Di chuyển</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeTool('drawBone')}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              tool === 'drawBone'
                ? 'bg-[#453112] text-[#FCD34D]'
                : 'text-[#9BA1AC] hover:text-white'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            <span>Vẽ xương</span>
          </button>
          <button
            type="button"
            onClick={() => onChangeTool('rotate')}
            disabled={!selectedNode}
            title="Xoay layer hoặc cả Group đang chọn (nếu chưa vẽ xương sẽ xoay quanh tâm)"
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              tool === 'rotate'
                ? 'bg-[#253147] text-[#93C5FD]'
                : 'text-[#9BA1AC] hover:text-white'
            }`}
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>Xoay</span>
          </button>
          {selectedNode?.bone && (
            <button
              type="button"
              onClick={() => onDeleteBone(selectedNode.id)}
              title="Xóa xương của mục đang chọn (Delete)"
              className="flex items-center gap-1 px-2 py-1.5 rounded text-[12px] font-medium text-[#FCA5A5] hover:text-white hover:bg-[#7F1D1D]/70 border border-[#EF4444]/30 ml-0.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Xóa xương</span>
            </button>
          )}
        </div>
      )}

      {/* Bottom info & zoom bar */}
      {layerCount > 0 && (
        <>
          {tool === 'drawBone' ? (
            <div className="pointer-events-none absolute bottom-3 left-3 bg-[#1B1D21]/90 border border-[#2A2D34] rounded px-2.5 py-1 text-[11px] font-mono tabular-nums text-[#C5CBD6]">
              {selectedNode
                ? `Kéo từ tâm xoay → cần xoay cho ${selectedNode.kind === 'group' ? 'Group ' : ''}"${selectedNode.name}"${selectedNode.bone ? ' · Delete để xóa xương' : ''}`
                : 'Chọn một layer hoặc group để vẽ xương'}
            </div>
          ) : selectedIds.length > 1 ? (
            <div className="pointer-events-none absolute bottom-3 left-3 bg-[#1B1D21]/90 border border-[#2A2D34] rounded px-2.5 py-1 text-[11px] font-mono tabular-nums text-[#C5CBD6]">
              {`Đang chọn ${selectedIds.length} bộ phận · Kéo để di chuyển cùng lúc · Ctrl+G để gộp Group`}
            </div>
          ) : selectedNode ? (
            (() => {
              const editMedia = isEditingPerImage(selectedNode);
              const target: 'node' | 'media' = editMedia ? 'media' : 'node';
              const m = editMedia ? getActiveLayerMedia(selectedNode) : null;
              const curRot = m ? m.rotation : selectedNode.rotation;
              const curOx = m ? m.offsetX : selectedNode.offsetX ?? 0;
              const curOy = m ? m.offsetY : selectedNode.offsetY ?? 0;
              const curSx = m ? m.scaleX : selectedNode.scaleX ?? 1;
              const curSy = m ? m.scaleY : selectedNode.scaleY ?? 1;
              const curFlipX = m ? m.flipX : Boolean(selectedNode.flipX);
              const curFlipY = m ? m.flipY : Boolean(selectedNode.flipY);
              const sxPct = Math.round(curSx * 100);
              const syPct = Math.round(curSy * 100);
              const clampPct = (v: number) => Math.max(10, Math.min(350, Math.round(v)));

              return (
                <div className="absolute bottom-3 left-3 bg-[#1B1D21]/95 border border-[#2A2D34] rounded px-2.5 py-1 text-[11px] font-mono tabular-nums text-[#C5CBD6] flex items-center gap-1.5 flex-wrap max-w-[calc(100%-210px)]">
                  <span className="truncate max-w-[160px] text-[#E2E6ED]">
                    {selectedNode.kind === 'group' ? 'Group: ' : ''}
                    {selectedNode.name}
                    {m ? ` · #${m.slotNumber}` : ''}
                  </span>
                  <span className="text-[#4B5563]">·</span>
                  <label
                    title={editMedia ? 'Góc xoay riêng của ảnh này (°)' : 'Góc xoay (°)'}
                    className="flex items-center bg-[#111316] border border-[#2E323B] rounded px-1 py-0.5 text-[#C5CBD6] focus-within:border-[#3B82F6]"
                  >
                    <input
                      type="number"
                      step={1}
                      value={Math.round(curRot * 10) / 10}
                      onFocus={() => onBeginInteraction()}
                      onBlur={() => onEndInteraction(true)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          onUpdateRotation(selectedNode.id, Math.max(-360, Math.min(360, val)), target);
                        }
                      }}
                      className="w-10 bg-transparent text-right text-[#F0F2F5] focus:outline-none"
                    />
                    <span className="text-[#7D8594] ml-0.5">°</span>
                  </label>
                  {(curOx !== 0 || curOy !== 0) && (
                    <>
                      <span className="text-[#4B5563]">·</span>
                      <span className="text-[#9BA1AC]">
                        Δ({Math.round(curOx)}, {Math.round(curOy)})
                      </span>
                    </>
                  )}
                  <span className="text-[#4B5563]">·</span>
                  <div
                    title={
                      editMedia
                        ? 'Nhập kích thước % ngang × dọc riêng cho ảnh số này'
                        : 'Nhập kích thước % ngang × dọc'
                    }
                    className="flex items-center gap-0.5 bg-[#111316] border border-[#2E323B] rounded px-1 py-0.5 focus-within:border-[#3B82F6]"
                  >
                    <input
                      type="number"
                      min={10}
                      max={350}
                      step={1}
                      value={sxPct}
                      onFocus={() => onBeginInteraction()}
                      onBlur={() => onEndInteraction(true)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val > 0) {
                          onUpdateScale(selectedNode.id, clampPct(val) / 100, curSy, target);
                        }
                      }}
                      className="w-9 bg-transparent text-right text-[#F0F2F5] focus:outline-none"
                    />
                    <span className="text-[#6B7280]">×</span>
                    <input
                      type="number"
                      min={10}
                      max={350}
                      step={1}
                      value={syPct}
                      onFocus={() => onBeginInteraction()}
                      onBlur={() => onEndInteraction(true)}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val > 0) {
                          onUpdateScale(selectedNode.id, curSx, clampPct(val) / 100, target);
                        }
                      }}
                      className="w-9 bg-transparent text-right text-[#F0F2F5] focus:outline-none"
                    />
                    <span className="text-[#7D8594]">%</span>
                  </div>
                  <span className="text-[#4B5563]">·</span>
                  <button
                    type="button"
                    onClick={() => onToggleFlip(selectedNode.id, 'x', target)}
                    title={editMedia ? 'Lật ngang riêng ảnh này' : 'Lật ngang (đối xứng trái - phải)'}
                    className={`p-1 rounded border transition-colors cursor-pointer ${
                      curFlipX
                        ? 'bg-[#253147] border-[#3B82F6] text-[#93C5FD]'
                        : 'bg-[#23262D] border-[#323640] text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    <FlipHorizontal2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleFlip(selectedNode.id, 'y', target)}
                    title={editMedia ? 'Lật dọc riêng ảnh này' : 'Lật dọc (đối xứng trên - dưới)'}
                    className={`p-1 rounded border transition-colors cursor-pointer ${
                      curFlipY
                        ? 'bg-[#253147] border-[#3B82F6] text-[#93C5FD]'
                        : 'bg-[#23262D] border-[#323640] text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    <FlipVertical2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })()
          ) : (
            <div className="pointer-events-none absolute bottom-3 left-3 bg-[#1B1D21]/90 border border-[#2A2D34] rounded px-2.5 py-1 text-[11px] font-mono tabular-nums text-[#C5CBD6]">
              Bấm/kéo bộ phận để di chuyển · Quét vùng trống để chọn nhiều · Space + kéo để dời góc nhìn
            </div>
          )}

          <div className="absolute bottom-3 right-3 bg-[#1B1D21]/95 border border-[#2A2D34] rounded flex items-center gap-0.5 p-0.5 text-[11px] font-mono tabular-nums text-[#C5CBD6]">
            <button
              type="button"
              onClick={() => zoomStep(1 / 1.25)}
              title="Thu nhỏ góc nhìn"
              className="p-1.5 hover:bg-[#2A2D34] hover:text-white rounded cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleReset100}
              title="Xem đúng tỉ lệ 100% pixel gốc"
              className="px-2 py-1 hover:bg-[#2A2D34] hover:text-white rounded min-w-[52px] text-center cursor-pointer"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => zoomStep(1.25)}
              title="Phóng to góc nhìn"
              className="p-1.5 hover:bg-[#2A2D34] hover:text-white rounded cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleFitView}
              title="Căn góc nhìn vừa màn hình"
              className="p-1.5 hover:bg-[#2A2D34] hover:text-white rounded cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </>
      )}

      <input
        ref={folderInputRef}
        type="file"
        accept="image/png,.png"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onTriggerSelectFolder(e.target.files);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={addFilesInputRef}
        type="file"
        accept="image/png,.png"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onTriggerAddPngFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />
    </main>
  );
};
