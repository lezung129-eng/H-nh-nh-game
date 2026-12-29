import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brush,
  Check,
  CheckSquare,
  Crop,
  Download,
  Eraser,
  Images,
  Layers,
  Loader2,
  Maximize2,
  MousePointer2,
  PlusSquare,
  Redo2,
  Save,
  Scan,
  Scissors,
  Square,
  Trash2,
  Undo2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { SceneNode, SpriteVariantCategory } from '../types/layer';
import type { PixelRect } from '../utils/bounds';
import {
  buildZipBlob,
  computeCanvasTightBounds,
  detectSpriteRegions,
  eraseColorRegion,
  ErasePatch,
  ExtractedSprite,
  extractRegionToPng,
  renderRegionToCanvas,
  RgbColor,
  sampleBorderBgColor,
  SliceBox,
  stampEraserSegment,
} from '../utils/sheetSlicer';
import { canvasToBlob, sanitizeFileName, triggerBlobDownload } from '../utils/exportRenderer';

export type ImageEditorTool = 'select' | 'draw' | 'crop' | 'erase' | 'brush';

export interface ImageEditTarget {
  layerId: string;
  variantId: string; // 'default' for base image
  name: string;
  src: string;
  width: number;
  height: number;
  contentBounds?: PixelRect;
}

export interface ImageEditSaveResult {
  blob: Blob;
  width: number;
  height: number;
  cropX: number;
  cropY: number;
  contentBounds: PixelRect;
  cutoutSourceBlob?: Blob;
  cutoutSourceBounds?: PixelRect;
}

interface SheetSlicerModalProps {
  open: boolean;
  onClose: () => void;
  existingLayers: SceneNode[];
  editTarget?: ImageEditTarget | null;
  initialTool?: ImageEditorTool;
  onSaveEditedLayer?: (target: ImageEditTarget, result: ImageEditSaveResult) => void;
  onExtractCropLayer?: (target: ImageEditTarget | null, result: ImageEditSaveResult) => void;
  onImportAsLayers: (sprites: ExtractedSprite[]) => void;
  onImportAsVariants: (
    layerId: string,
    sprites: ExtractedSprite[],
    category: SpriteVariantCategory
  ) => void;
  onNotice: (msg: string) => void;
}

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FullCanvasSnapshot {
  imageData: ImageData;
  w: number;
  h: number;
  cropOffsetX: number;
  cropOffsetY: number;
  cropRect: CropRect;
  boxes: SliceBox[];
  activeBoxId: string | null;
}

type HistoryEntry =
  | { kind: 'boxes'; boxes: SliceBox[]; activeBoxId: string | null }
  | { kind: 'erase'; patch: ErasePatch }
  | { kind: 'crop'; snapshot: FullCanvasSnapshot };

interface DragState {
  kind: 'pan' | 'move' | 'resize' | 'draw' | 'brush' | 'cropMove' | 'cropResize' | 'cropDraw';
  startClientX: number;
  startClientY: number;
  startPanX: number;
  startPanY: number;
  boxId?: string;
  handle?: ResizeHandle;
  origBox?: SliceBox;
  origCrop?: CropRect;
  didChange?: boolean;
  startSnapshot?: { boxes: SliceBox[]; activeBoxId: string | null };
  startImgX?: number;
  startImgY?: number;
  lastImgX?: number;
  lastImgY?: number;
  brushBackup?: HTMLCanvasElement;
  brushMinX?: number;
  brushMinY?: number;
  brushMaxX?: number;
  brushMaxY?: number;
  brushRadius?: number;
}

const STANDARD_DETECT_TOL = 32;
const STANDARD_MERGE_GAP = 12;
const STANDARD_MIN_SIZE = 20;
const STANDARD_ERASE_TOL = 34;

const BRUSH_PRESETS = [8, 20, 40, 72];

const CATEGORY_OPTIONS: Array<{ value: SpriteVariantCategory; label: string }> = [
  { value: 'idle', label: 'Đứng thở' },
  { value: 'walk', label: 'Đi' },
  { value: 'attack', label: 'Đánh' },
  { value: 'other', label: 'Khác' },
];

function cloneBoxes(list: SliceBox[]): SliceBox[] {
  return list.map((b) => ({ ...b }));
}

function clampCrop(r: CropRect, maxW: number, maxH: number): CropRect {
  const x = Math.max(0, Math.min(maxW - 1, Math.round(r.x)));
  const y = Math.max(0, Math.min(maxH - 1, Math.round(r.y)));
  const w = Math.max(1, Math.min(maxW - x, Math.round(r.w)));
  const h = Math.max(1, Math.min(maxH - y, Math.round(r.h)));
  return { x, y, w, h };
}

export const SheetSlicerModal: React.FC<SheetSlicerModalProps> = ({
  open,
  onClose,
  existingLayers,
  editTarget = null,
  initialTool,
  onSaveEditedLayer,
  onExtractCropLayer,
  onImportAsLayers,
  onImportAsVariants,
  onNotice,
}) => {
  const [sheetSize, setSheetSize] = useState<{ w: number; h: number } | null>(null);
  const [sheetName, setSheetName] = useState<string>('sheet');
  const [boxes, setBoxes] = useState<SliceBox[]>([]);
  const [activeBoxId, setActiveBoxId] = useState<string | null>(null);
  const [tool, setTool] = useState<ImageEditorTool>('select');
  const [bgColor, setBgColor] = useState<RgbColor>({ r: 255, g: 255, b: 255 });
  const [eraseTol, setEraseTol] = useState<number>(STANDARD_ERASE_TOL);
  const [brushSize, setBrushSize] = useState<number>(24);
  const [cropRect, setCropRect] = useState<CropRect>({ x: 0, y: 0, w: 1, h: 1 });
  const [lockSquare, setLockSquare] = useState(false);
  const [removeCutFromSource, setRemoveCutFromSource] = useState(true);
  const [workVersion, setWorkVersion] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);
  const [dirtyPixels, setDirtyPixels] = useState(false);
  const [brushCursor, setBrushCursor] = useState<{ x: number; y: number } | null>(null);

  // Import target for Variants mode
  const [targetLayerId, setTargetLayerId] = useState<string>('');
  const [variantCategory, setVariantCategory] = useState<SpriteVariantCategory>('other');
  const [showVariantTarget, setShowVariantTarget] = useState(false);

  // Viewport pan/zoom
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [draftRect, setDraftRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [busyAction, setBusyAction] = useState<
    'save' | 'layers' | 'variants' | 'zip' | 'extractCrop' | null
  >(null);
  const [dragHover, setDragHover] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement>(null);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const historyRef = useRef<HistoryEntry[]>([]);
  const redoRef = useRef<HistoryEntry[]>([]);
  const boxesRef = useRef<SliceBox[]>(boxes);
  const activeBoxIdRef = useRef<string | null>(activeBoxId);
  const cropRectRef = useRef<CropRect>(cropRect);
  const cropOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const previewCropRef = useRef<{ ox: number; oy: number; scaleX: number; scaleY: number } | null>(null);

  boxesRef.current = boxes;
  activeBoxIdRef.current = activeBoxId;
  cropRectRef.current = cropRect;

  useEffect(() => {
    if (existingLayers.length > 0 && !existingLayers.some((l) => l.id === targetLayerId)) {
      setTargetLayerId(existingLayers[0].id);
    }
  }, [existingLayers, targetLayerId]);

  const resetHistory = useCallback(() => {
    historyRef.current = [];
    redoRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
  }, []);

  const pushHistory = useCallback((entry: HistoryEntry) => {
    historyRef.current = [...historyRef.current.slice(-49), entry];
    redoRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
  }, []);

  const pushBoxHistory = useCallback(
    (prevBoxes: SliceBox[], prevActiveId: string | null) => {
      pushHistory({
        kind: 'boxes',
        boxes: cloneBoxes(prevBoxes),
        activeBoxId: prevActiveId,
      });
    },
    [pushHistory]
  );

  const fitSheetToStage = useCallback((w: number, h: number) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 56;
    const scale = Math.min(
      (Math.max(120, rect.width) - pad) / Math.max(1, w),
      (Math.max(120, rect.height) - pad) / Math.max(1, h),
      3
    );
    const z = Math.max(0.08, scale);
    setZoom(z);
    setPan({
      x: Math.round((rect.width - w * z) / 2),
      y: Math.round((rect.height - h * z) / 2),
    });
  }, []);

  const swapHistoryEntry = useCallback((entry: HistoryEntry): HistoryEntry | null => {
    if (entry.kind === 'boxes') {
      const inverse: HistoryEntry = {
        kind: 'boxes',
        boxes: cloneBoxes(boxesRef.current),
        activeBoxId: activeBoxIdRef.current,
      };
      setBoxes(entry.boxes);
      setActiveBoxId(entry.activeBoxId);
      return inverse;
    }
    if (entry.kind === 'erase' && workCanvasRef.current) {
      const ctx = workCanvasRef.current.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        const { x, y, imageData } = entry.patch;
        const inversePatch: ErasePatch = {
          x,
          y,
          imageData: ctx.getImageData(x, y, imageData.width, imageData.height),
        };
        ctx.putImageData(imageData, x, y);
        setWorkVersion((v) => v + 1);
        setDirtyPixels(true);
        return { kind: 'erase', patch: inversePatch };
      }
    }
    if (entry.kind === 'crop' && workCanvasRef.current) {
      const wc = workCanvasRef.current;
      const curCtx = wc.getContext('2d', { willReadFrequently: true });
      if (curCtx) {
        const inverseSnap: FullCanvasSnapshot = {
          imageData: curCtx.getImageData(0, 0, wc.width, wc.height),
          w: wc.width,
          h: wc.height,
          cropOffsetX: cropOffsetRef.current.x,
          cropOffsetY: cropOffsetRef.current.y,
          cropRect: { ...cropRectRef.current },
          boxes: cloneBoxes(boxesRef.current),
          activeBoxId: activeBoxIdRef.current,
        };
        const snap = entry.snapshot;
        wc.width = snap.w;
        wc.height = snap.h;
        wc.getContext('2d', { willReadFrequently: true })!.putImageData(snap.imageData, 0, 0);
        cropOffsetRef.current = { x: snap.cropOffsetX, y: snap.cropOffsetY };
        setSheetSize({ w: snap.w, h: snap.h });
        setCropRect(snap.cropRect);
        setBoxes(snap.boxes);
        setActiveBoxId(snap.activeBoxId);
        setWorkVersion((v) => v + 1);
        setDirtyPixels(true);
        window.requestAnimationFrame(() => fitSheetToStage(snap.w, snap.h));
        return { kind: 'crop', snapshot: inverseSnap };
      }
    }
    return null;
  }, [fitSheetToStage]);

  const handleUndo = useCallback(() => {
    const entry = historyRef.current.pop();
    if (!entry) return;
    const inverse = swapHistoryEntry(entry);
    if (inverse) {
      redoRef.current = [...redoRef.current.slice(-49), inverse];
    }
    setCanUndo(historyRef.current.length > 0);
    setCanRedo(redoRef.current.length > 0);
  }, [swapHistoryEntry]);

  const handleRedo = useCallback(() => {
    const entry = redoRef.current.pop();
    if (!entry) return;
    const inverse = swapHistoryEntry(entry);
    if (inverse) {
      historyRef.current = [...historyRef.current.slice(-49), inverse];
    }
    setCanUndo(historyRef.current.length > 0);
    setCanRedo(redoRef.current.length > 0);
  }, [swapHistoryEntry]);

  const loadImageElement = useCallback(
    (img: HTMLImageElement, name: string, isLayerEdit: boolean, preferredTool?: ImageEditorTool) => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;

      const wc = document.createElement('canvas');
      wc.width = w;
      wc.height = h;
      wc.getContext('2d', { willReadFrequently: true })!.drawImage(img, 0, 0);
      workCanvasRef.current = wc;
      cropOffsetRef.current = { x: 0, y: 0 };

      const detectedBg = sampleBorderBgColor(img);
      const tight = computeCanvasTightBounds(wc);
      setBgColor(detectedBg);
      setSheetSize({ w, h });
      setSheetName(name);
      setCropRect(
        clampCrop(
          { x: tight.x, y: tight.y, w: tight.width, h: tight.height },
          w,
          h
        )
      );
      setLockSquare(false);
      setDirtyPixels(false);
      setShowVariantTarget(false);
      resetHistory();
      setWorkVersion((v) => v + 1);

      if (isLayerEdit) {
        setBoxes([]);
        setActiveBoxId(null);
        setTool(preferredTool ?? 'brush');
        window.requestAnimationFrame(() => fitSheetToStage(w, h));
      } else {
        const found = detectSpriteRegions(img, {
          bgColor: detectedBg,
          tolerance: STANDARD_DETECT_TOL,
          mergeGap: STANDARD_MERGE_GAP,
          minSize: STANDARD_MIN_SIZE,
          suppressGridLines: true,
        });
        setBoxes(found);
        setActiveBoxId(found[0]?.id ?? null);
        setTool(preferredTool ?? 'select');
        window.requestAnimationFrame(() => fitSheetToStage(w, h));
        if (found.length > 0) {
          onNotice(`Đã tự tìm ${found.length} khung. Có thể cắt, xóa màu, cục tẩy hoặc Ctrl+Z.`);
        } else {
          onNotice('Kéo "Vẽ khung" để khoanh tách, hoặc dùng Cắt ảnh / Xóa màu / Cục tẩy.');
        }
      }
    },
    [fitSheetToStage, onNotice, resetHistory]
  );

  // Auto-load target layer image whenever opened in layer-edit mode
  useEffect(() => {
    if (!open) return;
    if (!editTarget) {
      if (initialTool) setTool(initialTool);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      loadImageElement(img, editTarget.name, true, initialTool ?? 'brush');
    };
    img.onerror = () => {
      if (!cancelled) onNotice('Không đọc được ảnh của layer này.');
    };
    img.src = editTarget.src;
    return () => {
      cancelled = true;
    };
  }, [open, editTarget, initialTool, loadImageElement, onNotice]);

  const loadSheetFile = useCallback(
    (file: File) => {
      if (!file.type.startsWith('image/')) {
        onNotice('Vui lòng chọn file ảnh (PNG, JPG hoặc WebP).');
        return;
      }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        loadImageElement(img, file.name.replace(/\.[^.]+$/, ''), Boolean(editTarget), initialTool);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        onNotice('Không đọc được file ảnh này.');
      };
      img.src = url;
    },
    [editTarget, initialTool, loadImageElement, onNotice]
  );

  // Sync live working canvas pixels into the displayed canvas
  useEffect(() => {
    const src = workCanvasRef.current;
    const dst = displayCanvasRef.current;
    if (!src || !dst || !sheetSize) return;
    if (dst.width !== src.width || dst.height !== src.height) {
      dst.width = src.width;
      dst.height = src.height;
    }
    const ctx = dst.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, dst.width, dst.height);
    ctx.drawImage(src, 0, 0);
  }, [sheetSize, workVersion]);

  const activeBox = useMemo(
    () => boxes.find((b) => b.id === activeBoxId) ?? null,
    [boxes, activeBoxId]
  );

  const selectedBoxes = useMemo(() => boxes.filter((b) => b.selected), [boxes]);

  const extractOpts = useMemo(
    () => ({
      bgColor,
      bgMode: (editTarget ? 'none' : 'boxEdge') as 'boxEdge' | 'none',
      tolerance: STANDARD_DETECT_TOL,
      defringe: !editTarget,
      trimToContent: true,
      padding: 4,
    }),
    [bgColor, editTarget]
  );

  const activeEdgeTol = activeBox?.edgeTol ?? STANDARD_DETECT_TOL;

  // Live transparent preview of the active box
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    const wc = workCanvasRef.current;
    if (!canvas || !wc || !activeBox) return;

    const previewOpts = {
      ...extractOpts,
      tolerance: activeEdgeTol,
      trimToContent: false,
    };
    const { canvas: rendered } = renderRegionToCanvas(wc, activeBox, previewOpts);
    canvas.width = rendered.width;
    canvas.height = rendered.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(rendered, 0, 0);
    previewCropRef.current = {
      ox: Math.max(0, Math.round(activeBox.x)),
      oy: Math.max(0, Math.round(activeBox.y)),
      scaleX: rendered.width,
      scaleY: rendered.height,
    };
  }, [activeBox, activeEdgeTol, extractOpts, workVersion]);

  const eraseAtImagePoint = useCallback(
    (imgX: number, imgY: number) => {
      const wc = workCanvasRef.current;
      if (!wc) return;
      const tol = Math.max(8, Math.min(95, tool === 'erase' ? eraseTol : activeEdgeTol || eraseTol));
      const patch = eraseColorRegion(wc, imgX, imgY, tol);
      if (patch) {
        pushHistory({ kind: 'erase', patch });
        setWorkVersion((v) => v + 1);
        setDirtyPixels(true);
      }
    },
    [activeEdgeTol, eraseTol, pushHistory, tool]
  );

  const handleAutoDetectBoxes = useCallback(() => {
    const wc = workCanvasRef.current;
    if (!wc) return;
    pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
    const found = detectSpriteRegions(wc, {
      bgColor,
      tolerance: STANDARD_DETECT_TOL,
      mergeGap: STANDARD_MERGE_GAP,
      minSize: STANDARD_MIN_SIZE,
      suppressGridLines: true,
    });
    setBoxes(found);
    setActiveBoxId(found[0]?.id ?? null);
    setTool('select');
    onNotice(
      found.length > 0
        ? `Đã tự tìm ${found.length} khung.`
        : 'Chưa thấy khung rõ — kéo "Vẽ khung" để tự khoanh.'
    );
  }, [bgColor, onNotice, pushBoxHistory]);

  // Apply crop destructively inside editor (100% undoable with Ctrl+Z!)
  const handleApplyCropInEditor = useCallback(() => {
    const wc = workCanvasRef.current;
    if (!wc || !sheetSize) return;
    const r = clampCrop(cropRectRef.current, wc.width, wc.height);
    if (r.w === wc.width && r.h === wc.height && r.x === 0 && r.y === 0) {
      onNotice('Vùng cắt đang trùng toàn bộ ảnh.');
      return;
    }

    const curCtx = wc.getContext('2d', { willReadFrequently: true })!;
    pushHistory({
      kind: 'crop',
      snapshot: {
        imageData: curCtx.getImageData(0, 0, wc.width, wc.height),
        w: wc.width,
        h: wc.height,
        cropOffsetX: cropOffsetRef.current.x,
        cropOffsetY: cropOffsetRef.current.y,
        cropRect: { ...r },
        boxes: cloneBoxes(boxesRef.current),
        activeBoxId: activeBoxIdRef.current,
      },
    });

    const out = document.createElement('canvas');
    out.width = r.w;
    out.height = r.h;
    out.getContext('2d', { willReadFrequently: true })!.drawImage(
      wc,
      r.x,
      r.y,
      r.w,
      r.h,
      0,
      0,
      r.w,
      r.h
    );

    wc.width = r.w;
    wc.height = r.h;
    wc.getContext('2d', { willReadFrequently: true })!.drawImage(out, 0, 0);

    cropOffsetRef.current = {
      x: cropOffsetRef.current.x + r.x,
      y: cropOffsetRef.current.y + r.y,
    };

    // Shift & clip any existing slice boxes to the new cropped coordinate frame
    setBoxes((prev) =>
      prev
        .map((b) => {
          const x1 = Math.max(0, b.x - r.x);
          const y1 = Math.max(0, b.y - r.y);
          const x2 = Math.min(r.w, b.x + b.w - r.x);
          const y2 = Math.min(r.h, b.y + b.h - r.y);
          if (x2 - x1 < 4 || y2 - y1 < 4) return null;
          return { ...b, x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
        })
        .filter((b): b is SliceBox => b !== null)
    );
    setSheetSize({ w: r.w, h: r.h });
    setCropRect({ x: 0, y: 0, w: r.w, h: r.h });
    setDirtyPixels(true);
    setWorkVersion((v) => v + 1);
    window.requestAnimationFrame(() => fitSheetToStage(r.w, r.h));
    onNotice(`Đã cắt gọn ảnh còn ${r.w}×${r.h}px (Ctrl+Z để hoàn tác).`);
  }, [fitSheetToStage, onNotice, pushHistory, sheetSize]);

  // Extract crop region directly as a brand-new standalone layer
  const handleExtractCropToLayer = useCallback(async () => {
    const wc = workCanvasRef.current;
    if (!wc || !sheetSize || !onExtractCropLayer || busyAction) return;
    const r = clampCrop(cropRectRef.current, wc.width, wc.height);
    if (r.w < 1 || r.h < 1) return;
    setBusyAction('extractCrop');
    try {
      const cutCanvas = document.createElement('canvas');
      cutCanvas.width = r.w;
      cutCanvas.height = r.h;
      cutCanvas.getContext('2d', { willReadFrequently: true })!.drawImage(
        wc,
        r.x,
        r.y,
        r.w,
        r.h,
        0,
        0,
        r.w,
        r.h
      );
      const blob = await canvasToBlob(cutCanvas);
      const contentBounds = computeCanvasTightBounds(cutCanvas);

      let cutoutSourceBlob: Blob | undefined;
      let cutoutSourceBounds: PixelRect | undefined;
      if (removeCutFromSource && editTarget) {
        const curCtx = wc.getContext('2d', { willReadFrequently: true })!;
        pushHistory({
          kind: 'crop',
          snapshot: {
            imageData: curCtx.getImageData(0, 0, wc.width, wc.height),
            w: wc.width,
            h: wc.height,
            cropOffsetX: cropOffsetRef.current.x,
            cropOffsetY: cropOffsetRef.current.y,
            cropRect: { ...r },
            boxes: cloneBoxes(boxesRef.current),
            activeBoxId: activeBoxIdRef.current,
          },
        });
        curCtx.clearRect(r.x, r.y, r.w, r.h);
        cutoutSourceBlob = await canvasToBlob(wc);
        cutoutSourceBounds = computeCanvasTightBounds(wc);
        setWorkVersion((v) => v + 1);
      }

      onExtractCropLayer(editTarget, {
        blob,
        width: r.w,
        height: r.h,
        cropX: cropOffsetRef.current.x + r.x,
        cropY: cropOffsetRef.current.y + r.y,
        contentBounds,
        cutoutSourceBlob,
        cutoutSourceBounds,
      });
      if (!removeCutFromSource || !editTarget) {
        onClose();
      } else {
        onNotice('Đã tách vùng cắt thành layer mới và xóa khỏi ảnh gốc.');
      }
    } catch {
      onNotice('Không tách được vùng cắt — vui lòng thử lại.');
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, editTarget, onClose, onExtractCropLayer, onNotice, pushHistory, removeCutFromSource, sheetSize]);

  // Save current edited canvas back into the existing layer/variant (preserving rig position!)
  const handleSaveToLayer = useCallback(async () => {
    const wc = workCanvasRef.current;
    if (!wc || !editTarget || !onSaveEditedLayer || busyAction) return;
    setBusyAction('save');
    try {
      const blob = await canvasToBlob(wc);
      const contentBounds = computeCanvasTightBounds(wc);
      onSaveEditedLayer(editTarget, {
        blob,
        width: wc.width,
        height: wc.height,
        cropX: cropOffsetRef.current.x,
        cropY: cropOffsetRef.current.y,
        contentBounds,
      });
      onClose();
    } catch {
      onNotice('Không lưu được ảnh — vui lòng thử lại.');
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, editTarget, onClose, onNotice, onSaveEditedLayer]);

  const handleFitTightCrop = useCallback(() => {
    const wc = workCanvasRef.current;
    if (!wc) return;
    const tight = computeCanvasTightBounds(wc);
    setCropRect(clampCrop({ x: tight.x, y: tight.y, w: tight.width, h: tight.height }, wc.width, wc.height));
  }, []);

  // Keyboard shortcuts scoped to this modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      const lower = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && ((lower === 'z' && e.shiftKey) || (lower === 'y' && !e.shiftKey))) {
        if (!typing) {
          e.preventDefault();
          e.stopPropagation();
          handleRedo();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && lower === 'z' && !e.shiftKey) {
        if (!typing) {
          e.preventDefault();
          e.stopPropagation();
          handleUndo();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && lower === 's' && editTarget) {
        e.preventDefault();
        e.stopPropagation();
        handleSaveToLayer();
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (tool !== 'select' && !editTarget) {
          setTool('select');
        } else if (!busyAction) {
          onClose();
        }
        return;
      }

      if (typing) return;

      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        setSpacePressed(true);
      } else if (e.key === '[' && tool === 'brush') {
        setBrushSize((s) => Math.max(4, s - 4));
      } else if (e.key === ']' && tool === 'brush') {
        setBrushSize((s) => Math.min(140, s + 4));
      } else if ((e.ctrlKey || e.metaKey) && lower === 'a') {
        if (boxesRef.current.length > 0 && tool !== 'crop') {
          e.preventDefault();
          e.stopPropagation();
          pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
          setBoxes((prev) => prev.map((b) => ({ ...b, selected: true })));
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (activeBoxIdRef.current && (tool === 'select' || tool === 'draw')) {
          e.preventDefault();
          e.stopPropagation();
          pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
          const delId = activeBoxIdRef.current;
          setBoxes((prev) => prev.filter((b) => b.id !== delId));
          setActiveBoxId(null);
        }
      } else if (!e.ctrlKey && !e.metaKey) {
        if (lower === 'v') setTool('select');
        else if (lower === 'r') setTool('draw');
        else if (lower === 'c') setTool('crop');
        else if (lower === 'e') setTool('erase');
        else if (lower === 'b') setTool('brush');
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePressed(false);
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [open, tool, busyAction, editTarget, handleUndo, handleRedo, handleSaveToLayer, onClose, pushBoxHistory]);

  const clientToImg = useCallback(
    (clientX: number, clientY: number) => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    },
    [pan.x, pan.y, zoom]
  );

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!sheetSize) return;
    e.preventDefault();
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
    const nextZoom = Math.max(0.05, Math.min(16, zoom * factor));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: mx - (mx - pan.x) * ratio,
      y: my - (my - pan.y) * ratio,
    });
  };

  const beginBrushStroke = (
    pointerId: number,
    pt: { x: number; y: number },
    clientX: number,
    clientY: number
  ) => {
    const wc = workCanvasRef.current;
    if (!wc) return;
    const backup = document.createElement('canvas');
    backup.width = wc.width;
    backup.height = wc.height;
    backup.getContext('2d')!.drawImage(wc, 0, 0);

    const radius = Math.max(2, brushSize / 2);
    const ctx = wc.getContext('2d', { willReadFrequently: true })!;
    stampEraserSegment(ctx, pt.x, pt.y, pt.x, pt.y, radius);
    setWorkVersion((v) => v + 1);
    setDirtyPixels(true);

    try {
      stageRef.current?.setPointerCapture(pointerId);
    } catch {
      // ignore
    }
    dragRef.current = {
      kind: 'brush',
      startClientX: clientX,
      startClientY: clientY,
      startPanX: pan.x,
      startPanY: pan.y,
      lastImgX: pt.x,
      lastImgY: pt.y,
      brushBackup: backup,
      brushRadius: radius,
      brushMinX: pt.x - radius - 2,
      brushMinY: pt.y - radius - 2,
      brushMaxX: pt.x + radius + 2,
      brushMaxY: pt.y + radius + 2,
    };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!sheetSize || (e.button !== 0 && e.button !== 1)) return;
    const pt = clientToImg(e.clientX, e.clientY);

    if (spacePressed || e.button === 1) {
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        kind: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
      };
      return;
    }

    if (tool === 'erase') {
      eraseAtImagePoint(pt.x, pt.y);
      return;
    }

    if (tool === 'brush') {
      beginBrushStroke(e.pointerId, pt, e.clientX, e.clientY);
      return;
    }

    if (tool === 'crop') {
      e.currentTarget.setPointerCapture(e.pointerId);
      const sx = Math.max(0, Math.min(sheetSize.w, pt.x));
      const sy = Math.max(0, Math.min(sheetSize.h, pt.y));
      dragRef.current = {
        kind: 'cropDraw',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
        startImgX: sx,
        startImgY: sy,
        origCrop: { ...cropRect },
      };
      return;
    }

    if (tool === 'draw') {
      e.currentTarget.setPointerCapture(e.pointerId);
      const sx = Math.max(0, Math.min(sheetSize.w, pt.x));
      const sy = Math.max(0, Math.min(sheetSize.h, pt.y));
      dragRef.current = {
        kind: 'draw',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
        startImgX: sx,
        startImgY: sy,
      };
      setDraftRect({ x: sx, y: sy, w: 0, h: 0 });
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: 'pan',
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
    };
  };

  const handleCropPointerDown = (e: React.PointerEvent, handle?: ResizeHandle) => {
    if (!sheetSize || e.button !== 0 || spacePressed || tool !== 'crop') return;
    e.stopPropagation();
    stageRef.current?.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: handle ? 'cropResize' : 'cropMove',
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
      handle,
      origCrop: { ...cropRect },
    };
  };

  const handleBoxPointerDown = (e: React.PointerEvent, box: SliceBox, handle?: ResizeHandle) => {
    if (!sheetSize || e.button !== 0 || spacePressed) return;
    if (tool === 'erase') {
      e.stopPropagation();
      const pt = clientToImg(e.clientX, e.clientY);
      eraseAtImagePoint(pt.x, pt.y);
      return;
    }
    if (tool === 'brush') {
      e.stopPropagation();
      const pt = clientToImg(e.clientX, e.clientY);
      beginBrushStroke(e.pointerId, pt, e.clientX, e.clientY);
      return;
    }
    if (tool !== 'select') return;
    e.stopPropagation();
    setActiveBoxId(box.id);
    stageRef.current?.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind: handle ? 'resize' : 'move',
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
      boxId: box.id,
      handle,
      origBox: { ...box },
      didChange: false,
      startSnapshot: { boxes: cloneBoxes(boxesRef.current), activeBoxId: activeBoxIdRef.current },
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (rect && tool === 'brush') {
      setBrushCursor({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    }

    const drag = dragRef.current;
    if (!drag || !sheetSize) return;

    if (drag.kind === 'pan') {
      setPan({
        x: drag.startPanX + (e.clientX - drag.startClientX),
        y: drag.startPanY + (e.clientY - drag.startClientY),
      });
      return;
    }

    if (drag.kind === 'brush' && workCanvasRef.current && drag.brushRadius !== undefined) {
      const pt = clientToImg(e.clientX, e.clientY);
      const lx = drag.lastImgX ?? pt.x;
      const ly = drag.lastImgY ?? pt.y;
      const r = drag.brushRadius;
      const ctx = workCanvasRef.current.getContext('2d', { willReadFrequently: true })!;
      stampEraserSegment(ctx, lx, ly, pt.x, pt.y, r);
      drag.lastImgX = pt.x;
      drag.lastImgY = pt.y;
      drag.brushMinX = Math.min(drag.brushMinX ?? pt.x, pt.x - r - 2);
      drag.brushMinY = Math.min(drag.brushMinY ?? pt.y, pt.y - r - 2);
      drag.brushMaxX = Math.max(drag.brushMaxX ?? pt.x, pt.x + r + 2);
      drag.brushMaxY = Math.max(drag.brushMaxY ?? pt.y, pt.y + r + 2);
      setWorkVersion((v) => v + 1);
      return;
    }

    if (drag.kind === 'cropDraw' && drag.startImgX !== undefined && drag.startImgY !== undefined) {
      const pt = clientToImg(e.clientX, e.clientY);
      const cx = Math.max(0, Math.min(sheetSize.w, pt.x));
      const cy = Math.max(0, Math.min(sheetSize.h, pt.y));
      let w = Math.abs(cx - drag.startImgX);
      let h = Math.abs(cy - drag.startImgY);
      if (w < 3 && h < 3) return;
      if (lockSquare) {
        const s = Math.max(w, h);
        w = s;
        h = s;
      }
      const x = cx >= drag.startImgX ? drag.startImgX : drag.startImgX - w;
      const y = cy >= drag.startImgY ? drag.startImgY : drag.startImgY - h;
      setCropRect(clampCrop({ x, y, w, h }, sheetSize.w, sheetSize.h));
      return;
    }

    if (drag.kind === 'cropMove' && drag.origCrop) {
      const dx = (e.clientX - drag.startClientX) / zoom;
      const dy = (e.clientY - drag.startClientY) / zoom;
      const o = drag.origCrop;
      setCropRect({
        x: Math.max(0, Math.min(sheetSize.w - o.w, Math.round(o.x + dx))),
        y: Math.max(0, Math.min(sheetSize.h - o.h, Math.round(o.y + dy))),
        w: o.w,
        h: o.h,
      });
      return;
    }

    if (drag.kind === 'cropResize' && drag.origCrop && drag.handle) {
      const dx = (e.clientX - drag.startClientX) / zoom;
      const dy = (e.clientY - drag.startClientY) / zoom;
      const o = drag.origCrop;
      let x1 = o.x;
      let y1 = o.y;
      let x2 = o.x + o.w;
      let y2 = o.y + o.h;
      if (drag.handle.includes('w')) x1 = Math.max(0, Math.min(x2 - 4, o.x + dx));
      if (drag.handle.includes('e')) x2 = Math.min(sheetSize.w, Math.max(x1 + 4, o.x + o.w + dx));
      if (drag.handle.includes('n')) y1 = Math.max(0, Math.min(y2 - 4, o.y + dy));
      if (drag.handle.includes('s')) y2 = Math.min(sheetSize.h, Math.max(y1 + 4, o.y + o.h + dy));
      if (lockSquare) {
        const size = Math.max(4, Math.min(Math.max(x2 - x1, y2 - y1), sheetSize.w, sheetSize.h));
        if (drag.handle.includes('w')) x1 = Math.max(0, x2 - size);
        else x2 = Math.min(sheetSize.w, x1 + size);
        if (drag.handle.includes('n')) y1 = Math.max(0, y2 - size);
        else y2 = Math.min(sheetSize.h, y1 + size);
      }
      setCropRect(clampCrop({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, sheetSize.w, sheetSize.h));
      return;
    }

    if (drag.kind === 'draw' && drag.startImgX !== undefined && drag.startImgY !== undefined) {
      const pt = clientToImg(e.clientX, e.clientY);
      const cx = Math.max(0, Math.min(sheetSize.w, pt.x));
      const cy = Math.max(0, Math.min(sheetSize.h, pt.y));
      setDraftRect({
        x: Math.min(drag.startImgX, cx),
        y: Math.min(drag.startImgY, cy),
        w: Math.abs(cx - drag.startImgX),
        h: Math.abs(cy - drag.startImgY),
      });
      return;
    }

    if ((drag.kind === 'move' || drag.kind === 'resize') && drag.boxId && drag.origBox) {
      const dx = (e.clientX - drag.startClientX) / zoom;
      const dy = (e.clientY - drag.startClientY) / zoom;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) drag.didChange = true;
      const o = drag.origBox;

      if (drag.kind === 'move') {
        const nx = Math.max(0, Math.min(sheetSize.w - o.w, Math.round(o.x + dx)));
        const ny = Math.max(0, Math.min(sheetSize.h - o.h, Math.round(o.y + dy)));
        setBoxes((prev) => prev.map((b) => (b.id === drag.boxId ? { ...b, x: nx, y: ny } : b)));
      } else if (drag.handle) {
        let x1 = o.x;
        let y1 = o.y;
        let x2 = o.x + o.w;
        let y2 = o.y + o.h;
        if (drag.handle.includes('w')) x1 = Math.max(0, Math.min(x2 - 8, o.x + dx));
        if (drag.handle.includes('e')) x2 = Math.min(sheetSize.w, Math.max(x1 + 8, o.x + o.w + dx));
        if (drag.handle.includes('n')) y1 = Math.max(0, Math.min(y2 - 8, o.y + dy));
        if (drag.handle.includes('s')) y2 = Math.min(sheetSize.h, Math.max(y1 + 8, o.y + o.h + dy));
        setBoxes((prev) =>
          prev.map((b) =>
            b.id === drag.boxId
              ? {
                  ...b,
                  x: Math.round(x1),
                  y: Math.round(y1),
                  w: Math.max(8, Math.round(x2 - x1)),
                  h: Math.max(8, Math.round(y2 - y1)),
                }
              : b
          )
        );
      }
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    if (drag.kind === 'brush' && drag.brushBackup && workCanvasRef.current) {
      const b = drag.brushBackup;
      const px = Math.max(0, Math.floor(drag.brushMinX ?? 0));
      const py = Math.max(0, Math.floor(drag.brushMinY ?? 0));
      const x2 = Math.min(b.width, Math.ceil(drag.brushMaxX ?? b.width));
      const y2 = Math.min(b.height, Math.ceil(drag.brushMaxY ?? b.height));
      const pw = Math.max(1, x2 - px);
      const ph = Math.max(1, y2 - py);
      const bCtx = b.getContext('2d', { willReadFrequently: true });
      if (bCtx && pw > 0 && ph > 0) {
        pushHistory({
          kind: 'erase',
          patch: {
            x: px,
            y: py,
            imageData: bCtx.getImageData(px, py, pw, ph),
          },
        });
      }
      return;
    }

    if ((drag.kind === 'move' || drag.kind === 'resize') && drag.didChange && drag.startSnapshot) {
      pushBoxHistory(drag.startSnapshot.boxes, drag.startSnapshot.activeBoxId);
      return;
    }

    if (drag.kind === 'draw' && draftRect) {
      if (draftRect.w >= 10 && draftRect.h >= 10) {
        pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
        const nextNum = boxesRef.current.length + 1;
        const newBox: SliceBox = {
          id: `slice_${Date.now().toString(36)}_${nextNum}`,
          label: `part_${String(nextNum).padStart(2, '0')}`,
          x: Math.round(draftRect.x),
          y: Math.round(draftRect.y),
          w: Math.round(draftRect.w),
          h: Math.round(draftRect.h),
          selected: true,
        };
        setBoxes((prev) => [...prev, newBox]);
        setActiveBoxId(newBox.id);
        setTool('select');
      }
      setDraftRect(null);
    }
  };

  const handlePreviewClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (tool !== 'erase' || !previewCropRef.current || !activeBox) return;
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
    const { ox, oy, scaleX, scaleY } = previewCropRef.current;
    eraseAtImagePoint(ox + rx * scaleX, oy + ry * scaleY);
  };

  const extractSelectedSprites = async (): Promise<ExtractedSprite[]> => {
    const wc = workCanvasRef.current;
    if (!wc) return [];
    const out: ExtractedSprite[] = [];
    for (const box of selectedBoxes) {
      out.push(
        await extractRegionToPng(wc, box, {
          ...extractOpts,
          tolerance: box.edgeTol ?? STANDARD_DETECT_TOL,
        })
      );
    }
    return out;
  };

  const handleSendToLayers = async () => {
    if (!workCanvasRef.current || selectedBoxes.length === 0 || busyAction) return;
    setBusyAction('layers');
    try {
      const sprites = await extractSelectedSprites();
      onImportAsLayers(sprites);
      onClose();
    } catch {
      onNotice('Không tách được ảnh — vui lòng thử lại.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendToVariants = async () => {
    if (!workCanvasRef.current || selectedBoxes.length === 0 || !targetLayerId || busyAction) return;
    setBusyAction('variants');
    try {
      const sprites = await extractSelectedSprites();
      onImportAsVariants(targetLayerId, sprites, variantCategory);
      setShowVariantTarget(false);
      onClose();
    } catch {
      onNotice('Không thêm được ảnh — vui lòng thử lại.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadZip = async () => {
    if (!workCanvasRef.current || selectedBoxes.length === 0 || busyAction) return;
    setBusyAction('zip');
    try {
      const sprites = await extractSelectedSprites();
      const usedNames = new Map<string, number>();
      const entries = sprites.map((s) => {
        const base = sanitizeFileName(s.label);
        const count = usedNames.get(base) ?? 0;
        usedNames.set(base, count + 1);
        return {
          name: count === 0 ? `${base}.png` : `${base}_${count + 1}.png`,
          blob: s.blob,
        };
      });
      const zipBlob = await buildZipBlob(entries);
      triggerBlobDownload(zipBlob, `${sanitizeFileName(sheetName)}_sliced.zip`);
      onNotice(`Đã tải ${entries.length} ảnh PNG trong suốt (.zip)!`);
    } catch {
      onNotice('Không tạo được file ZIP — vui lòng thử lại.');
    } finally {
      setBusyAction(null);
    }
  };

  const zoomStep = (factor: number) => {
    if (!sheetSize || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    const cx = rect.width / 2;
    const cy = rect.height / 2;
    const nextZoom = Math.max(0.05, Math.min(16, zoom * factor));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: cx - (cx - pan.x) * ratio,
      y: cy - (cy - pan.y) * ratio,
    });
  };

  if (!open) return null;

  const invZ = 1 / zoom;
  const handles: Array<{ key: ResizeHandle; style: React.CSSProperties; cursor: string }> = [
    { key: 'nw', style: { left: -4, top: -4 }, cursor: 'nwse-resize' },
    { key: 'n', style: { left: '50%', top: -4, transform: 'translateX(-50%)' }, cursor: 'ns-resize' },
    { key: 'ne', style: { right: -4, top: -4 }, cursor: 'nesw-resize' },
    { key: 'e', style: { right: -4, top: '50%', transform: 'translateY(-50%)' }, cursor: 'ew-resize' },
    { key: 'se', style: { right: -4, bottom: -4 }, cursor: 'nwse-resize' },
    { key: 's', style: { left: '50%', bottom: -4, transform: 'translateX(-50%)' }, cursor: 'ns-resize' },
    { key: 'sw', style: { left: -4, bottom: -4 }, cursor: 'nesw-resize' },
    { key: 'w', style: { left: -4, top: '50%', transform: 'translateY(-50%)' }, cursor: 'ew-resize' },
  ];

  const isCropModified =
    Boolean(sheetSize) &&
    (cropRect.x !== 0 ||
      cropRect.y !== 0 ||
      cropRect.w !== sheetSize!.w ||
      cropRect.h !== sheetSize!.h);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3"
      onClick={() => {
        if (!busyAction) onClose();
      }}
    >
      <div
        className="w-full max-w-[1280px] h-[90vh] bg-[#1B1D21] border border-[#2F343D] rounded-lg overflow-hidden shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header */}
        <div className="px-4 py-2.5 border-b border-[#2A2D34] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Scissors className="w-4 h-4 text-[#60A5FA] shrink-0" />
            <h2 className="text-[14px] font-semibold text-[#F0F2F5] truncate">
              {editTarget ? `Chỉnh ảnh — ${editTarget.name}` : 'Chỉnh ảnh'}
            </h2>
            {sheetSize && (
              <span className="text-[11px] font-mono tabular-nums text-[#7D8594] truncate">
                {sheetSize.w}×{sheetSize.h}px
                {boxes.length > 0 ? ` · ${selectedBoxes.length}/${boxes.length} khung` : ''}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {sheetSize && (
              <>
                <button
                  type="button"
                  onClick={handleUndo}
                  disabled={!canUndo}
                  title="Hoàn tác 1 bước (Ctrl+Z)"
                  className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  <span>Hoàn tác</span>
                </button>
                <button
                  type="button"
                  onClick={handleRedo}
                  disabled={!canRedo}
                  title="Tiến lại 1 bước (Ctrl+Shift+Z)"
                  className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                >
                  <Redo2 className="w-3.5 h-3.5" />
                  <span>Tiến lại</span>
                </button>
                {!editTarget && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    <span>Đổi ảnh</span>
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={Boolean(busyAction)}
              className="p-1 rounded text-[#8E96A4] hover:text-white hover:bg-[#2A2D34] cursor-pointer disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Workspace */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Interactive Canvas */}
          <div
            ref={stageRef}
            onWheel={handleWheel}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerLeave={() => setBrushCursor(null)}
            onDragOver={(e) => {
              if (editTarget) return;
              e.preventDefault();
              setDragHover(true);
            }}
            onDragLeave={() => setDragHover(false)}
            onDrop={(e) => {
              if (editTarget) return;
              e.preventDefault();
              setDragHover(false);
              const f = e.dataTransfer.files?.[0];
              if (f) loadSheetFile(f);
            }}
            className={`relative flex-1 min-w-0 bg-[#121418] overflow-hidden select-none ${
              spacePressed
                ? 'cursor-grab active:cursor-grabbing'
                : tool === 'draw' || tool === 'crop'
                ? 'cursor-crosshair'
                : tool === 'erase'
                ? 'cursor-cell'
                : tool === 'brush'
                ? 'cursor-none'
                : sheetSize
                ? 'cursor-grab active:cursor-grabbing'
                : ''
            } ${dragHover ? 'ring-2 ring-inset ring-[#3B82F6]' : ''}`}
          >
            {!sheetSize ? (
              <div className="absolute inset-0 flex items-center justify-center p-6">
                <div className="max-w-sm w-full bg-[#1B1D21] border border-dashed border-[#3B4252] rounded-lg p-8 text-center space-y-4">
                  <div className="mx-auto w-11 h-11 rounded-full bg-[#253147] flex items-center justify-center text-[#60A5FA]">
                    <Scissors className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <div className="text-[14px] font-semibold text-[#F0F2F5]">
                      Kéo thả hoặc chọn ảnh để chỉnh sửa
                    </div>
                    <p className="text-[12px] text-[#8E96A4] leading-relaxed">
                      Hỗ trợ tách ảnh khỏi khung, cắt gọn, xóa mảng màu và cục tẩy trực tiếp.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[12px] font-semibold cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Chọn ảnh từ máy</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                    transformOrigin: '0 0',
                    width: sheetSize.w,
                    height: sheetSize.h,
                  }}
                >
                  <canvas
                    ref={displayCanvasRef}
                    className="checker-bg-sm block"
                    style={{
                      width: sheetSize.w,
                      height: sheetSize.h,
                      maxWidth: 'none',
                      maxHeight: 'none',
                      imageRendering: zoom >= 2 ? 'pixelated' : 'auto',
                    }}
                  />

                  {/* Crop overlay when in Crop mode */}
                  {tool === 'crop' && (
                    <div className="pointer-events-none absolute inset-0">
                      {/* Darkened regions outside crop rect */}
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 0,
                          width: sheetSize.w,
                          height: cropRect.y,
                          backgroundColor: 'rgba(0,0,0,0.62)',
                        }}
                      />
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: cropRect.y + cropRect.h,
                          width: sheetSize.w,
                          height: Math.max(0, sheetSize.h - (cropRect.y + cropRect.h)),
                          backgroundColor: 'rgba(0,0,0,0.62)',
                        }}
                      />
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: cropRect.y,
                          width: cropRect.x,
                          height: cropRect.h,
                          backgroundColor: 'rgba(0,0,0,0.62)',
                        }}
                      />
                      <div
                        style={{
                          position: 'absolute',
                          left: cropRect.x + cropRect.w,
                          top: cropRect.y,
                          width: Math.max(0, sheetSize.w - (cropRect.x + cropRect.w)),
                          height: cropRect.h,
                          backgroundColor: 'rgba(0,0,0,0.62)',
                        }}
                      />

                      {/* Active crop box with 8 handles */}
                      <div
                        onPointerDown={(e) => handleCropPointerDown(e)}
                        style={{
                          position: 'absolute',
                          left: cropRect.x,
                          top: cropRect.y,
                          width: cropRect.w,
                          height: cropRect.h,
                          border: `${Math.max(1.5, 2 * invZ)}px solid #3B82F6`,
                          boxSizing: 'border-box',
                          pointerEvents: 'auto',
                          cursor: 'move',
                        }}
                      >
                        {handles.map((h) => (
                          <div
                            key={h.key}
                            onPointerDown={(e) => handleCropPointerDown(e, h.key)}
                            style={{
                              position: 'absolute',
                              ...h.style,
                              width: 9,
                              height: 9,
                              transform: `${h.style.transform ?? ''} scale(${Math.min(2, Math.max(0.45, invZ))})`,
                              backgroundColor: '#FFFFFF',
                              border: '1.5px solid #3B82F6',
                              cursor: h.cursor,
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Slice boxes (hidden while in crop mode so UI stays clean) */}
                  {tool !== 'crop' &&
                    boxes.map((box) => {
                      const isActive = box.id === activeBoxId;
                      const borderColor = isActive
                        ? '#3B82F6'
                        : box.selected
                        ? '#10B981'
                        : '#6B7280';
                      return (
                        <div
                          key={box.id}
                          onPointerDown={(e) => handleBoxPointerDown(e, box)}
                          style={{
                            position: 'absolute',
                            left: box.x,
                            top: box.y,
                            width: box.w,
                            height: box.h,
                            border: `${Math.max(1.5, 2 * invZ)}px ${box.selected ? 'solid' : 'dashed'} ${borderColor}`,
                            backgroundColor:
                              tool === 'erase' || tool === 'brush'
                                ? 'transparent'
                                : isActive
                                ? 'rgba(59,130,246,0.12)'
                                : box.selected
                                ? 'rgba(16,185,129,0.06)'
                                : 'rgba(17,19,22,0.45)',
                            boxSizing: 'border-box',
                            pointerEvents: tool === 'draw' || tool === 'brush' ? 'none' : 'auto',
                          }}
                        >
                          <button
                            type="button"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
                              setBoxes((prev) =>
                                prev.map((b) =>
                                  b.id === box.id ? { ...b, selected: !b.selected } : b
                                )
                              );
                            }}
                            style={{
                              position: 'absolute',
                              left: 0,
                              top: 0,
                              transform: `scale(${Math.min(1.4, Math.max(0.65, invZ))})`,
                              transformOrigin: '0 0',
                            }}
                            className={`w-4 h-4 flex items-center justify-center rounded-br text-white cursor-pointer ${
                              box.selected ? 'bg-[#10B981]' : 'bg-[#374151]'
                            }`}
                            title={box.selected ? 'Bỏ chọn khung này' : 'Chọn khung này'}
                          >
                            {box.selected && <Check className="w-3 h-3 stroke-[3]" />}
                          </button>

                          {isActive &&
                            tool === 'select' &&
                            handles.map((h) => (
                              <div
                                key={h.key}
                                onPointerDown={(e) => handleBoxPointerDown(e, box, h.key)}
                                style={{
                                  position: 'absolute',
                                  ...h.style,
                                  width: 8,
                                  height: 8,
                                  transform: `${h.style.transform ?? ''} scale(${Math.min(1.8, Math.max(0.5, invZ))})`,
                                  backgroundColor: '#FFFFFF',
                                  border: '1.5px solid #3B82F6',
                                  cursor: h.cursor,
                                }}
                              />
                            ))}
                        </div>
                      );
                    })}

                  {draftRect && (
                    <div
                      style={{
                        position: 'absolute',
                        left: draftRect.x,
                        top: draftRect.y,
                        width: draftRect.w,
                        height: draftRect.h,
                        border: `${Math.max(1.5, 2 * invZ)}px dashed #F59E0B`,
                        backgroundColor: 'rgba(245,158,11,0.16)',
                        pointerEvents: 'none',
                      }}
                    />
                  )}
                </div>

                {/* Live circular brush cursor preview */}
                {tool === 'brush' && brushCursor && !spacePressed && (
                  <div
                    className="pointer-events-none absolute rounded-full border border-white shadow-[0_0_0_1px_rgba(0,0,0,0.75)]"
                    style={{
                      left: brushCursor.x - (brushSize * zoom) / 2,
                      top: brushCursor.y - (brushSize * zoom) / 2,
                      width: Math.max(6, brushSize * zoom),
                      height: Math.max(6, brushSize * zoom),
                    }}
                  />
                )}

                {/* Unified 5-tool bar */}
                <div
                  className="absolute top-3 left-3 bg-[#1B1D21]/95 border border-[#2F343D] rounded-md p-0.5 flex items-center gap-0.5 flex-wrap"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => setTool('select')}
                    title="Chọn, di chuyển và kéo sửa khung tách (V)"
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium cursor-pointer ${
                      tool === 'select'
                        ? 'bg-[#253147] text-[#93C5FD]'
                        : 'text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    <MousePointer2 className="w-3.5 h-3.5" />
                    <span>Chọn / Khung</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTool('draw')}
                    title="Kéo vẽ thêm khung tách mới (R)"
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium cursor-pointer ${
                      tool === 'draw'
                        ? 'bg-[#453112] text-[#FCD34D]'
                        : 'text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    <PlusSquare className="w-3.5 h-3.5" />
                    <span>Vẽ khung</span>
                  </button>
                  <div className="w-px h-4 bg-[#2F343D] mx-0.5" />
                  <button
                    type="button"
                    onClick={() => setTool('crop')}
                    title="Cắt gọn ảnh hoặc tách vùng chọn thành layer mới (C)"
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium cursor-pointer ${
                      tool === 'crop'
                        ? 'bg-[#1D3B36] text-[#6EE7B7]'
                        : 'text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    <Crop className="w-3.5 h-3.5" />
                    <span>Cắt ảnh</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTool('erase')}
                    title="Bấm vào mảng màu thừa để xóa trong suốt (E)"
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium cursor-pointer ${
                      tool === 'erase'
                        ? 'bg-[#3B181C] text-[#FCA5A5]'
                        : 'text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    <Eraser className="w-3.5 h-3.5" />
                    <span>Xóa màu</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTool('brush')}
                    title="Cục tẩy — quét chuột để tẩy thủ công (B · [ ] đổi cỡ)"
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded text-[12px] font-medium cursor-pointer ${
                      tool === 'brush'
                        ? 'bg-[#3B2645] text-[#F0ABFC]'
                        : 'text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    <Brush className="w-3.5 h-3.5" />
                    <span>Cục tẩy</span>
                  </button>
                </div>

                {/* Brief hint pill bottom-left */}
                <div className="pointer-events-none absolute bottom-3 left-3 bg-[#1B1D21]/90 border border-[#2A2D34] rounded px-2.5 py-1 text-[11px] text-[#9BA1AC]">
                  {tool === 'brush'
                    ? 'Kéo chuột để tẩy vùng thừa · [ ] chỉnh cỡ tẩy · Ctrl+Z lùi · Space + kéo để dời'
                    : tool === 'erase'
                    ? 'Bấm vào mảng màu thừa để xóa trong suốt · Ctrl+Z lùi · Ctrl+Shift+Z tiến'
                    : tool === 'crop'
                    ? 'Kéo khung/góc để chọn vùng cắt · bấm "Cắt giữ vùng chọn" hoặc "Tách layer mới"'
                    : tool === 'draw'
                    ? 'Kéo chuột trên ảnh để vẽ khung tách mới'
                    : 'Kéo góc/cạnh để sửa khung · Delete xóa · Space + kéo để dời góc nhìn'}
                </div>

                {/* Zoom controls */}
                <div
                  className="absolute bottom-3 right-3 bg-[#1B1D21]/95 border border-[#2F343D] rounded flex items-center gap-0.5 p-0.5 text-[11px] font-mono tabular-nums text-[#C5CBD6]"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => zoomStep(1 / 1.25)}
                    className="p-1 hover:bg-[#2A2D34] hover:text-white rounded cursor-pointer"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="px-1.5 min-w-[46px] text-center">{Math.round(zoom * 100)}%</span>
                  <button
                    type="button"
                    onClick={() => zoomStep(1.25)}
                    className="p-1 hover:bg-[#2A2D34] hover:text-white rounded cursor-pointer"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => fitSheetToStage(sheetSize.w, sheetSize.h)}
                    title="Căn vừa màn hình"
                    className="p-1 hover:bg-[#2A2D34] hover:text-white rounded cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Right Contextual Sidebar */}
          <div className="w-[300px] shrink-0 bg-[#17191D] border-l border-[#2A2D34] flex flex-col min-h-0">
            <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
              {/* Brush Eraser Controls */}
              {tool === 'brush' && sheetSize && (
                <div className="space-y-3 pb-3 border-b border-[#25282F]">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-[#F0F2F5]">Cục tẩy</span>
                    <span className="font-mono tabular-nums text-[#F0ABFC]">{brushSize} px</span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={140}
                    step={1}
                    value={brushSize}
                    onChange={(e) => setBrushSize(Number(e.target.value))}
                    className="w-full accent-[#D946EF] h-1.5 bg-[#2A2D34] rounded cursor-pointer"
                  />
                  <div className="flex items-center gap-1.5">
                    {BRUSH_PRESETS.map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => setBrushSize(sz)}
                        className={`flex-1 py-1 rounded text-[11px] font-mono border cursor-pointer transition-colors ${
                          brushSize === sz
                            ? 'bg-[#3B2645] border-[#D946EF] text-[#F0ABFC]'
                            : 'bg-[#23262D] border-[#323640] text-[#C5CBD6] hover:text-white'
                        }`}
                      >
                        {sz}
                      </button>
                    ))}
                  </div>
                  <div className="h-16 rounded-md checker-bg-sm border border-[#2F343D] flex items-center justify-center">
                    <div
                      className="rounded-full border border-white/80 bg-black/30"
                      style={{
                        width: Math.min(52, Math.max(6, brushSize)),
                        height: Math.min(52, Math.max(6, brushSize)),
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Magic Color Erase Controls */}
              {tool === 'erase' && sheetSize && (
                <div className="space-y-2 pb-3 border-b border-[#25282F]">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-semibold text-[#F0F2F5]">Xóa mảng màu</span>
                    <span className="font-mono tabular-nums text-[#FCA5A5]">{eraseTol}</span>
                  </div>
                  <input
                    type="range"
                    min={8}
                    max={90}
                    step={1}
                    value={eraseTol}
                    onChange={(e) => setEraseTol(Number(e.target.value))}
                    className="w-full accent-[#EF4444] h-1.5 bg-[#2A2D34] rounded cursor-pointer"
                  />
                  <div className="flex justify-between text-[10px] text-[#7D8594]">
                    <span>Sát màu bấm</span>
                    <span>Lan rộng hơn</span>
                  </div>
                </div>
              )}

              {/* Crop Controls */}
              {tool === 'crop' && sheetSize && (
                <div className="space-y-3 pb-3 border-b border-[#25282F]">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[#F0F2F5]">Cắt ảnh</span>
                    <span className="text-[11px] font-mono tabular-nums text-[#6EE7B7]">
                      {cropRect.w}×{cropRect.h}px
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                    <label className="flex items-center justify-between bg-[#111316] border border-[#2E323B] rounded px-2 py-1 text-[#8E96A4]">
                      <span>X</span>
                      <input
                        type="number"
                        value={cropRect.x}
                        onChange={(e) =>
                          setCropRect((r) =>
                            clampCrop({ ...r, x: Number(e.target.value) || 0 }, sheetSize.w, sheetSize.h)
                          )
                        }
                        className="w-14 bg-transparent text-right text-[#F0F2F5] font-mono focus:outline-none"
                      />
                    </label>
                    <label className="flex items-center justify-between bg-[#111316] border border-[#2E323B] rounded px-2 py-1 text-[#8E96A4]">
                      <span>Y</span>
                      <input
                        type="number"
                        value={cropRect.y}
                        onChange={(e) =>
                          setCropRect((r) =>
                            clampCrop({ ...r, y: Number(e.target.value) || 0 }, sheetSize.w, sheetSize.h)
                          )
                        }
                        className="w-14 bg-transparent text-right text-[#F0F2F5] font-mono focus:outline-none"
                      />
                    </label>
                    <label className="flex items-center justify-between bg-[#111316] border border-[#2E323B] rounded px-2 py-1 text-[#8E96A4]">
                      <span>Rộng</span>
                      <input
                        type="number"
                        min={1}
                        value={cropRect.w}
                        onChange={(e) =>
                          setCropRect((r) =>
                            clampCrop({ ...r, w: Number(e.target.value) || 1 }, sheetSize.w, sheetSize.h)
                          )
                        }
                        className="w-14 bg-transparent text-right text-[#F0F2F5] font-mono focus:outline-none"
                      />
                    </label>
                    <label className="flex items-center justify-between bg-[#111316] border border-[#2E323B] rounded px-2 py-1 text-[#8E96A4]">
                      <span>Cao</span>
                      <input
                        type="number"
                        min={1}
                        value={cropRect.h}
                        onChange={(e) =>
                          setCropRect((r) =>
                            clampCrop({ ...r, h: Number(e.target.value) || 1 }, sheetSize.w, sheetSize.h)
                          )
                        }
                        className="w-14 bg-transparent text-right text-[#F0F2F5] font-mono focus:outline-none"
                      />
                    </label>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleFitTightCrop}
                      className="flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[11px] text-[#E2E6ED] cursor-pointer"
                    >
                      <Scan className="w-3 h-3" />
                      <span>Sát viền</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCropRect({ x: 0, y: 0, w: sheetSize.w, h: sheetSize.h })}
                      className="flex-1 py-1 px-2 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[11px] text-[#E2E6ED] cursor-pointer"
                    >
                      Chọn hết
                    </button>
                    <button
                      type="button"
                      onClick={() => setLockSquare((v) => !v)}
                      title="Khóa tỉ lệ vuông 1:1"
                      className={`px-2 py-1 rounded border text-[11px] font-mono cursor-pointer ${
                        lockSquare
                          ? 'bg-[#1D3B36] border-[#10B981] text-[#6EE7B7]'
                          : 'bg-[#23262D] border-[#323640] text-[#9BA1AC] hover:text-white'
                      }`}
                    >
                      1:1
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={!isCropModified}
                    onClick={handleApplyCropInEditor}
                    className="w-full py-1.5 px-3 rounded-md bg-[#10B981] hover:bg-[#059669] text-white text-[12px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Cắt giữ vùng chọn
                  </button>

                  {onExtractCropLayer && (
                    <div className="space-y-1.5 pt-1">
                      {editTarget && (
                        <label className="flex items-center gap-2 text-[11px] text-[#9BA1AC] cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={removeCutFromSource}
                            onChange={(e) => setRemoveCutFromSource(e.target.checked)}
                            className="accent-[#3B82F6]"
                          />
                          <span>Xóa vùng đã cắt khi tách</span>
                        </label>
                      )}
                      <button
                        type="button"
                        disabled={Boolean(busyAction)}
                        onClick={handleExtractCropToLayer}
                        className="w-full py-1.5 px-3 rounded-md bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 text-[#93C5FD] text-[12px] font-medium cursor-pointer disabled:opacity-40"
                      >
                        {busyAction === 'extractCrop' ? 'Đang tách...' : 'Tách vùng cắt thành layer mới'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Slice Boxes Section */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[#F0F2F5]">
                    Khung tách ({selectedBoxes.length}/{boxes.length})
                  </span>
                  <div className="flex items-center gap-1">
                    {sheetSize && boxes.length === 0 && (
                      <button
                        type="button"
                        onClick={handleAutoDetectBoxes}
                        className="px-2 py-0.5 rounded text-[10px] font-medium bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 text-[#93C5FD] cursor-pointer"
                      >
                        Tự tìm khung
                      </button>
                    )}
                    {boxes.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
                            setBoxes((prev) => prev.map((b) => ({ ...b, selected: true })));
                          }}
                          title="Chọn tất cả khung (Ctrl+A)"
                          className="p-1 rounded text-[#8E96A4] hover:text-white hover:bg-[#262A33] cursor-pointer"
                        >
                          <CheckSquare className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
                            setBoxes((prev) => prev.map((b) => ({ ...b, selected: false })));
                          }}
                          title="Bỏ chọn tất cả khung"
                          className="p-1 rounded text-[#8E96A4] hover:text-white hover:bg-[#262A33] cursor-pointer"
                        >
                          <Square className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {activeBox ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] text-[#9BA1AC]">Xem trước</span>
                      <button
                        type="button"
                        onClick={() => {
                          pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
                          setBoxes((prev) => prev.filter((b) => b.id !== activeBox.id));
                          setActiveBoxId(null);
                        }}
                        title="Xóa khung này (Delete)"
                        className="flex items-center gap-1 text-[11px] text-[#8E96A4] hover:text-[#F87171] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Xóa khung</span>
                      </button>
                    </div>

                    <div className="h-[190px] rounded-md checker-bg-sm border border-[#2F343D] flex items-center justify-center overflow-hidden p-2">
                      <canvas
                        ref={previewCanvasRef}
                        onClick={handlePreviewClick}
                        title={tool === 'erase' ? 'Bấm vào mảng màu thừa để xóa ngay' : undefined}
                        className={`max-w-full max-h-full w-auto h-auto ${
                          tool === 'erase' ? 'cursor-cell' : ''
                        }`}
                      />
                    </div>

                    {!editTarget && (
                      <div className="space-y-1 pt-0.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[#9BA1AC]">Độ sát viền</span>
                          <div className="flex items-center gap-2">
                            <span className="font-mono tabular-nums text-[#E2E6ED]">
                              {activeEdgeTol}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                pushBoxHistory(boxesRef.current, activeBoxIdRef.current);
                                setBoxes((prev) =>
                                  prev.map((b) => ({ ...b, edgeTol: activeEdgeTol }))
                                );
                                onNotice(`Đã áp độ sát viền ${activeEdgeTol} cho mọi khung`);
                              }}
                              className="text-[10px] text-[#60A5FA] hover:text-[#93C5FD] cursor-pointer"
                            >
                              Áp hết
                            </button>
                          </div>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={90}
                          step={1}
                          value={activeEdgeTol}
                          onPointerDown={() =>
                            pushBoxHistory(boxesRef.current, activeBoxIdRef.current)
                          }
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setBoxes((prev) =>
                              prev.map((b) =>
                                b.id === activeBox.id ? { ...b, edgeTol: val } : b
                              )
                            );
                          }}
                          className="w-full accent-[#3B82F6] h-1 bg-[#2A2D34] rounded cursor-pointer"
                        />
                        <div className="flex justify-between text-[10px] text-[#6B7280]">
                          <span>Giữ sáng chiêu</span>
                          <span>Xóa sát viền</span>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={activeBox.label}
                        onChange={(e) =>
                          setBoxes((prev) =>
                            prev.map((b) =>
                              b.id === activeBox.id ? { ...b, label: e.target.value } : b
                            )
                          )
                        }
                        placeholder="Tên bộ phận..."
                        className="flex-1 min-w-0 bg-[#111316] border border-[#2E323B] rounded px-2 py-1.5 text-[12px] text-[#F0F2F5] focus:outline-none focus:border-[#3B82F6]"
                      />
                      <span className="text-[10px] font-mono tabular-nums text-[#7D8594] shrink-0">
                        {activeBox.w}×{activeBox.h}
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="py-6 text-center text-[11px] text-[#7D8594] border border-dashed border-[#2A2D34] rounded-md px-3 leading-relaxed">
                    {editTarget
                      ? 'Dùng Cục tẩy / Xóa màu / Cắt ảnh để sửa trực tiếp. Hoặc kéo "Vẽ khung" nếu muốn tách thành nhiều bộ phận.'
                      : 'Bấm vào một khung trên ảnh để xem trước và chỉnh tên.'}
                  </div>
                )}
              </div>
            </div>

            {/* Pinned Output Actions */}
            <div className="p-3.5 border-t border-[#2A2D34] bg-[#14161A] space-y-2 shrink-0">
              {editTarget && (
                <button
                  type="button"
                  disabled={!sheetSize || Boolean(busyAction)}
                  onClick={handleSaveToLayer}
                  className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-md bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[12px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {busyAction === 'save' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{dirtyPixels ? 'Lưu thay đổi vào layer' : 'Lưu vào layer'}</span>
                </button>
              )}

              {(!editTarget || selectedBoxes.length > 0) && (
                <button
                  type="button"
                  disabled={!sheetSize || selectedBoxes.length === 0 || Boolean(busyAction)}
                  onClick={handleSendToLayers}
                  className={`w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-md text-[12px] font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    editTarget
                      ? 'bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 text-[#93C5FD]'
                      : 'bg-[#3B82F6] hover:bg-[#2563EB] text-white'
                  }`}
                >
                  {busyAction === 'layers' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Layers className="w-3.5 h-3.5" />
                  )}
                  <span>Đưa thành Layer ({selectedBoxes.length})</span>
                </button>
              )}

              {!editTarget && existingLayers.length > 0 && (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    disabled={!sheetSize || selectedBoxes.length === 0 || Boolean(busyAction)}
                    onClick={() => setShowVariantTarget((v) => !v)}
                    className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 text-[#93C5FD] text-[12px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    <Images className="w-3.5 h-3.5" />
                    <span>Thêm vào Kho ảnh</span>
                  </button>

                  {showVariantTarget && (
                    <div className="p-2 rounded bg-[#1B1D21] border border-[#2F343D] space-y-1.5">
                      <select
                        value={targetLayerId}
                        onChange={(e) => setTargetLayerId(e.target.value)}
                        className="w-full bg-[#111316] border border-[#2E323B] rounded px-1.5 py-1 text-[11px] text-[#E2E6ED] focus:outline-none focus:border-[#3B82F6]"
                      >
                        {existingLayers.map((l) => (
                          <option key={l.id} value={l.id}>
                            Vào layer: {l.name}
                          </option>
                        ))}
                      </select>
                      <div className="flex items-center gap-1.5">
                        <select
                          value={variantCategory}
                          onChange={(e) =>
                            setVariantCategory(e.target.value as SpriteVariantCategory)
                          }
                          className="flex-1 bg-[#111316] border border-[#2E323B] rounded px-1.5 py-1 text-[11px] text-[#E2E6ED] focus:outline-none focus:border-[#3B82F6]"
                        >
                          {CATEGORY_OPTIONS.map((c) => (
                            <option key={c.value} value={c.value}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={Boolean(busyAction)}
                          onClick={handleSendToVariants}
                          className="px-2.5 py-1 rounded bg-[#10B981] hover:bg-[#059669] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                        >
                          {busyAction === 'variants' ? '...' : 'Thêm'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {selectedBoxes.length > 0 && (
                <button
                  type="button"
                  disabled={!sheetSize || selectedBoxes.length === 0 || Boolean(busyAction)}
                  onClick={handleDownloadZip}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] text-[12px] font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {busyAction === 'zip' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  <span>Tải PNG (.zip)</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) loadSheetFile(f);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
};
