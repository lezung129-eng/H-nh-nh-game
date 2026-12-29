import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AnimationClip,
  BoneSegment,
  CanvasTool,
  NodeKeyframePose,
  SceneNode,
  SpriteVariant,
  SpriteVariantCategory,
} from './types/layer';
import { computeTightBounds } from './utils/bounds';
import { clearWorkspace, loadWorkspace, saveWorkspace } from './utils/idbStorage';
import {
  applyNodeTransform,
  collectSubtreeIds,
  getDescendantLayers,
  getLayerImageSlots,
  getMediaPivot,
  getNextSlotNumber,
  getRootCanvasBounds,
  hasLayerVariants,
  isDescendantOf,
  resolveLayerVariantForSlot,
} from './utils/treeMath';
import {
  getAdjacentKeyframeTimes,
  getNodeKeyframeTimes,
  moveNodeKeyframe,
  pruneDeletedNodesFromClips,
  removeNodeKeyframe,
  sampleNodesAtFrame,
  upsertNodeKeyframe,
} from './utils/animationMath';
import { buildAiNodeMetadata, captureRigSnapshot } from './utils/aiRigSnapshot';
import { LayerSidebar } from './components/LayerSidebar';
import { OpenCanvas } from './components/OpenCanvas';
import { TimelinePanel } from './components/TimelinePanel';
import { AiAnimateModal } from './components/AiAnimateModal';
import { ExportModal } from './components/ExportModal';
import { SpriteVariantsModal } from './components/SpriteVariantsModal';
import {
  ImageEditSaveResult,
  ImageEditTarget,
  ImageEditorTool,
  SheetSlicerModal,
} from './components/SheetSlicerModal';
import type { ExtractedSprite } from './utils/sheetSlicer';

function uid(prefix = 'n'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
}

function readNaturalDimensions(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => reject(new Error('Không đọc được ảnh PNG'));
    img.src = src;
  });
}

const MAX_HISTORY = 40;

interface HistorySnapshot {
  nodes: SceneNode[];
  clips: AnimationClip[];
}

function makeDefaultClip(index = 1): AnimationClip {
  return {
    id: uid('clip'),
    name: index === 1 ? 'Idle' : `Anim ${index}`,
    fps: 12,
    durationFrames: 24,
    loop: true,
    keyframes: [],
  };
}

export default function App() {
  const [folderName, setFolderName] = useState<string | null>(null);
  const [nodes, setNodes] = useState<SceneNode[]>([]);
  const [clips, setClips] = useState<AnimationClip[]>([]);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [animOpen, setAnimOpen] = useState(false);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [autoKey, setAutoKey] = useState(true);
  const [onionSkin, setOnionSkin] = useState(false);
  const [copiedPose, setCopiedPose] = useState<NodeKeyframePose | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [slicerModalOpen, setSlicerModalOpen] = useState(false);
  const [editorTarget, setEditorTarget] = useState<ImageEditTarget | null>(null);
  const [editorInitialTool, setEditorInitialTool] = useState<ImageEditorTool | undefined>(undefined);
  const [variantModalLayerId, setVariantModalLayerId] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [primarySelectedId, setPrimarySelectedId] = useState<string | null>(null);
  const [tool, setTool] = useState<CanvasTool>('select');
  const [fitTrigger, setFitTrigger] = useState(0);
  const [hydrated, setHydrated] = useState(false);
  const [savingState, setSavingState] = useState<'idle' | 'saved'>('idle');
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [hasClipboard, setHasClipboard] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const objectUrlsRef = useRef<string[]>([]);
  const blobMapRef = useRef<Map<string, Blob>>(new Map());
  const clipboardRef = useRef<{
    rootIds: string[];
    nodes: SceneNode[];
    blobs: Map<string, Blob>;
  } | null>(null);
  const historyRef = useRef<HistorySnapshot[]>([]);
  const redoRef = useRef<HistorySnapshot[]>([]);
  const dragSnapshotRef = useRef<HistorySnapshot | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  // Refs for fresh state inside high-frequency drag & rAF callbacks
  const nodesRef = useRef<SceneNode[]>(nodes);
  const clipsRef = useRef<AnimationClip[]>(clips);
  const activeClipIdRef = useRef<string | null>(activeClipId);
  const animOpenRef = useRef<boolean>(animOpen);
  const autoKeyRef = useRef<boolean>(autoKey);
  const currentFrameRef = useRef<number>(currentFrame);
  nodesRef.current = nodes;
  clipsRef.current = clips;
  activeClipIdRef.current = activeClipId;
  animOpenRef.current = animOpen;
  autoKeyRef.current = autoKey;
  currentFrameRef.current = currentFrame;

  const activeClip = useMemo(
    () => clips.find((c) => c.id === activeClipId) ?? clips[0] ?? null,
    [clips, activeClipId]
  );

  const displayedNodes = useMemo(
    () =>
      animOpen && activeClip
        ? sampleNodesAtFrame(nodes, activeClip, currentFrame)
        : nodes,
    [animOpen, activeClip, currentFrame, nodes]
  );

  const { onionPrevNodes, onionNextNodes } = useMemo(() => {
    if (!animOpen || !onionSkin || !activeClip) {
      return { onionPrevNodes: null, onionNextNodes: null };
    }
    const { prev, next } = getAdjacentKeyframeTimes(activeClip, currentFrame);
    return {
      onionPrevNodes: prev !== null ? sampleNodesAtFrame(nodes, activeClip, prev) : null,
      onionNextNodes: next !== null ? sampleNodesAtFrame(nodes, activeClip, next) : null,
    };
  }, [animOpen, onionSkin, activeClip, currentFrame, nodes]);

  const displayedNodesRef = useRef<SceneNode[]>(displayedNodes);
  displayedNodesRef.current = displayedNodes;

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 2400);
  }, []);

  const pushSnapshot = useCallback((snapshotNodes: SceneNode[], snapshotClips: AnimationClip[]) => {
    historyRef.current = [
      ...historyRef.current.slice(-(MAX_HISTORY - 1)),
      { nodes: snapshotNodes, clips: snapshotClips },
    ];
    redoRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
  }, []);

  const commitNodes = useCallback(
    (updater: (prev: SceneNode[]) => SceneNode[]) => {
      setNodes((prev) => {
        const next = updater(prev);
        if (next !== prev) pushSnapshot(prev, clipsRef.current);
        return next;
      });
    },
    [pushSnapshot]
  );

  const commitClips = useCallback(
    (updater: (prev: AnimationClip[]) => AnimationClip[]) => {
      setClips((prev) => {
        const next = updater(prev);
        if (next !== prev) pushSnapshot(nodesRef.current, prev);
        return next;
      });
    },
    [pushSnapshot]
  );

  // Restore saved workspace (supports both v2 nodes/groups and legacy v1 flat layers)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const saved = await loadWorkspace();
      if (cancelled) return;

      if (saved) {
        const urls: string[] = [];
        const blobs = new Map<string, Blob>();
        let restored: SceneNode[] = [];

        if (Array.isArray(saved.nodes) && saved.nodes.length > 0) {
          restored = saved.nodes.map((rec) => {
            if (rec.kind === 'layer' && rec.blob) {
              const src = URL.createObjectURL(rec.blob);
              urls.push(src);
              blobs.set(rec.id, rec.blob);
              const restoredVariants: SpriteVariant[] = (rec.variants ?? []).map((sv) => {
                const vUrl = URL.createObjectURL(sv.blob);
                urls.push(vUrl);
                blobs.set(`${rec.id}::${sv.id}`, sv.blob);
                return {
                  id: sv.id,
                  label: sv.label,
                  category: sv.category,
                  slotNumber: sv.slotNumber,
                  offsetX: sv.offsetX ?? 0,
                  offsetY: sv.offsetY ?? 0,
                  scaleX: sv.scaleX ?? 1,
                  scaleY: sv.scaleY ?? 1,
                  skewX: sv.skewX ?? 0,
                  rotation: sv.rotation ?? 0,
                  flipX: sv.flipX ?? false,
                  flipY: sv.flipY ?? false,
                  relativePath: sv.relativePath,
                  src: vUrl,
                  width: sv.width,
                  height: sv.height,
                  contentBounds: sv.contentBounds,
                };
              });
              return {
                id: rec.id,
                kind: 'layer',
                name: rec.name,
                parentId: rec.parentId ?? null,
                visible: rec.visible,
                opacity: rec.opacity,
                rotation: rec.rotation ?? 0,
                offsetX: rec.offsetX ?? 0,
                offsetY: rec.offsetY ?? 0,
                scaleX: rec.scaleX ?? 1,
                scaleY: rec.scaleY ?? 1,
                skewX: rec.skewX ?? 0,
                flipX: rec.flipX ?? false,
                flipY: rec.flipY ?? false,
                bone: rec.bone,
                relativePath: rec.relativePath,
                src,
                width: rec.width,
                height: rec.height,
                contentBounds: rec.contentBounds,
                baseSlotNumber: rec.baseSlotNumber,
                baseOffsetX: rec.baseOffsetX ?? 0,
                baseOffsetY: rec.baseOffsetY ?? 0,
                baseScaleX: rec.baseScaleX ?? 1,
                baseScaleY: rec.baseScaleY ?? 1,
                baseSkewX: rec.baseSkewX ?? 0,
                baseRotation: rec.baseRotation ?? 0,
                baseFlipX: rec.baseFlipX ?? false,
                baseFlipY: rec.baseFlipY ?? false,
                linkGroupId: rec.linkGroupId,
                linkEnabled: rec.linkEnabled,
                variants: restoredVariants.length > 0 ? restoredVariants : undefined,
                activeVariantId: rec.activeVariantId,
              };
            }
            return {
              id: rec.id,
              kind: 'group',
              name: rec.name,
              parentId: rec.parentId ?? null,
              visible: rec.visible,
              opacity: rec.opacity,
              rotation: rec.rotation ?? 0,
              offsetX: rec.offsetX ?? 0,
              offsetY: rec.offsetY ?? 0,
              scaleX: rec.scaleX ?? 1,
              scaleY: rec.scaleY ?? 1,
              skewX: rec.skewX ?? 0,
              flipX: rec.flipX ?? false,
              flipY: rec.flipY ?? false,
              bone: rec.bone,
              expanded: rec.expanded ?? true,
              linkGroupId: rec.linkGroupId,
              linkEnabled: rec.linkEnabled,
            };
          });
        } else if (Array.isArray(saved.layers) && saved.layers.length > 0) {
          restored = saved.layers.map((rec) => {
            const src = URL.createObjectURL(rec.blob);
            urls.push(src);
            blobs.set(rec.id, rec.blob);
            return {
              id: rec.id,
              kind: 'layer',
              name: rec.name,
              parentId: null,
              visible: rec.visible,
              opacity: rec.opacity,
              rotation: rec.rotation ?? 0,
              offsetX: 0,
              offsetY: 0,
              scaleX: 1,
              scaleY: 1,
              skewX: 0,
              bone: rec.bone,
              relativePath: rec.relativePath,
              src,
              width: rec.width,
              height: rec.height,
              contentBounds: rec.contentBounds,
            };
          });
        }

        if (restored.length > 0) {
          objectUrlsRef.current = urls;
          blobMapRef.current = blobs;
          setFolderName(saved.folderName);
          setNodes(restored);
          const initSelected =
            saved.selectedId ?? saved.selectedLayerId ?? restored[restored.length - 1].id;
          setSelectedIds([initSelected]);
          setPrimarySelectedId(initSelected);
          setFitTrigger((n) => n + 1);

          if (Array.isArray(saved.clips) && saved.clips.length > 0) {
            setClips(saved.clips);
            setActiveClipId(
              saved.activeClipId && saved.clips.some((c) => c.id === saved.activeClipId)
                ? saved.activeClipId
                : saved.clips[0].id
            );
          } else {
            const def = makeDefaultClip(1);
            setClips([def]);
            setActiveClipId(def.id);
          }

          const missing = restored.filter(
            (n) => n.kind === 'layer' && n.src && !n.contentBounds
          );
          if (missing.length > 0) {
            Promise.all(
              missing.map(async (l) => {
                const b = await computeTightBounds(l.src!, l.width ?? 0, l.height ?? 0);
                return [l.id, b] as const;
              })
            ).then((results) => {
              if (cancelled) return;
              const boundsMap = new Map(results);
              setNodes((prev) =>
                prev.map((n) => {
                  const b = boundsMap.get(n.id);
                  return b ? { ...n, contentBounds: b } : n;
                })
              );
            });
          }
        }
      }
      setHydrated(true);
    })();

    return () => {
      cancelled = true;
      for (const url of objectUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      objectUrlsRef.current = [];
    };
  }, []);

  // Ensure a default clip exists whenever nodes are present
  useEffect(() => {
    if (nodes.length > 0 && clips.length === 0) {
      const def = makeDefaultClip(1);
      setClips([def]);
      setActiveClipId(def.id);
    }
  }, [nodes.length, clips.length]);

  // Smooth rAF playback loop
  useEffect(() => {
    if (!isPlaying || !activeClip) return;
    let rafId = 0;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dtSec = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      const clip = clipsRef.current.find((c) => c.id === activeClipIdRef.current) ?? activeClip;
      const dur = Math.max(1, clip.durationFrames);
      let nextFrame = currentFrameRef.current + dtSec * clip.fps;
      if (nextFrame > dur) {
        if (clip.loop) {
          nextFrame = nextFrame % dur;
        } else {
          nextFrame = dur;
          setCurrentFrame(nextFrame);
          setIsPlaying(false);
          return;
        }
      }
      setCurrentFrame(nextFrame);
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, activeClip?.id]);

  // Auto-save to IndexedDB on every change
  useEffect(() => {
    if (!hydrated || nodes.length === 0) return;
    const t = window.setTimeout(() => {
      saveWorkspace(
        folderName,
        primarySelectedId,
        nodes,
        blobMapRef.current,
        clips,
        activeClipId
      ).catch(() => {});
    }, 200);
    return () => window.clearTimeout(t);
  }, [hydrated, folderName, primarySelectedId, nodes, clips, activeClipId]);

  // Undo (Ctrl+Z)
  const handleUndo = useCallback(() => {
    if (historyRef.current.length === 0) return;
    const snap = historyRef.current.pop()!;
    redoRef.current = [
      ...redoRef.current.slice(-(MAX_HISTORY - 1)),
      { nodes: nodesRef.current, clips: clipsRef.current },
    ];
    setCanUndo(historyRef.current.length > 0);
    setCanRedo(true);
    setNodes(snap.nodes);
    setClips(snap.clips);
    if (snap.clips.length > 0 && !snap.clips.some((c) => c.id === activeClipIdRef.current)) {
      setActiveClipId(snap.clips[0].id);
    }
    showNotice('Đã hoàn tác 1 bước');
  }, [showNotice]);

  // Redo (Ctrl+Shift+Z / Ctrl+Y)
  const handleRedo = useCallback(() => {
    if (redoRef.current.length === 0) return;
    const snap = redoRef.current.pop()!;
    historyRef.current = [
      ...historyRef.current.slice(-(MAX_HISTORY - 1)),
      { nodes: nodesRef.current, clips: clipsRef.current },
    ];
    setCanUndo(true);
    setCanRedo(redoRef.current.length > 0);
    setNodes(snap.nodes);
    setClips(snap.clips);
    if (snap.clips.length > 0 && !snap.clips.some((c) => c.id === activeClipIdRef.current)) {
      setActiveClipId(snap.clips[0].id);
    }
    showNotice('Đã tiến lại 1 bước');
  }, [showNotice]);

  // Manual Save (Ctrl+S)
  const handleSaveNow = useCallback(async () => {
    if (nodes.length === 0) return;
    try {
      await saveWorkspace(
        folderName,
        primarySelectedId,
        nodes,
        blobMapRef.current,
        clips,
        activeClipId
      );
      setSavingState('saved');
      showNotice('Đã lưu toàn bộ layer, group, xương và chuyển động!');
      if (savedTimerRef.current) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => setSavingState('idle'), 2000);
    } catch {
      showNotice('Lưu thất bại — dung lượng trình duyệt có thể đã đầy.');
    }
  }, [folderName, nodes, primarySelectedId, clips, activeClipId, showNotice]);

  // Reset all rotations, position offsets, scale, and skew (for rest pose or current frame when animating)
  const handleResetAllRotations = useCallback(() => {
    const isModified = (n: SceneNode) =>
      n.rotation !== 0 ||
      (n.offsetX ?? 0) !== 0 ||
      (n.offsetY ?? 0) !== 0 ||
      (n.scaleX ?? 1) !== 1 ||
      (n.scaleY ?? 1) !== 1 ||
      (n.skewX ?? 0) !== 0 ||
      Boolean(n.flipX) ||
      Boolean(n.flipY);

    if (animOpenRef.current && activeClipIdRef.current) {
      const f = Math.round(currentFrameRef.current);
      const disp = displayedNodesRef.current;
      const toReset = disp.filter(isModified);
      if (toReset.length === 0) return;
      pushSnapshot(nodesRef.current, clipsRef.current);
      setClips((prev) =>
        prev.map((c) => {
          if (c.id !== activeClipIdRef.current) return c;
          let updated = c;
          for (const n of toReset) {
            if (getNodeKeyframeTimes(updated, n.id).length > 0) {
              updated = upsertNodeKeyframe(updated, n.id, f, {
                rotation: 0,
                offsetX: 0,
                offsetY: 0,
                scaleX: 1,
                scaleY: 1,
                skewX: 0,
              });
            }
          }
          return updated;
        })
      );
      setNodes((prev) =>
        prev.map((n) =>
          isModified(n)
            ? {
                ...n,
                rotation: 0,
                offsetX: 0,
                offsetY: 0,
                scaleX: 1,
                scaleY: 1,
                skewX: 0,
                flipX: false,
                flipY: false,
              }
            : n
        )
      );
      showNotice(`Đã reset tư thế tại khung ${f} về mặc định`);
      return;
    }

    const anyChanged = nodes.some(isModified);
    if (!anyChanged) return;
    commitNodes((prev) =>
      prev.map((n) =>
        isModified(n)
          ? {
              ...n,
              rotation: 0,
              offsetX: 0,
              offsetY: 0,
              scaleX: 1,
              scaleY: 1,
              skewX: 0,
              flipX: false,
              flipY: false,
            }
          : n
      )
    );
    showNotice('Đã đưa toàn bộ góc xoay, vị trí, co giãn và lật ảnh về mặc định');
  }, [commitNodes, nodes, pushSnapshot, showNotice]);

  const handleSelectFolder = useCallback(
    async (fileList: FileList) => {
      const files = Array.from(fileList).filter(
        (f) => f.type === 'image/png' || /\.png$/i.test(f.name)
      );

      if (files.length === 0) {
        showNotice('Không tìm thấy file .png nào trong thư mục đã chọn.');
        return;
      }

      files.sort((a, b) => {
        const pa = a.webkitRelativePath || a.name;
        const pb = b.webkitRelativePath || b.name;
        return pa.localeCompare(pb, undefined, { numeric: true, sensitivity: 'base' });
      });

      const firstRel = files[0].webkitRelativePath || '';
      const detectedFolder = firstRel.includes('/')
        ? firstRel.split('/')[0]
        : 'Thư mục đã chọn';

      const newUrls: string[] = [];
      const newBlobs = new Map<string, Blob>();
      const loaded: SceneNode[] = [];

      for (const file of files) {
        const src = URL.createObjectURL(file);
        try {
          const { width, height } = await readNaturalDimensions(src);
          const contentBounds = await computeTightBounds(src, width, height);
          const id = uid('l');
          newUrls.push(src);
          newBlobs.set(id, file);
          loaded.push({
            id,
            kind: 'layer',
            name: file.name.replace(/\.png$/i, ''),
            parentId: null,
            visible: true,
            opacity: 1,
            rotation: 0,
            relativePath: file.webkitRelativePath || file.name,
            src,
            width,
            height,
            contentBounds,
          });
        } catch {
          URL.revokeObjectURL(src);
        }
      }

      if (loaded.length === 0) {
        showNotice('Không đọc được ảnh PNG nào trong thư mục.');
        return;
      }

      for (const oldUrl of objectUrlsRef.current) {
        URL.revokeObjectURL(oldUrl);
      }
      objectUrlsRef.current = newUrls;
      blobMapRef.current = newBlobs;
      historyRef.current = [];
      redoRef.current = [];
      setCanUndo(false);
      setCanRedo(false);
      const defClip = makeDefaultClip(1);
      setClips([defClip]);
      setActiveClipId(defClip.id);
      setCurrentFrame(0);
      setIsPlaying(false);

      const lastId = loaded[loaded.length - 1].id;
      setFolderName(detectedFolder);
      setNodes(loaded);
      setSelectedIds([lastId]);
      setPrimarySelectedId(lastId);
      setFitTrigger((n) => n + 1);
      saveWorkspace(detectedFolder, lastId, loaded, newBlobs, [defClip], defClip.id).catch(() => {});
      showNotice(`Đã tải và lưu ${loaded.length} ảnh PNG giữ nguyên kích thước gốc.`);
    },
    [showNotice]
  );

  // Append 1 or more individual PNG files without clearing existing layers/groups
  const handleAddPngFiles = useCallback(
    async (fileList: FileList) => {
      const files = Array.from(fileList).filter(
        (f) => f.type === 'image/png' || /\.png$/i.test(f.name)
      );
      if (files.length === 0) {
        showNotice('Vui lòng chọn file ảnh .png.');
        return;
      }

      const added: SceneNode[] = [];
      for (const file of files) {
        const src = URL.createObjectURL(file);
        try {
          const { width, height } = await readNaturalDimensions(src);
          const contentBounds = await computeTightBounds(src, width, height);
          const id = uid('l');
          objectUrlsRef.current.push(src);
          blobMapRef.current.set(id, file);
          added.push({
            id,
            kind: 'layer',
            name: file.name.replace(/\.png$/i, ''),
            parentId: null,
            visible: true,
            opacity: 1,
            rotation: 0,
            relativePath: file.name,
            src,
            width,
            height,
            contentBounds,
          });
        } catch {
          URL.revokeObjectURL(src);
        }
      }

      if (added.length === 0) {
        showNotice('Không đọc được file PNG nào.');
        return;
      }

      const wasEmpty = nodes.length === 0;
      commitNodes((prev) => [...prev, ...added]);
      const lastId = added[added.length - 1].id;
      setSelectedIds([lastId]);
      setPrimarySelectedId(lastId);
      if (wasEmpty) setFitTrigger((n) => n + 1);
      showNotice(`Đã thêm ${added.length} ảnh PNG.`);
    },
    [commitNodes, nodes.length, showNotice]
  );

  // Replace an existing layer's PNG file in-place keeping order, group, bone, rotation, opacity & visibility
  const handleReplaceLayerPng = useCallback(
    async (layerId: string, file: File) => {
      if (file.type !== 'image/png' && !/\.png$/i.test(file.name)) {
        showNotice('Vui lòng chọn file ảnh .png.');
        return;
      }
      const src = URL.createObjectURL(file);
      try {
        const { width, height } = await readNaturalDimensions(src);
        const contentBounds = await computeTightBounds(src, width, height);
        objectUrlsRef.current.push(src);
        blobMapRef.current.set(layerId, file);
        const peers = nodesRef.current.filter((n) => {
          if (n.id === layerId) return false;
          const srcNode = nodesRef.current.find((x) => x.id === layerId);
          return Boolean(
            srcNode?.linkGroupId &&
              srcNode.linkEnabled &&
              n.kind === 'layer' &&
              n.linkGroupId === srcNode.linkGroupId &&
              n.linkEnabled
          );
        });
        const updateIds = new Set([layerId, ...peers.map((p) => p.id)]);
        for (const p of peers) blobMapRef.current.set(p.id, file);
        commitNodes((prev) =>
          prev.map((n) =>
            updateIds.has(n.id)
              ? {
                  ...n,
                  src,
                  width,
                  height,
                  contentBounds,
                  relativePath: file.name,
                }
              : n
          )
        );
        showNotice(
          peers.length > 0
            ? `Đã thay ảnh PNG mới (đồng bộ ${peers.length + 1} bản liên kết).`
            : 'Đã thay ảnh PNG mới (giữ nguyên group & xương).'
        );
      } catch {
        URL.revokeObjectURL(src);
        showNotice('Không đọc được file ảnh PNG mới.');
      }
    },
    [commitNodes, showNotice]
  );

  // Add 1 or more PNG images to a layer's skin collection with automatic sequential slot numbering
  const handleAddVariants = useCallback(
    async (layerId: string, fileList: FileList, category: SpriteVariantCategory = 'other') => {
      const files = Array.from(fileList).filter(
        (f) => f.type === 'image/png' || /\.png$/i.test(f.name)
      );
      if (files.length === 0) {
        showNotice('Vui lòng chọn file ảnh .png.');
        return;
      }

      const targetLayer = nodesRef.current.find((n) => n.id === layerId && n.kind === 'layer');
      let nextSlot = targetLayer ? getNextSlotNumber(targetLayer) : 2;

      const added: SpriteVariant[] = [];
      for (const file of files) {
        const src = URL.createObjectURL(file);
        try {
          const { width, height } = await readNaturalDimensions(src);
          const contentBounds = await computeTightBounds(src, width, height);
          const id = uid('v');
          objectUrlsRef.current.push(src);
          blobMapRef.current.set(`${layerId}::${id}`, file);
          added.push({
            id,
            label: file.name.replace(/\.png$/i, ''),
            category,
            slotNumber: nextSlot++,
            offsetX: 0,
            offsetY: 0,
            relativePath: file.name,
            src,
            width,
            height,
            contentBounds,
          });
        } catch {
          URL.revokeObjectURL(src);
        }
      }

      if (added.length === 0) {
        showNotice('Không đọc được file PNG nào.');
        return;
      }

      commitNodes((prev) =>
        prev.map((n) =>
          n.id === layerId
            ? { ...n, variants: [...(n.variants ?? []), ...added] }
            : n
        )
      );
      showNotice(`Đã thêm ${added.length} ảnh vào kho (tự đánh số).`);
    },
    [commitNodes, showNotice]
  );

  const handleUpdateBaseImage = useCallback(
    (
      layerId: string,
      patch: {
        slotNumber?: number;
        offsetX?: number;
        offsetY?: number;
        scaleX?: number;
        scaleY?: number;
        skewX?: number;
        rotation?: number;
        flipX?: boolean;
        flipY?: boolean;
      },
      recordUndo = false
    ) => {
      const updater = (prev: SceneNode[]) =>
        prev.map((n) =>
          n.id === layerId
            ? {
                ...n,
                ...(patch.slotNumber !== undefined ? { baseSlotNumber: patch.slotNumber } : {}),
                ...(patch.offsetX !== undefined ? { baseOffsetX: patch.offsetX } : {}),
                ...(patch.offsetY !== undefined ? { baseOffsetY: patch.offsetY } : {}),
                ...(patch.scaleX !== undefined ? { baseScaleX: patch.scaleX } : {}),
                ...(patch.scaleY !== undefined ? { baseScaleY: patch.scaleY } : {}),
                ...(patch.skewX !== undefined ? { baseSkewX: patch.skewX } : {}),
                ...(patch.rotation !== undefined ? { baseRotation: patch.rotation } : {}),
                ...(patch.flipX !== undefined ? { baseFlipX: patch.flipX } : {}),
                ...(patch.flipY !== undefined ? { baseFlipY: patch.flipY } : {}),
              }
            : n
        );
      if (recordUndo) commitNodes(updater);
      else setNodes(updater);
    },
    [commitNodes]
  );

  const handleUpdateVariant = useCallback(
    (
      layerId: string,
      variantId: string,
      patch: {
        label?: string;
        category?: SpriteVariantCategory;
        slotNumber?: number;
        offsetX?: number;
        offsetY?: number;
        scaleX?: number;
        scaleY?: number;
        skewX?: number;
        rotation?: number;
        flipX?: boolean;
        flipY?: boolean;
      },
      recordUndo = false
    ) => {
      const updater = (prev: SceneNode[]) =>
        prev.map((n) =>
          n.id === layerId
            ? {
                ...n,
                variants: (n.variants ?? []).map((v) =>
                  v.id === variantId ? { ...v, ...patch } : v
                ),
              }
            : n
        );
      if (recordUndo) commitNodes(updater);
      else setNodes(updater);
    },
    [commitNodes]
  );

  const patchActiveMediaTransform = useCallback(
    (
      layerId: string,
      patch: {
        offsetX?: number;
        offsetY?: number;
        scaleX?: number;
        scaleY?: number;
        skewX?: number;
        rotation?: number;
        flipX?: boolean;
        flipY?: boolean;
      },
      recordUndo = false
    ) => {
      const node = displayedNodesRef.current.find((n) => n.id === layerId);
      if (!node || node.kind !== 'layer') return;
      const clean: typeof patch = {};
      if (patch.offsetX !== undefined) clean.offsetX = Math.round(patch.offsetX * 10) / 10;
      if (patch.offsetY !== undefined) clean.offsetY = Math.round(patch.offsetY * 10) / 10;
      if (patch.scaleX !== undefined) clean.scaleX = Math.round(patch.scaleX * 100) / 100;
      if (patch.scaleY !== undefined) clean.scaleY = Math.round(patch.scaleY * 100) / 100;
      if (patch.skewX !== undefined) clean.skewX = Math.round(patch.skewX * 10) / 10;
      if (patch.rotation !== undefined) clean.rotation = Math.round(patch.rotation * 10) / 10;
      if (patch.flipX !== undefined) clean.flipX = patch.flipX;
      if (patch.flipY !== undefined) clean.flipY = patch.flipY;

      const activeId = node.activeVariantId ?? 'default';
      const oldMedia =
        activeId === 'default'
          ? {
              offsetX: node.baseOffsetX ?? 0,
              offsetY: node.baseOffsetY ?? 0,
              scaleX: node.baseScaleX ?? 1,
              scaleY: node.baseScaleY ?? 1,
              skewX: node.baseSkewX ?? 0,
              rotation: node.baseRotation ?? 0,
              flipX: Boolean(node.baseFlipX),
              flipY: Boolean(node.baseFlipY),
            }
          : (() => {
              const v = node.variants?.find((item) => item.id === activeId);
              return {
                offsetX: v?.offsetX ?? 0,
                offsetY: v?.offsetY ?? 0,
                scaleX: v?.scaleX ?? 1,
                scaleY: v?.scaleY ?? 1,
                skewX: v?.skewX ?? 0,
                rotation: v?.rotation ?? 0,
                flipX: Boolean(v?.flipX),
                flipY: Boolean(v?.flipY),
              };
            })();

      const dOx = clean.offsetX !== undefined ? clean.offsetX - oldMedia.offsetX : 0;
      const dOy = clean.offsetY !== undefined ? clean.offsetY - oldMedia.offsetY : 0;
      const rSx =
        clean.scaleX !== undefined && Math.abs(oldMedia.scaleX) > 0.001
          ? clean.scaleX / oldMedia.scaleX
          : 1;
      const rSy =
        clean.scaleY !== undefined && Math.abs(oldMedia.scaleY) > 0.001
          ? clean.scaleY / oldMedia.scaleY
          : 1;
      const dSkew = clean.skewX !== undefined ? clean.skewX - oldMedia.skewX : 0;
      const dRot = clean.rotation !== undefined ? clean.rotation - oldMedia.rotation : 0;
      const flipXToggled = clean.flipX !== undefined && clean.flipX !== oldMedia.flipX;
      const flipYToggled = clean.flipY !== undefined && clean.flipY !== oldMedia.flipY;

      const syncGroup = node.linkGroupId && node.linkEnabled ? node.linkGroupId : null;
      const updater = (prev: SceneNode[]) =>
        prev.map((n) => {
          if (n.kind !== 'layer') return n;
          const isSelf = n.id === layerId;
          const isPeer = Boolean(
            syncGroup && !isSelf && n.linkGroupId === syncGroup && n.linkEnabled
          );
          if (!isSelf && !isPeer) return n;

          const targetActiveId = n.activeVariantId ?? 'default';
          if (isSelf) {
            if (targetActiveId === 'default') {
              return {
                ...n,
                ...(clean.offsetX !== undefined ? { baseOffsetX: clean.offsetX } : {}),
                ...(clean.offsetY !== undefined ? { baseOffsetY: clean.offsetY } : {}),
                ...(clean.scaleX !== undefined ? { baseScaleX: clean.scaleX } : {}),
                ...(clean.scaleY !== undefined ? { baseScaleY: clean.scaleY } : {}),
                ...(clean.skewX !== undefined ? { baseSkewX: clean.skewX } : {}),
                ...(clean.rotation !== undefined ? { baseRotation: clean.rotation } : {}),
                ...(clean.flipX !== undefined ? { baseFlipX: clean.flipX } : {}),
                ...(clean.flipY !== undefined ? { baseFlipY: clean.flipY } : {}),
              };
            }
            return {
              ...n,
              variants: (n.variants ?? []).map((v) =>
                v.id === targetActiveId ? { ...v, ...clean } : v
              ),
            };
          }

          // Linked peer receives incremental delta so custom offsets/positions stay intact
          const clampS = (v: number) => Math.max(0.1, Math.min(3.5, Math.round(v * 100) / 100));
          if (targetActiveId === 'default') {
            return {
              ...n,
              ...(clean.offsetX !== undefined
                ? { baseOffsetX: Math.round(((n.baseOffsetX ?? 0) + dOx) * 10) / 10 }
                : {}),
              ...(clean.offsetY !== undefined
                ? { baseOffsetY: Math.round(((n.baseOffsetY ?? 0) + dOy) * 10) / 10 }
                : {}),
              ...(clean.scaleX !== undefined ? { baseScaleX: clampS((n.baseScaleX ?? 1) * rSx) } : {}),
              ...(clean.scaleY !== undefined ? { baseScaleY: clampS((n.baseScaleY ?? 1) * rSy) } : {}),
              ...(clean.skewX !== undefined
                ? { baseSkewX: Math.round(((n.baseSkewX ?? 0) + dSkew) * 10) / 10 }
                : {}),
              ...(clean.rotation !== undefined
                ? { baseRotation: Math.round(((n.baseRotation ?? 0) + dRot) * 10) / 10 }
                : {}),
              ...(flipXToggled ? { baseFlipX: !n.baseFlipX } : {}),
              ...(flipYToggled ? { baseFlipY: !n.baseFlipY } : {}),
            };
          }
          return {
            ...n,
            variants: (n.variants ?? []).map((v) =>
              v.id === targetActiveId
                ? {
                    ...v,
                    ...(clean.offsetX !== undefined
                      ? { offsetX: Math.round(((v.offsetX ?? 0) + dOx) * 10) / 10 }
                      : {}),
                    ...(clean.offsetY !== undefined
                      ? { offsetY: Math.round(((v.offsetY ?? 0) + dOy) * 10) / 10 }
                      : {}),
                    ...(clean.scaleX !== undefined ? { scaleX: clampS((v.scaleX ?? 1) * rSx) } : {}),
                    ...(clean.scaleY !== undefined ? { scaleY: clampS((v.scaleY ?? 1) * rSy) } : {}),
                    ...(clean.skewX !== undefined
                      ? { skewX: Math.round(((v.skewX ?? 0) + dSkew) * 10) / 10 }
                      : {}),
                    ...(clean.rotation !== undefined
                      ? { rotation: Math.round(((v.rotation ?? 0) + dRot) * 10) / 10 }
                      : {}),
                    ...(flipXToggled ? { flipX: !v.flipX } : {}),
                    ...(flipYToggled ? { flipY: !v.flipY } : {}),
                  }
                : v
            ),
          };
        });
      if (recordUndo) commitNodes(updater);
      else setNodes(updater);
    },
    [commitNodes]
  );

  const handleUpdateActiveImageOffset = useCallback(
    (layerId: string, offsetX: number, offsetY: number) => {
      patchActiveMediaTransform(layerId, { offsetX, offsetY }, false);
    },
    [patchActiveMediaTransform]
  );

  // Merge one layer (including any variants inside it) straight into another layer's skin collection
  const handleMergeLayerIntoTarget = useCallback(
    (dragId: string, targetId: string) => {
      if (dragId === targetId) return;
      const current = nodesRef.current;
      const dragged = current.find((n) => n.id === dragId && n.kind === 'layer');
      const target = current.find((n) => n.id === targetId && n.kind === 'layer');
      if (!dragged || !target || !dragged.src) return;

      const dragBlob = blobMapRef.current.get(dragged.id);
      if (!dragBlob) return;

      let nextSlot = getNextSlotNumber(target);
      const dx = Math.round((dragged.offsetX ?? 0) - (target.offsetX ?? 0));
      const dy = Math.round((dragged.offsetY ?? 0) - (target.offsetY ?? 0));
      const targetSx = Math.abs(target.scaleX ?? 1) < 0.01 ? 1 : target.scaleX ?? 1;
      const targetSy = Math.abs(target.scaleY ?? 1) < 0.01 ? 1 : target.scaleY ?? 1;
      const relSx = (dragged.scaleX ?? 1) / targetSx;
      const relSy = (dragged.scaleY ?? 1) / targetSy;
      const relSkew = (dragged.skewX ?? 0) - (target.skewX ?? 0);
      const relRot = (dragged.rotation ?? 0) - (target.rotation ?? 0);

      const relFlipX = Boolean(dragged.flipX) !== Boolean(target.flipX);
      const relFlipY = Boolean(dragged.flipY) !== Boolean(target.flipY);

      const mergedVariants: SpriteVariant[] = [];
      const mainVarId = uid('v');
      blobMapRef.current.set(`${targetId}::${mainVarId}`, dragBlob);
      mergedVariants.push({
        id: mainVarId,
        label: dragged.name,
        category: 'other',
        slotNumber: nextSlot++,
        offsetX: (dragged.baseOffsetX ?? 0) + dx,
        offsetY: (dragged.baseOffsetY ?? 0) + dy,
        scaleX: Math.round((dragged.baseScaleX ?? 1) * relSx * 100) / 100,
        scaleY: Math.round((dragged.baseScaleY ?? 1) * relSy * 100) / 100,
        skewX: Math.round(((dragged.baseSkewX ?? 0) + relSkew) * 10) / 10,
        rotation: Math.round(((dragged.baseRotation ?? 0) + relRot) * 10) / 10,
        flipX: Boolean(dragged.baseFlipX) !== relFlipX,
        flipY: Boolean(dragged.baseFlipY) !== relFlipY,
        relativePath: dragged.relativePath,
        src: dragged.src,
        width: dragged.width,
        height: dragged.height,
        contentBounds: dragged.contentBounds,
      });

      if (dragged.variants && dragged.variants.length > 0) {
        for (const v of dragged.variants) {
          const vb = blobMapRef.current.get(`${dragged.id}::${v.id}`);
          if (!vb) continue;
          const newId = uid('v');
          blobMapRef.current.set(`${targetId}::${newId}`, vb);
          mergedVariants.push({
            ...v,
            id: newId,
            slotNumber: nextSlot++,
            offsetX: (v.offsetX ?? 0) + dx,
            offsetY: (v.offsetY ?? 0) + dy,
            scaleX: Math.round((v.scaleX ?? 1) * relSx * 100) / 100,
            scaleY: Math.round((v.scaleY ?? 1) * relSy * 100) / 100,
            skewX: Math.round(((v.skewX ?? 0) + relSkew) * 10) / 10,
            rotation: Math.round(((v.rotation ?? 0) + relRot) * 10) / 10,
            flipX: Boolean(v.flipX) !== relFlipX,
            flipY: Boolean(v.flipY) !== relFlipY,
          });
        }
      }

      pushSnapshot(current, clipsRef.current);
      setNodes((prev) =>
        prev
          .filter((n) => n.id !== dragId)
          .map((n) =>
            n.id === targetId
              ? {
                  ...n,
                  variants: [...(n.variants ?? []), ...mergedVariants],
                  activeVariantId: mainVarId,
                }
              : n
          )
      );
      setClips((prev) => pruneDeletedNodesFromClips(prev, new Set([dragId])));
      setSelectedIds([targetId]);
      setPrimarySelectedId(targetId);
      showNotice(
        `Đã gộp "${dragged.name}" vào "${target.name}" (ảnh số #${mergedVariants[0].slotNumber}).`
      );
    },
    [pushSnapshot, showNotice]
  );

  // Extract a skin variant image back out as its own standalone Layer
  const handleExtractVariantToLayer = useCallback(
    (layerId: string, variantId: string) => {
      const parentLayer = nodesRef.current.find((n) => n.id === layerId && n.kind === 'layer');
      const variant = parentLayer?.variants?.find((v) => v.id === variantId);
      if (!parentLayer || !variant || !variant.src) return;
      const vBlob = blobMapRef.current.get(`${layerId}::${variantId}`);
      if (!vBlob) return;

      const newLayerId = uid('l');
      blobMapRef.current.set(newLayerId, vBlob);
      const newLayer: SceneNode = {
        id: newLayerId,
        kind: 'layer',
        name: variant.label,
        parentId: parentLayer.parentId,
        visible: true,
        opacity: 1,
        rotation: parentLayer.rotation + (variant.rotation ?? 0),
        offsetX: (parentLayer.offsetX ?? 0) + (variant.offsetX ?? 0),
        offsetY: (parentLayer.offsetY ?? 0) + (variant.offsetY ?? 0),
        scaleX: Math.round((parentLayer.scaleX ?? 1) * (variant.scaleX ?? 1) * 100) / 100,
        scaleY: Math.round((parentLayer.scaleY ?? 1) * (variant.scaleY ?? 1) * 100) / 100,
        skewX: Math.round(((parentLayer.skewX ?? 0) + (variant.skewX ?? 0)) * 10) / 10,
        flipX: Boolean(parentLayer.flipX) !== Boolean(variant.flipX),
        flipY: Boolean(parentLayer.flipY) !== Boolean(variant.flipY),
        relativePath: variant.relativePath ?? `${variant.label}.png`,
        src: variant.src,
        width: variant.width ?? parentLayer.width,
        height: variant.height ?? parentLayer.height,
        contentBounds: variant.contentBounds,
      };

      pushSnapshot(nodesRef.current, clipsRef.current);
      setNodes((prev) => {
        const updated = prev.map((n) => {
          if (n.id !== layerId) return n;
          const rest = (n.variants ?? []).filter((v) => v.id !== variantId);
          return {
            ...n,
            variants: rest.length > 0 ? rest : undefined,
            activeVariantId: n.activeVariantId === variantId ? 'default' : n.activeVariantId,
          };
        });
        return [...updated, newLayer];
      });
      setSelectedIds([newLayerId]);
      setPrimarySelectedId(newLayerId);
      showNotice(`Đã tách "${variant.label}" ra thành layer riêng.`);
    },
    [pushSnapshot, showNotice]
  );

  // Copy & Paste selected layer(s) or full Group trees (Ctrl+C / Ctrl+V)
  const handleCopySelected = useCallback(() => {
    const sel = selectedIds.length > 0 ? selectedIds : primarySelectedId ? [primarySelectedId] : [];
    if (sel.length === 0) return;
    const all = nodesRef.current;
    const selSet = new Set(sel);
    const topRoots = all.filter((n) => {
      if (!selSet.has(n.id)) return false;
      let p = n.parentId;
      const visited = new Set<string>();
      while (p && !visited.has(p)) {
        visited.add(p);
        if (selSet.has(p)) return false;
        p = all.find((x) => x.id === p)?.parentId ?? null;
      }
      return true;
    });
    if (topRoots.length === 0) return;

    const includedIds = new Set<string>();
    for (const r of topRoots) {
      for (const sid of collectSubtreeIds(all, r.id)) includedIds.add(sid);
    }

    const copiedNodes = all
      .filter((n) => includedIds.has(n.id))
      .map((n) => ({
        ...n,
        bone: n.bone ? { ...n.bone } : undefined,
        variants: n.variants ? n.variants.map((v) => ({ ...v })) : undefined,
      }));
    const copiedBlobs = new Map<string, Blob>();
    for (const n of copiedNodes) {
      if (n.kind === 'layer') {
        const b = blobMapRef.current.get(n.id);
        if (b) copiedBlobs.set(n.id, b);
        for (const v of n.variants ?? []) {
          const vb = blobMapRef.current.get(`${n.id}::${v.id}`);
          if (vb) copiedBlobs.set(`${n.id}::${v.id}`, vb);
        }
      }
    }

    clipboardRef.current = {
      rootIds: topRoots.map((r) => r.id),
      nodes: copiedNodes,
      blobs: copiedBlobs,
    };
    setHasClipboard(true);
    showNotice(`Đã sao chép ${topRoots.length} mục (Ctrl+V để dán).`);
  }, [primarySelectedId, selectedIds, showNotice]);

  const handlePasteClipboard = useCallback(() => {
    const clip = clipboardRef.current;
    if (!clip || clip.nodes.length === 0) return;

    const current = nodesRef.current;
    const idMap = new Map<string, string>();
    const linkGroupMap = new Map<string, string>();
    const origLinkAssign = new Map<string, { linkGroupId: string; linkEnabled: boolean }>();

    for (const n of clip.nodes) {
      idMap.set(n.id, uid(n.kind === 'group' ? 'g' : 'l'));
      const liveOrig = current.find((x) => x.id === n.id);
      const existingLg = liveOrig?.linkGroupId ?? n.linkGroupId;
      const lg = existingLg ?? uid('lk');
      linkGroupMap.set(n.id, lg);
      if (liveOrig && !liveOrig.linkGroupId) {
        origLinkAssign.set(liveOrig.id, { linkGroupId: lg, linkEnabled: false });
      }
    }
    const rootSet = new Set(clip.rootIds);

    const clones: SceneNode[] = clip.nodes.map((n) => {
      const newId = idMap.get(n.id)!;
      const isRoot = rootSet.has(n.id);
      const nextParentId =
        !isRoot && n.parentId && idMap.has(n.parentId) ? idMap.get(n.parentId)! : n.parentId;
      const liveOrig = current.find((x) => x.id === n.id);
      const linkGroupId = linkGroupMap.get(n.id)!;
      const linkEnabled = Boolean(liveOrig?.linkEnabled);

      if (n.kind === 'layer') {
        const baseBlob = clip.blobs.get(n.id);
        if (baseBlob) blobMapRef.current.set(newId, baseBlob);
        let nextActive = n.activeVariantId;
        const clonedVariants = (n.variants ?? []).map((v) => {
          const newVarId = uid('v');
          const vb = clip.blobs.get(`${n.id}::${v.id}`);
          if (vb) blobMapRef.current.set(`${newId}::${newVarId}`, vb);
          if (n.activeVariantId === v.id) nextActive = newVarId;
          return { ...v, id: newVarId };
        });
        return {
          ...n,
          id: newId,
          name: isRoot ? `${n.name} (bản sao)` : n.name,
          parentId: nextParentId,
          offsetX: isRoot ? (n.offsetX ?? 0) + 16 : n.offsetX ?? 0,
          offsetY: isRoot ? (n.offsetY ?? 0) + 16 : n.offsetY ?? 0,
          linkGroupId,
          linkEnabled,
          bone: n.bone ? { ...n.bone } : undefined,
          variants: clonedVariants.length > 0 ? clonedVariants : undefined,
          activeVariantId: nextActive,
        };
      }

      return {
        ...n,
        id: newId,
        name: isRoot ? `${n.name} (bản sao)` : n.name,
        parentId: nextParentId,
        offsetX: isRoot ? (n.offsetX ?? 0) + 16 : n.offsetX ?? 0,
        offsetY: isRoot ? (n.offsetY ?? 0) + 16 : n.offsetY ?? 0,
        linkGroupId,
        linkEnabled,
        bone: n.bone ? { ...n.bone } : undefined,
      };
    });

    const newRootIds = clip.rootIds.map((oldId) => idMap.get(oldId)!);
    commitNodes((prev) => [
      ...prev.map((n) => {
        const assign = origLinkAssign.get(n.id);
        return assign ? { ...n, ...assign } : n;
      }),
      ...clones,
    ]);
    setSelectedIds(newRootIds);
    setPrimarySelectedId(newRootIds[newRootIds.length - 1] ?? null);
    showNotice(`Đã dán ${newRootIds.length} bản sao (bấm nút Liên kết để đồng bộ chỉnh sửa).`);
  }, [commitNodes, showNotice]);

  // One-click duplicate that copies and immediately pastes a linked-ready copy offset by (+16, +16)
  const handleDuplicateSelected = useCallback(() => {
    const sel = selectedIds.length > 0 ? selectedIds : primarySelectedId ? [primarySelectedId] : [];
    if (sel.length === 0) return;
    handleCopySelected();
    // Copy sets clipboardRef synchronously, so paste immediately right after
    handlePasteClipboard();
  }, [handleCopySelected, handlePasteClipboard, primarySelectedId, selectedIds]);

  // Toggle sync linking on selected node(s) — multi-select links all selected together immediately!
  const handleToggleLink = useCallback(() => {
    const sel = selectedIds.length > 0 ? selectedIds : primarySelectedId ? [primarySelectedId] : [];
    if (sel.length === 0) return;
    const all = nodesRef.current;
    const selNodes = all.filter((n) => sel.includes(n.id));
    if (selNodes.length === 0) return;

    const distinctGroups = new Set(selNodes.map((n) => n.linkGroupId).filter(Boolean));
    // Multi-select linking: if 2+ items aren't already in one shared group, join them together and turn ON
    if (selNodes.length > 1 && (distinctGroups.size !== 1 || selNodes.some((n) => !n.linkGroupId))) {
      const targetLg = selNodes.find((n) => n.linkGroupId)?.linkGroupId ?? uid('lk');
      const selSet = new Set(sel);
      commitNodes((prev) =>
        prev.map((n) =>
          selSet.has(n.id) || (n.linkGroupId && distinctGroups.has(n.linkGroupId))
            ? { ...n, linkGroupId: targetLg, linkEnabled: true }
            : n
        )
      );
      showNotice(`Đã bật liên kết cho ${selNodes.length} mục — sửa 1 cái, các cái khác sẽ theo.`);
      return;
    }

    // Single node (or already same group): toggle linkEnabled across its link group AND linked descendants if group
    const primary = selNodes[0];
    const targetGroups = new Set<string>();
    if (primary.linkGroupId) targetGroups.add(primary.linkGroupId);
    if (primary.kind === 'group') {
      for (const child of getDescendantLayers(all, primary.id)) {
        if (child.linkGroupId) targetGroups.add(child.linkGroupId);
      }
    }
    if (targetGroups.size === 0) {
      showNotice('Hãy Nhân bản / Dán hoặc chọn nhiều mục rồi bấm Liên kết.');
      return;
    }

    const anyEnabled = all.some(
      (n) => n.linkGroupId && targetGroups.has(n.linkGroupId) && n.linkEnabled
    );
    const nextEnabled = !anyEnabled;
    commitNodes((prev) =>
      prev.map((n) =>
        n.linkGroupId && targetGroups.has(n.linkGroupId)
          ? { ...n, linkEnabled: nextEnabled }
          : n
      )
    );
    showNotice(
      nextEnabled
        ? 'Đã BẬT liên kết — di chuyển, phóng to hoặc sửa ảnh sẽ đồng bộ theo nhau.'
        : 'Đã TẮT liên kết — chỉnh sửa riêng từng bản.'
    );
  }, [commitNodes, primarySelectedId, selectedIds, showNotice]);

  // Detach a single item (and descendants if group) completely from its link group
  const handleUnlinkNode = useCallback(
    (id: string) => {
      const ids = collectSubtreeIds(nodesRef.current, id);
      commitNodes((prev) =>
        prev.map((n) =>
          ids.has(n.id) ? { ...n, linkGroupId: undefined, linkEnabled: undefined } : n
        )
      );
      showNotice('Đã gỡ liên kết khỏi bản này.');
    },
    [commitNodes, showNotice]
  );

  const handleDeleteVariant = useCallback(
    (layerId: string, variantId: string) => {
      commitNodes((prev) =>
        prev.map((n) => {
          if (n.id !== layerId) return n;
          const nextVariants = (n.variants ?? []).filter((v) => v.id !== variantId);
          return {
            ...n,
            variants: nextVariants.length > 0 ? nextVariants : undefined,
            activeVariantId:
              n.activeVariantId === variantId ? 'default' : n.activeVariantId,
          };
        })
      );
      setClips((prev) =>
        prev.map((c) => ({
          ...c,
          keyframes: c.keyframes.map((kf) => {
            const pose = kf.nodes[layerId];
            if (!pose || pose.variantId !== variantId) return kf;
            return {
              ...kf,
              nodes: {
                ...kf.nodes,
                [layerId]: { ...pose, variantId: 'default' },
              },
            };
          }),
        }))
      );
      showNotice('Đã xóa ảnh khỏi kho.');
    },
    [commitNodes, showNotice]
  );

  // Import sliced transparent PNG sprites directly as new rig layers (neatly laid out so none pile invisibly)
  const handleImportSlicedAsLayers = useCallback(
    (sprites: ExtractedSprite[]) => {
      if (sprites.length === 0) return;
      const wasEmpty = nodesRef.current.length === 0;
      const cols = Math.max(1, Math.ceil(Math.sqrt(sprites.length)));
      const cellW = Math.max(...sprites.map((s) => s.width)) + 24;
      const cellH = Math.max(...sprites.map((s) => s.height)) + 24;

      const added: SceneNode[] = sprites.map((s, idx) => {
        const src = URL.createObjectURL(s.blob);
        const id = uid('l');
        objectUrlsRef.current.push(src);
        blobMapRef.current.set(id, s.blob);
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        return {
          id,
          kind: 'layer',
          name: s.label,
          parentId: null,
          visible: true,
          opacity: 1,
          rotation: 0,
          offsetX: sprites.length > 1 ? col * cellW : 0,
          offsetY: sprites.length > 1 ? row * cellH : 0,
          relativePath: `${s.label}.png`,
          src,
          width: s.width,
          height: s.height,
          contentBounds: s.contentBounds,
        };
      });

      commitNodes((prev) => [...prev, ...added]);
      const lastId = added[added.length - 1].id;
      setSelectedIds([lastId]);
      setPrimarySelectedId(lastId);
      if (wasEmpty) setFitTrigger((n) => n + 1);
      showNotice(`Đã tách và thêm ${added.length} layer PNG trong suốt!`);
    },
    [commitNodes, showNotice]
  );

  // Import sliced transparent PNG sprites straight into an existing layer's variant states
  const handleImportSlicedAsVariants = useCallback(
    (layerId: string, sprites: ExtractedSprite[], category: SpriteVariantCategory) => {
      if (sprites.length === 0) return;
      const targetLayer = nodesRef.current.find((n) => n.id === layerId && n.kind === 'layer');
      let nextSlot = targetLayer ? getNextSlotNumber(targetLayer) : 2;
      const added: SpriteVariant[] = sprites.map((s) => {
        const src = URL.createObjectURL(s.blob);
        const id = uid('v');
        objectUrlsRef.current.push(src);
        blobMapRef.current.set(`${layerId}::${id}`, s.blob);
        return {
          id,
          label: s.label,
          category,
          slotNumber: nextSlot++,
          offsetX: 0,
          offsetY: 0,
          relativePath: `${s.label}.png`,
          src,
          width: s.width,
          height: s.height,
          contentBounds: s.contentBounds,
        };
      });

      commitNodes((prev) =>
        prev.map((n) =>
          n.id === layerId
            ? { ...n, variants: [...(n.variants ?? []), ...added] }
            : n
        )
      );
      setSelectedIds([layerId]);
      setPrimarySelectedId(layerId);
      showNotice(`Đã thêm ${added.length} ảnh đã tách nền vào kho của layer!`);
    },
    [commitNodes, showNotice]
  );

  // Open unified Chỉnh ảnh modal for a layer's active image or a specific skin slot
  const handleOpenImageEditor = useCallback(
    (layerId: string, variantId?: string, initialTool: ImageEditorTool = 'erase') => {
      const layer = nodesRef.current.find((n) => n.id === layerId && n.kind === 'layer');
      if (!layer) return;
      const slots = getLayerImageSlots(layer);
      const chosenId = variantId ?? layer.activeVariantId ?? 'default';
      const slot = slots.find((s) => s.variantId === chosenId) ?? slots[0];
      if (!slot || !slot.src || slot.width <= 0 || slot.height <= 0) return;
      setIsPlaying(false);
      setEditorTarget({
        layerId: layer.id,
        variantId: slot.variantId,
        name: slots.length > 1 ? `${layer.name} (#${slot.slotNumber})` : layer.name,
        src: slot.src,
        width: slot.width,
        height: slot.height,
        contentBounds: slot.contentBounds,
      });
      setEditorInitialTool(initialTool);
      setSlicerModalOpen(true);
    },
    []
  );

  const computeCroppedOffset = (
    oldMedia: {
      offsetX: number;
      offsetY: number;
      scaleX: number;
      scaleY: number;
      skewX: number;
      rotation: number;
      flipX?: boolean;
      flipY?: boolean;
      width: number;
      height: number;
      contentBounds?: { x: number; y: number; width: number; height: number };
    },
    result: ImageEditSaveResult
  ) => {
    const oldPiv = getMediaPivot(oldMedia);
    const cOld = { x: result.cropX + result.width / 2, y: result.cropY + result.height / 2 };
    const cInNode = applyNodeTransform(cOld.x, cOld.y, oldPiv, oldMedia);
    const newPiv = getMediaPivot({
      contentBounds: result.contentBounds,
      width: result.width,
      height: result.height,
    });
    const rawNew = applyNodeTransform(result.width / 2, result.height / 2, newPiv, {
      offsetX: 0,
      offsetY: 0,
      scaleX: oldMedia.scaleX,
      scaleY: oldMedia.scaleY,
      skewX: oldMedia.skewX,
      rotation: oldMedia.rotation,
      flipX: oldMedia.flipX,
      flipY: oldMedia.flipY,
    });
    return {
      offsetX: Math.round((cInNode.x - rawNew.x) * 10) / 10,
      offsetY: Math.round((cInNode.y - rawNew.y) * 10) / 10,
    };
  };

  // Save edited/cropped/erased image back into layer or variant in-place while preserving exact rig position
  const handleSaveEditedLayer = useCallback(
    (target: ImageEditTarget, result: ImageEditSaveResult) => {
      const layer = nodesRef.current.find((n) => n.id === target.layerId && n.kind === 'layer');
      if (!layer) return;
      const newSrc = URL.createObjectURL(result.blob);
      objectUrlsRef.current.push(newSrc);

      const linkedPeers =
        layer.linkGroupId && layer.linkEnabled
          ? nodesRef.current.filter(
              (n) =>
                n.id !== layer.id &&
                n.kind === 'layer' &&
                n.linkGroupId === layer.linkGroupId &&
                n.linkEnabled
            )
          : [];

      const isBase = target.variantId === 'default';
      if (isBase) {
        blobMapRef.current.set(layer.id, result.blob);
        for (const p of linkedPeers) blobMapRef.current.set(p.id, result.blob);
        const oldMedia = {
          offsetX: layer.baseOffsetX ?? 0,
          offsetY: layer.baseOffsetY ?? 0,
          scaleX: layer.baseScaleX ?? 1,
          scaleY: layer.baseScaleY ?? 1,
          skewX: layer.baseSkewX ?? 0,
          rotation: layer.baseRotation ?? 0,
          flipX: layer.baseFlipX ?? false,
          flipY: layer.baseFlipY ?? false,
          width: layer.width ?? result.width,
          height: layer.height ?? result.height,
          contentBounds: layer.contentBounds,
        };
        const newOff = computeCroppedOffset(oldMedia, result);
        const peerIds = new Set(linkedPeers.map((p) => p.id));
        commitNodes((prev) =>
          prev.map((n) => {
            if (n.id === layer.id) {
              return {
                ...n,
                src: newSrc,
                width: result.width,
                height: result.height,
                contentBounds: result.contentBounds,
                baseOffsetX: newOff.offsetX,
                baseOffsetY: newOff.offsetY,
              };
            }
            if (peerIds.has(n.id)) {
              const pOld = {
                offsetX: n.baseOffsetX ?? 0,
                offsetY: n.baseOffsetY ?? 0,
                scaleX: n.baseScaleX ?? 1,
                scaleY: n.baseScaleY ?? 1,
                skewX: n.baseSkewX ?? 0,
                rotation: n.baseRotation ?? 0,
                flipX: n.baseFlipX ?? false,
                flipY: n.baseFlipY ?? false,
                width: n.width ?? result.width,
                height: n.height ?? result.height,
                contentBounds: n.contentBounds,
              };
              const pOff = computeCroppedOffset(pOld, result);
              return {
                ...n,
                src: newSrc,
                width: result.width,
                height: result.height,
                contentBounds: result.contentBounds,
                baseOffsetX: pOff.offsetX,
                baseOffsetY: pOff.offsetY,
              };
            }
            return n;
          })
        );
      } else {
        const variant = layer.variants?.find((v) => v.id === target.variantId);
        if (!variant) return;
        blobMapRef.current.set(`${layer.id}::${variant.id}`, result.blob);
        const oldMedia = {
          offsetX: variant.offsetX ?? 0,
          offsetY: variant.offsetY ?? 0,
          scaleX: variant.scaleX ?? 1,
          scaleY: variant.scaleY ?? 1,
          skewX: variant.skewX ?? 0,
          rotation: variant.rotation ?? 0,
          flipX: variant.flipX ?? false,
          flipY: variant.flipY ?? false,
          width: variant.width ?? layer.width ?? result.width,
          height: variant.height ?? layer.height ?? result.height,
          contentBounds: variant.contentBounds,
        };
        const newOff = computeCroppedOffset(oldMedia, result);
        const peerIds = new Set(linkedPeers.map((p) => p.id));
        const matchSlot = variant.slotNumber;
        for (const p of linkedPeers) {
          const pv = p.variants?.find((x) =>
            matchSlot !== undefined ? x.slotNumber === matchSlot : x.label === variant.label
          );
          if (pv) blobMapRef.current.set(`${p.id}::${pv.id}`, result.blob);
        }
        commitNodes((prev) =>
          prev.map((n) => {
            if (n.id === layer.id) {
              return {
                ...n,
                variants: (n.variants ?? []).map((v) =>
                  v.id === variant.id
                    ? {
                        ...v,
                        src: newSrc,
                        width: result.width,
                        height: result.height,
                        contentBounds: result.contentBounds,
                        offsetX: newOff.offsetX,
                        offsetY: newOff.offsetY,
                      }
                    : v
                ),
              };
            }
            if (peerIds.has(n.id)) {
              return {
                ...n,
                variants: (n.variants ?? []).map((v) => {
                  const isMatch =
                    matchSlot !== undefined
                      ? v.slotNumber === matchSlot
                      : v.label === variant.label;
                  if (!isMatch) return v;
                  const pOff = computeCroppedOffset(
                    {
                      offsetX: v.offsetX ?? 0,
                      offsetY: v.offsetY ?? 0,
                      scaleX: v.scaleX ?? 1,
                      scaleY: v.scaleY ?? 1,
                      skewX: v.skewX ?? 0,
                      rotation: v.rotation ?? 0,
                      flipX: v.flipX ?? false,
                      flipY: v.flipY ?? false,
                      width: v.width ?? n.width ?? result.width,
                      height: v.height ?? n.height ?? result.height,
                      contentBounds: v.contentBounds,
                    },
                    result
                  );
                  return {
                    ...v,
                    src: newSrc,
                    width: result.width,
                    height: result.height,
                    contentBounds: result.contentBounds,
                    offsetX: pOff.offsetX,
                    offsetY: pOff.offsetY,
                  };
                }),
              };
            }
            return n;
          })
        );
      }
      showNotice(
        linkedPeers.length > 0
          ? `Đã lưu ảnh đã chỉnh (đồng bộ ${linkedPeers.length + 1} bản liên kết).`
          : `Đã lưu ảnh đã chỉnh (${result.width}×${result.height}px) vào layer.`
      );
    },
    [commitNodes, showNotice]
  );

  // Extract the cropped region into a brand-new standalone layer (optionally erasing it from source)
  const handleCropExtractLayer = useCallback(
    (target: ImageEditTarget | null, result: ImageEditSaveResult) => {
      if (!target) {
        const wasEmpty = nodesRef.current.length === 0;
        const newSrc = URL.createObjectURL(result.blob);
        objectUrlsRef.current.push(newSrc);
        const newLayerId = uid('l');
        blobMapRef.current.set(newLayerId, result.blob);
        const newLayer: SceneNode = {
          id: newLayerId,
          kind: 'layer',
          name: `Ảnh cắt ${nodesRef.current.filter((n) => n.kind === 'layer').length + 1}`,
          parentId: null,
          visible: true,
          opacity: 1,
          rotation: 0,
          offsetX: 0,
          offsetY: 0,
          relativePath: 'crop.png',
          src: newSrc,
          width: result.width,
          height: result.height,
          contentBounds: result.contentBounds,
        };
        commitNodes((prev) => [...prev, newLayer]);
        setSelectedIds([newLayerId]);
        setPrimarySelectedId(newLayerId);
        if (wasEmpty) setFitTrigger((n) => n + 1);
        showNotice(`Đã thêm vùng cắt "${newLayer.name}" thành layer mới.`);
        return;
      }
      const layer = nodesRef.current.find((n) => n.id === target.layerId && n.kind === 'layer');
      if (!layer) return;

      const isBase = target.variantId === 'default';
      const variant = !isBase ? layer.variants?.find((v) => v.id === target.variantId) : undefined;
      if (!isBase && !variant) return;

      const oldMedia = isBase
        ? {
            offsetX: layer.baseOffsetX ?? 0,
            offsetY: layer.baseOffsetY ?? 0,
            scaleX: layer.baseScaleX ?? 1,
            scaleY: layer.baseScaleY ?? 1,
            skewX: layer.baseSkewX ?? 0,
            rotation: layer.baseRotation ?? 0,
            flipX: layer.baseFlipX ?? false,
            flipY: layer.baseFlipY ?? false,
            width: layer.width ?? result.width,
            height: layer.height ?? result.height,
            contentBounds: layer.contentBounds,
          }
        : {
            offsetX: variant!.offsetX ?? 0,
            offsetY: variant!.offsetY ?? 0,
            scaleX: variant!.scaleX ?? 1,
            scaleY: variant!.scaleY ?? 1,
            skewX: variant!.skewX ?? 0,
            rotation: variant!.rotation ?? 0,
            flipX: variant!.flipX ?? false,
            flipY: variant!.flipY ?? false,
            width: variant!.width ?? layer.width ?? result.width,
            height: variant!.height ?? layer.height ?? result.height,
            contentBounds: variant!.contentBounds,
          };

      const newOff = computeCroppedOffset(oldMedia, result);
      const newSrc = URL.createObjectURL(result.blob);
      objectUrlsRef.current.push(newSrc);
      const newLayerId = uid('l');
      blobMapRef.current.set(newLayerId, result.blob);

      const newLayer: SceneNode = {
        id: newLayerId,
        kind: 'layer',
        name: `${layer.name} (cắt)`,
        parentId: layer.parentId,
        visible: true,
        opacity: 1,
        rotation: Math.round((layer.rotation + oldMedia.rotation) * 10) / 10,
        offsetX: Math.round(((layer.offsetX ?? 0) + newOff.offsetX) * 10) / 10,
        offsetY: Math.round(((layer.offsetY ?? 0) + newOff.offsetY) * 10) / 10,
        scaleX: Math.round((layer.scaleX ?? 1) * oldMedia.scaleX * 100) / 100,
        scaleY: Math.round((layer.scaleY ?? 1) * oldMedia.scaleY * 100) / 100,
        skewX: Math.round(((layer.skewX ?? 0) + oldMedia.skewX) * 10) / 10,
        flipX: Boolean(layer.flipX) !== Boolean(oldMedia.flipX),
        flipY: Boolean(layer.flipY) !== Boolean(oldMedia.flipY),
        relativePath: `${layer.name}_cut.png`,
        src: newSrc,
        width: result.width,
        height: result.height,
        contentBounds: result.contentBounds,
      };

      let cutoutSrc: string | undefined;
      if (result.cutoutSourceBlob) {
        cutoutSrc = URL.createObjectURL(result.cutoutSourceBlob);
        objectUrlsRef.current.push(cutoutSrc);
        if (isBase) {
          blobMapRef.current.set(layer.id, result.cutoutSourceBlob);
        } else {
          blobMapRef.current.set(`${layer.id}::${variant!.id}`, result.cutoutSourceBlob);
        }
      }

      commitNodes((prev) => {
        const mapped = prev.map((n) => {
          if (n.id !== layer.id || !cutoutSrc) return n;
          if (isBase) {
            return {
              ...n,
              src: cutoutSrc,
              contentBounds: result.cutoutSourceBounds ?? n.contentBounds,
            };
          }
          return {
            ...n,
            variants: (n.variants ?? []).map((v) =>
              v.id === variant!.id
                ? {
                    ...v,
                    src: cutoutSrc,
                    contentBounds: result.cutoutSourceBounds ?? v.contentBounds,
                  }
                : v
            ),
          };
        });
        const idx = mapped.findIndex((n) => n.id === layer.id);
        if (idx >= 0) mapped.splice(idx + 1, 0, newLayer);
        else mapped.push(newLayer);
        return mapped;
      });
      setSelectedIds([newLayerId]);
      setPrimarySelectedId(newLayerId);
      showNotice(
        cutoutSrc
          ? `Đã cắt tách "${newLayer.name}" và xóa vùng cũ khỏi ảnh gốc.`
          : `Đã sao cắt "${newLayer.name}" thành layer riêng.`
      );
    },
    [commitNodes, showNotice]
  );

  const handleGroupSelected = useCallback(() => {
    if (selectedIds.length === 0) return;

    const groupId = uid('g');
    commitNodes((prev) => {
      const selSet = new Set(selectedIds);
      const topSelected = prev.filter((n) => {
        if (!selSet.has(n.id)) return false;
        let p = n.parentId;
        const visited = new Set<string>();
        while (p && !visited.has(p)) {
          visited.add(p);
          if (selSet.has(p)) return false;
          p = prev.find((x) => x.id === p)?.parentId ?? null;
        }
        return true;
      });
      if (topSelected.length === 0) return prev;

      const targetParentId = topSelected[topSelected.length - 1].parentId;
      const topIds = new Set(topSelected.map((n) => n.id));
      const existingGroups = prev.filter((n) => n.kind === 'group').length;

      const groupNode: SceneNode = {
        id: groupId,
        kind: 'group',
        name: `Group ${existingGroups + 1}`,
        parentId: targetParentId,
        visible: true,
        opacity: 1,
        rotation: 0,
        expanded: true,
      };

      let insertIndex = -1;
      prev.forEach((n, idx) => {
        if (topIds.has(n.id) && idx > insertIndex) insertIndex = idx;
      });

      const updated = prev.map((n) =>
        topIds.has(n.id) ? { ...n, parentId: groupId } : n
      );
      updated.splice(insertIndex + 1, 0, groupNode);
      return updated;
    });

    setSelectedIds([groupId]);
    setPrimarySelectedId(groupId);
    showNotice('Đã gộp thành Group! Vẽ xương lên Group để xoay cả cụm.');
  }, [commitNodes, selectedIds, showNotice]);

  const handleUngroup = useCallback(
    (groupId: string) => {
      commitNodes((prev) => {
        const group = prev.find((n) => n.id === groupId && n.kind === 'group');
        if (!group) return prev;
        return prev
          .filter((n) => n.id !== groupId)
          .map((n) => (n.parentId === groupId ? { ...n, parentId: group.parentId } : n));
      });
      setSelectedIds([]);
      setPrimarySelectedId(null);
      showNotice('Đã bỏ gộp Group.');
    },
    [commitNodes, showNotice]
  );

  const handleMoveSibling = useCallback(
    (id: string, direction: 'up' | 'down') => {
      commitNodes((prev) => {
        const target = prev.find((n) => n.id === id);
        if (!target) return prev;
        const siblingIndices: number[] = [];
        prev.forEach((n, idx) => {
          if (n.parentId === target.parentId) siblingIndices.push(idx);
        });
        const curPos = siblingIndices.indexOf(prev.findIndex((n) => n.id === id));
        if (curPos === -1) return prev;
        const swapPos = direction === 'up' ? curPos + 1 : curPos - 1;
        if (swapPos < 0 || swapPos >= siblingIndices.length) return prev;

        const idxA = siblingIndices[curPos];
        const idxB = siblingIndices[swapPos];
        const next = [...prev];
        const temp = next[idxA];
        next[idxA] = next[idxB];
        next[idxB] = temp;
        return next;
      });
    },
    [commitNodes]
  );

  const handleDropNode = useCallback(
    (dragId: string, targetId: string, mode: 'before' | 'inside') => {
      if (dragId === targetId) return;
      commitNodes((prev) => {
        const dragged = prev.find((n) => n.id === dragId);
        const target = prev.find((n) => n.id === targetId);
        if (!dragged || !target) return prev;
        if (dragged.kind === 'group' && isDescendantOf(prev, targetId, dragId)) {
          return prev;
        }

        const nextParentId =
          mode === 'inside' && target.kind === 'group' ? target.id : target.parentId;
        const without = prev.filter((n) => n.id !== dragId);
        const updatedDragged: SceneNode = { ...dragged, parentId: nextParentId };

        if (mode === 'inside' && target.kind === 'group') {
          const next = without.map((n) =>
            n.id === target.id ? { ...n, expanded: true } : n
          );
          next.push(updatedDragged);
          return next;
        }

        const targetIdx = without.findIndex((n) => n.id === targetId);
        if (targetIdx === -1) return prev;
        without.splice(targetIdx + 1, 0, updatedDragged);
        return without;
      });
    },
    [commitNodes]
  );

  // Live drag lifecycle helpers so dragging creates exactly ONE undo step
  const handleBeginInteraction = useCallback(() => {
    dragSnapshotRef.current = {
      nodes: nodesRef.current,
      clips: clipsRef.current,
    };
  }, []);

  const handleEndInteraction = useCallback(
    (didChange: boolean) => {
      if (didChange && dragSnapshotRef.current) {
        pushSnapshot(dragSnapshotRef.current.nodes, dragSnapshotRef.current.clips);
      }
      dragSnapshotRef.current = null;
    },
    [pushSnapshot]
  );

  // Unified helper: applies pose edits to keyframe (when animating & autoKey or node already keyed) or rest pose
  const applyNodePoseChange = useCallback(
    (
      id: string,
      patch: Partial<NodeKeyframePose>,
      recordUndo = false
    ) => {
      const dispNode = displayedNodesRef.current.find((n) => n.id === id);
      if (!dispNode) return;
      const nextPose: NodeKeyframePose = {
        rotation: Math.round((patch.rotation ?? dispNode.rotation) * 10) / 10,
        offsetX: Math.round((patch.offsetX ?? (dispNode.offsetX ?? 0)) * 10) / 10,
        offsetY: Math.round((patch.offsetY ?? (dispNode.offsetY ?? 0)) * 10) / 10,
        scaleX: Math.round((patch.scaleX ?? (dispNode.scaleX ?? 1)) * 100) / 100,
        scaleY: Math.round((patch.scaleY ?? (dispNode.scaleY ?? 1)) * 100) / 100,
        skewX: Math.round((patch.skewX ?? (dispNode.skewX ?? 0)) * 10) / 10,
        ...(patch.variantId !== undefined
          ? { variantId: patch.variantId }
          : {}),
      };

      const curClipId = activeClipIdRef.current;
      const curClip = curClipId
        ? clipsRef.current.find((c) => c.id === curClipId) ?? null
        : null;
      const nodeHasKeys = curClip ? getNodeKeyframeTimes(curClip, id).length > 0 : false;
      const writeToKey = Boolean(
        animOpenRef.current && curClip && (autoKeyRef.current || nodeHasKeys)
      );

      // Compute incremental deltas so active linked peers stay offset/aligned while moving & scaling together
      const dRot = nextPose.rotation - dispNode.rotation;
      const dOx = nextPose.offsetX - (dispNode.offsetX ?? 0);
      const dOy = nextPose.offsetY - (dispNode.offsetY ?? 0);
      const oldSx = dispNode.scaleX ?? 1;
      const oldSy = dispNode.scaleY ?? 1;
      const rSx = Math.abs(oldSx) > 0.001 ? (nextPose.scaleX ?? 1) / oldSx : 1;
      const rSy = Math.abs(oldSy) > 0.001 ? (nextPose.scaleY ?? 1) / oldSy : 1;
      const dSkew = (nextPose.skewX ?? 0) - (dispNode.skewX ?? 0);
      const syncGroup = dispNode.linkGroupId && dispNode.linkEnabled ? dispNode.linkGroupId : null;
      const clampS = (v: number) => Math.max(0.1, Math.min(3.5, Math.round(v * 100) / 100));

      const linkedPeers = syncGroup
        ? displayedNodesRef.current.filter(
            (n) => n.id !== id && n.linkGroupId === syncGroup && n.linkEnabled
          )
        : [];

      const slotForVariant =
        patch.variantId !== undefined && dispNode.kind === 'layer'
          ? getLayerImageSlots(dispNode).find((s) => s.variantId === patch.variantId)?.slotNumber
          : undefined;

      if (writeToKey && curClip) {
        setIsPlaying(false);
        const f = Math.round(currentFrameRef.current);
        const updater = (prev: AnimationClip[]) =>
          prev.map((c) => {
            if (c.id !== curClip.id) return c;
            let nextClip = upsertNodeKeyframe(c, id, f, nextPose);
            for (const peer of linkedPeers) {
              const peerVariantId =
                slotForVariant !== undefined && peer.kind === 'layer'
                  ? resolveLayerVariantForSlot(peer, slotForVariant)
                  : undefined;
              nextClip = upsertNodeKeyframe(nextClip, peer.id, f, {
                rotation: Math.round((peer.rotation + dRot) * 10) / 10,
                offsetX: Math.round(((peer.offsetX ?? 0) + dOx) * 10) / 10,
                offsetY: Math.round(((peer.offsetY ?? 0) + dOy) * 10) / 10,
                scaleX: clampS((peer.scaleX ?? 1) * rSx),
                scaleY: clampS((peer.scaleY ?? 1) * rSy),
                skewX: Math.round(((peer.skewX ?? 0) + dSkew) * 10) / 10,
                ...(peerVariantId !== undefined ? { variantId: peerVariantId } : {}),
              });
            }
            return nextClip;
          });
        if (recordUndo) commitClips(updater);
        else setClips(updater);
      } else {
        const peerIds = new Set(linkedPeers.map((p) => p.id));
        const updater = (prev: SceneNode[]) =>
          prev.map((n) => {
            if (n.id === id) {
              return {
                ...n,
                rotation: nextPose.rotation,
                offsetX: nextPose.offsetX,
                offsetY: nextPose.offsetY,
                scaleX: nextPose.scaleX,
                scaleY: nextPose.scaleY,
                skewX: nextPose.skewX,
                ...(patch.variantId !== undefined ? { activeVariantId: patch.variantId } : {}),
              };
            }
            if (peerIds.has(n.id)) {
              const peerVariantId =
                slotForVariant !== undefined && n.kind === 'layer'
                  ? resolveLayerVariantForSlot(n, slotForVariant)
                  : undefined;
              return {
                ...n,
                rotation: Math.round((n.rotation + dRot) * 10) / 10,
                offsetX: Math.round(((n.offsetX ?? 0) + dOx) * 10) / 10,
                offsetY: Math.round(((n.offsetY ?? 0) + dOy) * 10) / 10,
                scaleX: clampS((n.scaleX ?? 1) * rSx),
                scaleY: clampS((n.scaleY ?? 1) * rSy),
                skewX: Math.round(((n.skewX ?? 0) + dSkew) * 10) / 10,
                ...(peerVariantId !== undefined ? { activeVariantId: peerVariantId } : {}),
              };
            }
            return n;
          });
        if (recordUndo) commitNodes(updater);
        else setNodes(updater);
      }
    },
    [commitClips, commitNodes]
  );

  const handleSelectVariant = useCallback(
    (layerId: string, variantId: string) => {
      applyNodePoseChange(layerId, { variantId }, true);
    },
    [applyNodePoseChange]
  );

  // Switch EVERY descendant layer inside a group to skin slot N (falling back to each layer's highest slot)
  const handleSelectGroupSlot = useCallback(
    (groupId: string, slotNumber: number) => {
      const descendants = getDescendantLayers(nodesRef.current, groupId);
      if (descendants.length === 0) return;

      const curClipId = activeClipIdRef.current;
      const curClip = curClipId
        ? clipsRef.current.find((c) => c.id === curClipId) ?? null
        : null;
      const f = Math.round(currentFrameRef.current);

      pushSnapshot(nodesRef.current, clipsRef.current);

      const updates = descendants.map((layer) => ({
        id: layer.id,
        variantId: resolveLayerVariantForSlot(layer, slotNumber),
      }));
      const updateMap = new Map(updates.map((u) => [u.id, u.variantId]));

      if (animOpenRef.current && curClip) {
        setIsPlaying(false);
        setClips((prev) =>
          prev.map((c) => {
            if (c.id !== curClip.id) return c;
            let nextClip = c;
            for (const u of updates) {
              const disp = displayedNodesRef.current.find((n) => n.id === u.id);
              if (!disp) continue;
              const nodeHasKeys = getNodeKeyframeTimes(nextClip, u.id).length > 0;
              if (autoKeyRef.current || nodeHasKeys) {
                nextClip = upsertNodeKeyframe(nextClip, u.id, f, {
                  rotation: disp.rotation,
                  offsetX: disp.offsetX ?? 0,
                  offsetY: disp.offsetY ?? 0,
                  scaleX: disp.scaleX ?? 1,
                  scaleY: disp.scaleY ?? 1,
                  skewX: disp.skewX ?? 0,
                  variantId: u.variantId,
                });
              }
            }
            return nextClip;
          })
        );
      }

      setNodes((prev) =>
        prev.map((n) => {
          const vId = updateMap.get(n.id);
          return vId !== undefined ? { ...n, activeVariantId: vId } : n;
        })
      );
      showNotice(`Đã đổi cả Group sang trang phục số #${slotNumber}.`);
    },
    [pushSnapshot, showNotice]
  );

  const handleUpdateBoneLive = useCallback(
    (id: string, bone: BoneSegment | undefined, recordUndo = false) => {
      const updater = (prev: SceneNode[]) =>
        prev.map((n) =>
          n.id === id
            ? {
                ...n,
                bone: bone
                  ? {
                      x1: Math.round(bone.x1 * 10) / 10,
                      y1: Math.round(bone.y1 * 10) / 10,
                      x2: Math.round(bone.x2 * 10) / 10,
                      y2: Math.round(bone.y2 * 10) / 10,
                    }
                  : undefined,
                rotation: 0,
              }
            : n
        );
      if (recordUndo) commitNodes(updater);
      else setNodes(updater);
    },
    [commitNodes]
  );

  const handleUpdateRotationLive = useCallback(
    (id: string, rotation: number, target: 'node' | 'media' = 'node', recordUndo = false) => {
      if (target === 'media') {
        patchActiveMediaTransform(id, { rotation }, recordUndo);
        return;
      }
      applyNodePoseChange(id, { rotation }, recordUndo);
    },
    [applyNodePoseChange, patchActiveMediaTransform]
  );

  const handleUpdateOffsetLive = useCallback(
    (
      id: string,
      offsetX: number,
      offsetY: number,
      target: 'node' | 'media' = 'node',
      recordUndo = false
    ) => {
      if (target === 'media') {
        patchActiveMediaTransform(id, { offsetX, offsetY }, recordUndo);
        return;
      }
      applyNodePoseChange(id, { offsetX, offsetY }, recordUndo);
    },
    [applyNodePoseChange, patchActiveMediaTransform]
  );

  const handleUpdateOffsetsBatch = useCallback(
    (
      updates: Array<{
        id: string;
        offsetX: number;
        offsetY: number;
        target?: 'node' | 'media';
      }>
    ) => {
      if (updates.length === 0) return;

      const mediaUpdates = updates.filter((u) => u.target === 'media');
      const nodeUpdates = updates.filter((u) => u.target !== 'media');

      if (mediaUpdates.length > 0) {
        const mediaMap = new Map(
          mediaUpdates.map((u) => [
            u.id,
            {
              offsetX: Math.round(u.offsetX * 10) / 10,
              offsetY: Math.round(u.offsetY * 10) / 10,
            },
          ])
        );
        setNodes((prev) =>
          prev.map((n) => {
            if (n.kind !== 'layer') return n;
            const u = mediaMap.get(n.id);
            if (!u) return n;
            const activeId = n.activeVariantId ?? 'default';
            if (activeId === 'default') {
              return { ...n, baseOffsetX: u.offsetX, baseOffsetY: u.offsetY };
            }
            return {
              ...n,
              variants: (n.variants ?? []).map((v) =>
                v.id === activeId ? { ...v, offsetX: u.offsetX, offsetY: u.offsetY } : v
              ),
            };
          })
        );
      }

      if (nodeUpdates.length === 0) return;

      // Expand nodeUpdates with active linked peers using incremental delta (skip peers already dragged together)
      const movedIds = new Set(nodeUpdates.map((u) => u.id));
      const propagatedGroups = new Set<string>();
      const expandedUpdates = [...nodeUpdates];
      for (const u of nodeUpdates) {
        const disp = displayedNodesRef.current.find((n) => n.id === u.id);
        if (!disp || !disp.linkGroupId || !disp.linkEnabled) continue;
        if (propagatedGroups.has(disp.linkGroupId)) continue;
        propagatedGroups.add(disp.linkGroupId);
        const dx = u.offsetX - (disp.offsetX ?? 0);
        const dy = u.offsetY - (disp.offsetY ?? 0);
        for (const peer of displayedNodesRef.current) {
          if (
            movedIds.has(peer.id) ||
            peer.linkGroupId !== disp.linkGroupId ||
            !peer.linkEnabled
          ) {
            continue;
          }
          movedIds.add(peer.id);
          expandedUpdates.push({
            id: peer.id,
            offsetX: (peer.offsetX ?? 0) + dx,
            offsetY: (peer.offsetY ?? 0) + dy,
          });
        }
      }

      const updateMap = new Map(
        expandedUpdates.map((u) => [
          u.id,
          {
            offsetX: Math.round(u.offsetX * 10) / 10,
            offsetY: Math.round(u.offsetY * 10) / 10,
          },
        ])
      );

      const curClipId = activeClipIdRef.current;
      const curClip = curClipId
        ? clipsRef.current.find((c) => c.id === curClipId) ?? null
        : null;
      const f = Math.round(currentFrameRef.current);

      const keyIds: string[] = [];
      const restIds: string[] = [];
      for (const u of expandedUpdates) {
        const nodeHasKeys = curClip ? getNodeKeyframeTimes(curClip, u.id).length > 0 : false;
        const writeToKey = Boolean(
          animOpenRef.current && curClip && (autoKeyRef.current || nodeHasKeys)
        );
        if (writeToKey && curClip) keyIds.push(u.id);
        else restIds.push(u.id);
      }

      if (keyIds.length > 0 && curClip) {
        setIsPlaying(false);
        const keySet = new Set(keyIds);
        setClips((prev) =>
          prev.map((c) => {
            if (c.id !== curClip.id) return c;
            let nextClip = c;
            for (const id of keySet) {
              const dispNode = displayedNodesRef.current.find((n) => n.id === id);
              const u = updateMap.get(id);
              if (!dispNode || !u) continue;
              nextClip = upsertNodeKeyframe(nextClip, id, f, {
                rotation: Math.round(dispNode.rotation * 10) / 10,
                offsetX: u.offsetX,
                offsetY: u.offsetY,
                scaleX: Math.round((dispNode.scaleX ?? 1) * 100) / 100,
                scaleY: Math.round((dispNode.scaleY ?? 1) * 100) / 100,
                skewX: Math.round((dispNode.skewX ?? 0) * 10) / 10,
              });
            }
            return nextClip;
          })
        );
      }

      if (restIds.length > 0) {
        const restSet = new Set(restIds);
        setNodes((prev) =>
          prev.map((n) => {
            if (!restSet.has(n.id)) return n;
            const u = updateMap.get(n.id);
            return u ? { ...n, offsetX: u.offsetX, offsetY: u.offsetY } : n;
          })
        );
      }
    },
    []
  );

  const handleUpdateScaleLive = useCallback(
    (
      id: string,
      scaleX: number,
      scaleY: number,
      target: 'node' | 'media' = 'node',
      recordUndo = false
    ) => {
      if (target === 'media') {
        patchActiveMediaTransform(id, { scaleX, scaleY }, recordUndo);
        return;
      }
      applyNodePoseChange(id, { scaleX, scaleY }, recordUndo);
    },
    [applyNodePoseChange, patchActiveMediaTransform]
  );

  const handleUpdateSkewLive = useCallback(
    (id: string, skewX: number, target: 'node' | 'media' = 'node', recordUndo = false) => {
      if (target === 'media') {
        patchActiveMediaTransform(id, { skewX }, recordUndo);
        return;
      }
      applyNodePoseChange(id, { skewX }, recordUndo);
    },
    [applyNodePoseChange, patchActiveMediaTransform]
  );

  const handleToggleFlip = useCallback(
    (id: string, axis: 'x' | 'y', target: 'node' | 'media' = 'node') => {
      const node = displayedNodesRef.current.find((n) => n.id === id);
      if (!node) return;
      if (target === 'media' && node.kind === 'layer') {
        const activeId = node.activeVariantId ?? 'default';
        const cur =
          activeId === 'default'
            ? axis === 'x'
              ? Boolean(node.baseFlipX)
              : Boolean(node.baseFlipY)
            : (() => {
                const v = node.variants?.find((item) => item.id === activeId);
                return axis === 'x' ? Boolean(v?.flipX) : Boolean(v?.flipY);
              })();
        patchActiveMediaTransform(
          id,
          axis === 'x' ? { flipX: !cur } : { flipY: !cur },
          true
        );
        return;
      }
      const syncGroup = node.linkGroupId && node.linkEnabled ? node.linkGroupId : null;
      commitNodes((prev) =>
        prev.map((n) => {
          const isMatch =
            n.id === id || Boolean(syncGroup && n.linkGroupId === syncGroup && n.linkEnabled);
          if (!isMatch) return n;
          return axis === 'x' ? { ...n, flipX: !n.flipX } : { ...n, flipY: !n.flipY };
        })
      );
    },
    [commitNodes, patchActiveMediaTransform]
  );

  const handleResetScaleSkew = useCallback(
    (id: string) => {
      const dispNode = displayedNodesRef.current.find((n) => n.id === id);
      if (!animOpenRef.current && hasLayerVariants(dispNode)) {
        patchActiveMediaTransform(
          id,
          { scaleX: 1, scaleY: 1, skewX: 0, flipX: false, flipY: false },
          true
        );
        return;
      }
      const syncGroup = dispNode?.linkGroupId && dispNode.linkEnabled ? dispNode.linkGroupId : null;
      commitNodes((prev) =>
        prev.map((n) =>
          n.id === id || Boolean(syncGroup && n.linkGroupId === syncGroup && n.linkEnabled)
            ? { ...n, scaleX: 1, scaleY: 1, skewX: 0, flipX: false, flipY: false }
            : n
        )
      );
      if (animOpenRef.current) {
        applyNodePoseChange(id, { scaleX: 1, scaleY: 1, skewX: 0 }, false);
      }
    },
    [applyNodePoseChange, commitNodes, patchActiveMediaTransform]
  );

  const handleDeleteNode = useCallback(
    (id: string) => {
      // Keep object URLs alive so Ctrl+Z can restore deleted layers cleanly
      const toRemove = collectSubtreeIds(nodesRef.current, id);
      pushSnapshot(nodesRef.current, clipsRef.current);
      setNodes((prev) => {
        const remaining = prev.filter((n) => !toRemove.has(n.id));
        if (remaining.length === 0) {
          clearWorkspace();
          setFolderName(null);
          setClips([]);
          setActiveClipId(null);
          setAnimOpen(false);
          setIsPlaying(false);
          return remaining;
        }
        const counts = new Map<string, number>();
        for (const n of remaining) {
          if (n.linkGroupId) counts.set(n.linkGroupId, (counts.get(n.linkGroupId) ?? 0) + 1);
        }
        return remaining.map((n) =>
          n.linkGroupId && (counts.get(n.linkGroupId) ?? 0) <= 1
            ? { ...n, linkGroupId: undefined, linkEnabled: undefined }
            : n
        );
      });
      setClips((prev) => pruneDeletedNodesFromClips(prev, toRemove));
      setSelectedIds((prev) => prev.filter((sid) => sid !== id));
      if (primarySelectedId === id) setPrimarySelectedId(null);
    },
    [primarySelectedId, pushSnapshot]
  );

  const handleClearAll = useCallback(() => {
    for (const url of objectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current = [];
    blobMapRef.current.clear();
    historyRef.current = [];
    redoRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
    clearWorkspace();
    setNodes([]);
    setClips([]);
    setActiveClipId(null);
    setAnimOpen(false);
    setCurrentFrame(0);
    setIsPlaying(false);
    setCopiedPose(null);
    setFolderName(null);
    setSelectedIds([]);
    setPrimarySelectedId(null);
    setTool('select');
  }, []);

  // Animation clip & keyframe handlers
  const handleAddClip = useCallback(() => {
    const nextClip = makeDefaultClip(clipsRef.current.length + 1);
    commitClips((prev) => [...prev, nextClip]);
    setActiveClipId(nextClip.id);
    setCurrentFrame(0);
    setIsPlaying(false);
  }, [commitClips]);

  const handleRenameClip = useCallback(
    (clipId: string, name: string) => {
      commitClips((prev) => prev.map((c) => (c.id === clipId ? { ...c, name } : c)));
    },
    [commitClips]
  );

  const handleDeleteClip = useCallback(
    (clipId: string) => {
      if (clipsRef.current.length <= 1) return;
      const next = clipsRef.current.filter((c) => c.id !== clipId);
      commitClips(() => next);
      if (activeClipIdRef.current === clipId) {
        setActiveClipId(next[0].id);
        setCurrentFrame(0);
        setIsPlaying(false);
      }
    },
    [commitClips]
  );

  const handleAddOrUpdateKeyframe = useCallback(() => {
    if (!primarySelectedId || !activeClip) return;
    const dispNode = displayedNodesRef.current.find((n) => n.id === primarySelectedId);
    if (!dispNode) return;
    const f = Math.round(currentFrameRef.current);
    const pose: NodeKeyframePose = {
      rotation: dispNode.rotation,
      offsetX: dispNode.offsetX ?? 0,
      offsetY: dispNode.offsetY ?? 0,
      scaleX: dispNode.scaleX ?? 1,
      scaleY: dispNode.scaleY ?? 1,
      skewX: dispNode.skewX ?? 0,
      ...(dispNode.activeVariantId !== undefined
        ? { variantId: dispNode.activeVariantId }
        : {}),
    };
    setIsPlaying(false);
    commitClips((prev) =>
      prev.map((c) => (c.id === activeClip.id ? upsertNodeKeyframe(c, primarySelectedId, f, pose) : c))
    );
    showNotice(`Đã đặt mốc cho "${dispNode.name}" tại khung ${f}`);
  }, [activeClip, commitClips, primarySelectedId, showNotice]);

  const handleDeleteKeyframe = useCallback(
    (nodeId: string, frame: number) => {
      if (!activeClip) return;
      commitClips((prev) =>
        prev.map((c) => (c.id === activeClip.id ? removeNodeKeyframe(c, nodeId, frame) : c))
      );
    },
    [activeClip, commitClips]
  );

  const handleMoveKeyframeLive = useCallback(
    (nodeId: string, fromFrame: number, toFrame: number) => {
      if (!activeClip) return;
      setClips((prev) =>
        prev.map((c) => (c.id === activeClip.id ? moveNodeKeyframe(c, nodeId, fromFrame, toFrame) : c))
      );
    },
    [activeClip]
  );

  const handleCopyPose = useCallback(() => {
    if (!primarySelectedId) return;
    const dispNode = displayedNodesRef.current.find((n) => n.id === primarySelectedId);
    if (!dispNode) return;
    setCopiedPose({
      rotation: dispNode.rotation,
      offsetX: dispNode.offsetX ?? 0,
      offsetY: dispNode.offsetY ?? 0,
      scaleX: dispNode.scaleX ?? 1,
      scaleY: dispNode.scaleY ?? 1,
      skewX: dispNode.skewX ?? 0,
      ...(dispNode.activeVariantId !== undefined
        ? { variantId: dispNode.activeVariantId }
        : {}),
    });
    showNotice(`Đã chép tư thế "${dispNode.name}"`);
  }, [primarySelectedId, showNotice]);

  const handlePastePose = useCallback(() => {
    if (!primarySelectedId || !copiedPose) return;
    applyNodePoseChange(primarySelectedId, copiedPose, true);
    showNotice('Đã dán tư thế vào khung hiện tại');
  }, [applyNodePoseChange, copiedPose, primarySelectedId, showNotice]);

  const handleGenerateAiAnimation = useCallback(
    async (prompt: string, replaceExisting: boolean) => {
      if (!activeClip || nodesRef.current.length === 0) return;
      setAiLoading(true);
      setAiError(null);
      try {
        const snapshotBase64 = await captureRigSnapshot(nodesRef.current);
        const { width, height } = getRootCanvasBounds(nodesRef.current);
        const rigMeta = buildAiNodeMetadata(nodesRef.current);

        const resp = await fetch('/api/ai/animate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt,
            clipName: activeClip.name,
            fps: activeClip.fps,
            durationFrames: activeClip.durationFrames,
            loop: activeClip.loop,
            canvasWidth: width,
            canvasHeight: height,
            snapshotBase64,
            nodes: rigMeta,
          }),
        });

        const data = (await resp.json()) as {
          error?: string;
          summary?: string;
          keyframes?: Array<{
            time: number;
            nodes: Record<string, NodeKeyframePose>;
          }>;
        };

        if (!resp.ok || !Array.isArray(data.keyframes)) {
          throw new Error(data.error || 'Không tạo được chuyển động AI.');
        }

        const targetClipId = activeClip.id;
        commitClips((prev) =>
          prev.map((c) => {
            if (c.id !== targetClipId) return c;
            if (replaceExisting) {
              return { ...c, keyframes: data.keyframes! };
            }
            let updated = c;
            for (const kf of data.keyframes!) {
              for (const [nid, pose] of Object.entries(kf.nodes)) {
                updated = upsertNodeKeyframe(updated, nid, kf.time, pose);
              }
            }
            return updated;
          })
        );

        setAiModalOpen(false);
        setAnimOpen(true);
        setCurrentFrame(0);
        setIsPlaying(true);
        showNotice(data.summary || 'AI đã tạo chuyển động xong!');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Có lỗi xảy ra khi gọi AI.';
        setAiError(msg);
      } finally {
        setAiLoading(false);
      }
    },
    [activeClip, commitClips, showNotice]
  );

  // Keyboard shortcuts: Ctrl+Z (Undo), Ctrl+Shift+Z / Ctrl+Y (Redo), Ctrl+S (Save), Ctrl+G (Group), K (Keyframe), Arrow keys (nudge)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (slicerModalOpen || aiModalOpen || exportModalOpen || variantModalLayerId) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const lower = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && lower === 'z' && e.shiftKey) {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && lower === 'y' && !e.shiftKey) {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && lower === 'z' && !e.shiftKey) {
        e.preventDefault();
        handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && lower === 'c' && !e.shiftKey) {
        e.preventDefault();
        handleCopySelected();
      } else if ((e.ctrlKey || e.metaKey) && lower === 'v' && !e.shiftKey) {
        e.preventDefault();
        handlePasteClipboard();
      } else if ((e.ctrlKey || e.metaKey) && lower === 's') {
        e.preventDefault();
        handleSaveNow();
      } else if ((e.ctrlKey || e.metaKey) && lower === 'd' && !e.shiftKey) {
        e.preventDefault();
        handleDuplicateSelected();
      } else if ((e.ctrlKey || e.metaKey) && lower === 'g') {
        e.preventDefault();
        handleGroupSelected();
      } else if (
        tool === 'drawBone' &&
        primarySelectedId &&
        (e.key === 'Delete' || e.key === 'Backspace') &&
        !e.ctrlKey &&
        !e.metaKey
      ) {
        const targetNode = nodesRef.current.find((n) => n.id === primarySelectedId);
        if (targetNode?.bone) {
          e.preventDefault();
          handleUpdateBoneLive(primarySelectedId, undefined, true);
          showNotice('Đã xóa xương.');
        }
      } else if (animOpen && lower === 'k' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleAddOrUpdateKeyframe();
      } else if (
        primarySelectedId &&
        (e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight' ||
          e.key === 'ArrowUp' ||
          e.key === 'ArrowDown')
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        const dispNode = displayedNodesRef.current.find((n) => n.id === primarySelectedId);
        if (dispNode) {
          if (!animOpenRef.current && hasLayerVariants(dispNode)) {
            const activeId = dispNode.activeVariantId ?? 'default';
            const curOx =
              activeId === 'default'
                ? dispNode.baseOffsetX ?? 0
                : dispNode.variants?.find((v) => v.id === activeId)?.offsetX ?? 0;
            const curOy =
              activeId === 'default'
                ? dispNode.baseOffsetY ?? 0
                : dispNode.variants?.find((v) => v.id === activeId)?.offsetY ?? 0;
            patchActiveMediaTransform(
              primarySelectedId,
              { offsetX: curOx + dx, offsetY: curOy + dy },
              true
            );
          } else {
            applyNodePoseChange(
              primarySelectedId,
              {
                offsetX: (dispNode.offsetX ?? 0) + dx,
                offsetY: (dispNode.offsetY ?? 0) + dy,
              },
              true
            );
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    aiModalOpen,
    animOpen,
    applyNodePoseChange,
    exportModalOpen,
    handleAddOrUpdateKeyframe,
    handleCopySelected,
    handleDuplicateSelected,
    handleGroupSelected,
    handlePasteClipboard,
    handleRedo,
    handleSaveNow,
    handleUndo,
    handleUpdateBoneLive,
    patchActiveMediaTransform,
    primarySelectedId,
    showNotice,
    slicerModalOpen,
    tool,
    variantModalLayerId,
  ]);

  return (
    <div className="h-screen w-screen flex bg-[#141517] text-[#F0F2F5] overflow-hidden">
      <LayerSidebar
        folderName={folderName}
        nodes={displayedNodes}
        selectedIds={selectedIds}
        primarySelectedId={primarySelectedId}
        animOpen={animOpen}
        savingState={savingState}
        canUndo={canUndo}
        canRedo={canRedo}
        hasClipboard={hasClipboard}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onCopySelected={handleCopySelected}
        onPasteClipboard={handlePasteClipboard}
        onDuplicateSelected={handleDuplicateSelected}
        onToggleLink={handleToggleLink}
        onUnlinkNode={handleUnlinkNode}
        onSaveNow={handleSaveNow}
        onSelectFolder={handleSelectFolder}
        onAddPngFiles={handleAddPngFiles}
        onReplaceLayerPng={handleReplaceLayerPng}
        onCropLayer={(layerId) => handleOpenImageEditor(layerId, undefined, 'crop')}
        onEditImage={(layerId, initialTool) => handleOpenImageEditor(layerId, undefined, initialTool)}
        onOpenSlicer={() => {
          setIsPlaying(false);
          setEditorTarget(null);
          setEditorInitialTool(undefined);
          setSlicerModalOpen(true);
        }}
        onOpenVariants={(nodeId) => {
          setIsPlaying(false);
          setVariantModalLayerId(nodeId);
        }}
        onSelectVariant={handleSelectVariant}
        onSelectGroupSlot={handleSelectGroupSlot}
        onUpdateActiveImageOffset={handleUpdateActiveImageOffset}
        onMergeLayerIntoTarget={handleMergeLayerIntoTarget}
        onSelectionChange={(ids, primary) => {
          setSelectedIds(ids);
          setPrimarySelectedId(primary);
        }}
        onGroupSelected={handleGroupSelected}
        onUngroup={handleUngroup}
        onToggleExpand={(id) =>
          setNodes((prev) =>
            prev.map((n) =>
              n.id === id ? { ...n, expanded: !(n.expanded ?? true) } : n
            )
          )
        }
        onToggleVisibility={(id) =>
          commitNodes((prev) => {
            const target = prev.find((n) => n.id === id);
            if (!target) return prev;
            const nextVis = !target.visible;
            const sg = target.linkGroupId && target.linkEnabled ? target.linkGroupId : null;
            return prev.map((n) =>
              n.id === id || (sg && n.linkGroupId === sg && n.linkEnabled)
                ? { ...n, visible: nextVis }
                : n
            );
          })
        }
        onChangeOpacity={(id, opacity) =>
          setNodes((prev) => {
            const target = prev.find((n) => n.id === id);
            if (!target) return prev;
            const sg = target.linkGroupId && target.linkEnabled ? target.linkGroupId : null;
            return prev.map((n) =>
              n.id === id || (sg && n.linkGroupId === sg && n.linkEnabled)
                ? { ...n, opacity }
                : n
            );
          })
        }
        onResetRotation={(id) => {
          const dispNode = displayedNodesRef.current.find((n) => n.id === id);
          if (!animOpenRef.current && hasLayerVariants(dispNode)) {
            patchActiveMediaTransform(id, { rotation: 0 }, true);
          } else {
            handleUpdateRotationLive(id, 0, 'node', true);
          }
        }}
        onResetOffset={(id) => {
          const dispNode = displayedNodesRef.current.find((n) => n.id === id);
          if (!animOpenRef.current && hasLayerVariants(dispNode)) {
            patchActiveMediaTransform(id, { offsetX: 0, offsetY: 0 }, true);
          } else {
            handleUpdateOffsetLive(id, 0, 0, 'node', true);
          }
        }}
        onResetScaleSkew={handleResetScaleSkew}
        onResetAllRotations={handleResetAllRotations}
        onDeleteBone={(id) => handleUpdateBoneLive(id, undefined, true)}
        onRenameNode={(id, name) =>
          commitNodes((prev) =>
            prev.map((n) => (n.id === id ? { ...n, name } : n))
          )
        }
        onMoveSibling={handleMoveSibling}
        onDropNode={handleDropNode}
        onDeleteNode={handleDeleteNode}
        onClearAll={handleClearAll}
      />

      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        <OpenCanvas
          nodes={displayedNodes}
          onionPrevNodes={onionPrevNodes}
          onionNextNodes={onionNextNodes}
          selectedId={primarySelectedId}
          selectedIds={selectedIds}
          animOpen={animOpen}
          tool={tool}
          onChangeTool={setTool}
          onSelectionChange={(ids, primary) => {
            setSelectedIds(ids);
            setPrimarySelectedId(primary);
          }}
          fitTrigger={fitTrigger}
          onBeginInteraction={handleBeginInteraction}
          onEndInteraction={handleEndInteraction}
          onUpdateBone={handleUpdateBoneLive}
          onUpdateRotation={handleUpdateRotationLive}
          onUpdateOffsetsBatch={handleUpdateOffsetsBatch}
          onUpdateScale={handleUpdateScaleLive}
          onUpdateSkew={handleUpdateSkewLive}
          onToggleFlip={handleToggleFlip}
          onDeleteBone={(id) => {
            handleUpdateBoneLive(id, undefined, true);
            showNotice('Đã xóa xương.');
          }}
          onMergeLayerIntoTarget={handleMergeLayerIntoTarget}
          onTriggerSelectFolder={handleSelectFolder}
          onTriggerAddPngFiles={handleAddPngFiles}
          onOpenSlicer={() => {
            setIsPlaying(false);
            setEditorTarget(null);
            setEditorInitialTool(undefined);
            setSlicerModalOpen(true);
          }}
        />

        <TimelinePanel
          open={animOpen}
          onToggleOpen={() => {
            setIsPlaying(false);
            setAnimOpen((v) => !v);
          }}
          nodes={nodes}
          selectedId={primarySelectedId}
          clips={clips}
          activeClip={activeClip}
          currentFrame={currentFrame}
          isPlaying={isPlaying}
          autoKey={autoKey}
          onionSkin={onionSkin}
          hasCopiedPose={Boolean(copiedPose)}
          onTogglePlay={() => {
            if (!activeClip) return;
            if (!isPlaying && currentFrame >= activeClip.durationFrames) {
              setCurrentFrame(0);
            }
            setIsPlaying((p) => !p);
          }}
          onToggleLoop={() => {
            if (!activeClip) return;
            setClips((prev) =>
              prev.map((c) => (c.id === activeClip.id ? { ...c, loop: !c.loop } : c))
            );
          }}
          onToggleAutoKey={() => setAutoKey((v) => !v)}
          onToggleOnionSkin={() => setOnionSkin((v) => !v)}
          onSeek={(frame) => {
            setIsPlaying(false);
            setCurrentFrame(frame);
          }}
          onSelectNode={(id) => {
            setSelectedIds([id]);
            setPrimarySelectedId(id);
          }}
          onSelectClip={(clipId) => {
            setIsPlaying(false);
            setActiveClipId(clipId);
            setCurrentFrame(0);
          }}
          onAddClip={handleAddClip}
          onRenameClip={handleRenameClip}
          onDeleteClip={handleDeleteClip}
          onChangeFps={(fps) => {
            if (!activeClip) return;
            setClips((prev) =>
              prev.map((c) => (c.id === activeClip.id ? { ...c, fps } : c))
            );
          }}
          onChangeDuration={(frames) => {
            if (!activeClip) return;
            setClips((prev) =>
              prev.map((c) =>
                c.id === activeClip.id ? { ...c, durationFrames: frames } : c
              )
            );
            setCurrentFrame((f) => Math.min(f, frames));
          }}
          onAddOrUpdateKeyframe={handleAddOrUpdateKeyframe}
          onDeleteKeyframeAtCurrent={() => {
            if (primarySelectedId) {
              handleDeleteKeyframe(primarySelectedId, Math.round(currentFrame));
            }
          }}
          onDeleteKeyframe={handleDeleteKeyframe}
          onMoveKeyframe={handleMoveKeyframeLive}
          onBeginInteraction={handleBeginInteraction}
          onEndInteraction={handleEndInteraction}
          onCopyPose={handleCopyPose}
          onPastePose={handlePastePose}
          onOpenAiAnimate={() => {
            setAiError(null);
            setIsPlaying(false);
            setAiModalOpen(true);
          }}
          onOpenExport={() => {
            setIsPlaying(false);
            setExportModalOpen(true);
          }}
        />
      </div>

      <AiAnimateModal
        open={aiModalOpen}
        onClose={() => {
          if (!aiLoading) setAiModalOpen(false);
        }}
        activeClip={activeClip}
        loading={aiLoading}
        error={aiError}
        onGenerate={handleGenerateAiAnimation}
      />

      <ExportModal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        nodes={nodes}
        activeClip={activeClip}
        onNotice={showNotice}
      />

      <SpriteVariantsModal
        open={Boolean(variantModalLayerId)}
        onClose={() => setVariantModalLayerId(null)}
        targetNode={
          variantModalLayerId
            ? displayedNodes.find((n) => n.id === variantModalLayerId) ?? null
            : null
        }
        allNodes={displayedNodes}
        animOpen={animOpen}
        currentFrame={currentFrame}
        onAddVariants={(layerId, files) => handleAddVariants(layerId, files, 'other')}
        onSelectVariant={handleSelectVariant}
        onSelectGroupSlot={handleSelectGroupSlot}
        onUpdateBaseImage={handleUpdateBaseImage}
        onUpdateVariant={handleUpdateVariant}
        onDeleteVariant={handleDeleteVariant}
        onExtractVariantToLayer={handleExtractVariantToLayer}
        onCropVariant={(layerId, variantId) => handleOpenImageEditor(layerId, variantId, 'crop')}
        onRenameNode={(id, name) =>
          commitNodes((prev) => prev.map((n) => (n.id === id ? { ...n, name } : n)))
        }
      />

      <SheetSlicerModal
        open={slicerModalOpen}
        onClose={() => {
          setSlicerModalOpen(false);
          setEditorTarget(null);
          setEditorInitialTool(undefined);
        }}
        existingLayers={nodes.filter((n) => n.kind === 'layer')}
        editTarget={editorTarget}
        initialTool={editorInitialTool}
        onSaveEditedLayer={handleSaveEditedLayer}
        onExtractCropLayer={handleCropExtractLayer}
        onImportAsLayers={handleImportSlicedAsLayers}
        onImportAsVariants={handleImportSlicedAsVariants}
        onNotice={showNotice}
      />

      {notice && (
        <div className="fixed top-3 right-3 z-50 px-3 py-1.5 rounded bg-[#253147] border border-[#3B82F6]/50 text-[12px] text-[#E2E6ED] pointer-events-none">
          {notice}
        </div>
      )}
    </div>
  );
}
