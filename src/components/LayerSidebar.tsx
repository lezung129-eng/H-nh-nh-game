import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Brush,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Crop,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  FolderPlus,
  ImagePlus,
  Images,
  Link2,
  Link2Off,
  Pencil,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  Scissors,
  Trash2,
  Undo2,
  Ungroup,
} from 'lucide-react';
import { SceneNode } from '../types/layer';
import {
  getActiveLayerMedia,
  getGroupAvailableSlots,
  getLayerImageSlots,
  isLayerPerImageMode,
} from '../utils/treeMath';
import type { ImageEditorTool } from './SheetSlicerModal';

interface LayerSidebarProps {
  folderName: string | null;
  nodes: SceneNode[]; // bottom-to-top render order within each parentId
  selectedIds: string[];
  primarySelectedId: string | null;
  animOpen: boolean;
  savingState: 'idle' | 'saved';
  canUndo: boolean;
  canRedo: boolean;
  hasClipboard: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onCopySelected: () => void;
  onPasteClipboard: () => void;
  onDuplicateSelected: () => void;
  onToggleLink: (nodeId?: string) => void;
  onSaveNow: () => void;
  onSelectFolder: (files: FileList) => void;
  onAddPngFiles: (files: FileList) => void;
  onReplaceLayerPng: (layerId: string, file: File) => void;
  onCropLayer: (layerId: string) => void;
  onEditImage: (layerId: string, initialTool?: ImageEditorTool) => void;
  onOpenSlicer: () => void;
  onOpenVariants: (nodeId: string) => void;
  onSelectVariant: (layerId: string, variantId: string) => void;
  onSelectGroupSlot: (groupId: string, slotNumber: number) => void;
  onUpdateActiveImageOffset: (layerId: string, offsetX: number, offsetY: number) => void;
  onMergeLayerIntoTarget: (dragId: string, targetId: string) => void;
  onSelectionChange: (ids: string[], primaryId: string | null) => void;
  onGroupSelected: () => void;
  onUngroup: (groupId: string) => void;
  onToggleExpand: (groupId: string) => void;
  onToggleVisibility: (id: string) => void;
  onChangeOpacity: (id: string, opacity: number) => void;
  onResetRotation: (id: string) => void;
  onResetOffset: (id: string) => void;
  onResetScaleSkew: (id: string) => void;
  onResetAllRotations: () => void;
  onDeleteBone: (id: string) => void;
  onRenameNode: (id: string, name: string) => void;
  onMoveSibling: (id: string, direction: 'up' | 'down') => void;
  onDropNode: (dragId: string, targetId: string, mode: 'before' | 'inside') => void;
  onDeleteNode: (id: string) => void;
  onClearAll: () => void;
}

interface FlatRow {
  node: SceneNode;
  depth: number;
}

export const LayerSidebar: React.FC<LayerSidebarProps> = ({
  folderName,
  nodes,
  selectedIds,
  primarySelectedId,
  animOpen,
  savingState,
  canUndo,
  canRedo,
  hasClipboard,
  onUndo,
  onRedo,
  onCopySelected,
  onPasteClipboard,
  onDuplicateSelected,
  onToggleLink,
  onSaveNow,
  onSelectFolder,
  onAddPngFiles,
  onReplaceLayerPng,
  onCropLayer,
  onEditImage,
  onOpenSlicer,
  onOpenVariants,
  onSelectVariant,
  onSelectGroupSlot,
  onUpdateActiveImageOffset,
  onMergeLayerIntoTarget,
  onSelectionChange,
  onGroupSelected,
  onUngroup,
  onToggleExpand,
  onToggleVisibility,
  onChangeOpacity,
  onResetRotation,
  onResetOffset,
  onResetScaleSkew,
  onResetAllRotations,
  onDeleteBone,
  onRenameNode,
  onMoveSibling,
  onDropNode,
  onDeleteNode,
  onClearAll,
}) => {
  const folderInputRef = useRef<HTMLInputElement>(null);
  const addFilesInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const lastClickedIdRef = useRef<string | null>(null);
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    mode: 'before' | 'inside' | 'merge';
  } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [contextMenu, setContextMenu] = useState<{
    nodeId: string;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    const el = folderInputRef.current;
    if (!el) return;
    el.setAttribute('webkitdirectory', '');
    el.setAttribute('directory', '');
  }, []);

  const flatRows = useMemo<FlatRow[]>(() => {
    const out: FlatRow[] = [];
    const visit = (parentId: string | null, depth: number) => {
      const children = nodes.filter((n) => n.parentId === parentId);
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        out.push({ node: child, depth });
        if (child.kind === 'group' && (child.expanded ?? true)) {
          visit(child.id, depth + 1);
        }
      }
    };
    visit(null, 0);
    return out;
  }, [nodes]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const primaryNode = nodes.find((n) => n.id === primarySelectedId) ?? null;
  const primaryLayerSlots = useMemo(
    () => (primaryNode && primaryNode.kind === 'layer' ? getLayerImageSlots(primaryNode) : []),
    [primaryNode]
  );
  const primaryGroupSlots = useMemo(
    () =>
      primaryNode && primaryNode.kind === 'group'
        ? getGroupAvailableSlots(nodes, primaryNode.id)
        : [],
    [nodes, primaryNode]
  );
  const primaryActiveMedia = useMemo(
    () => (primaryNode && primaryNode.kind === 'layer' ? getActiveLayerMedia(primaryNode) : null),
    [primaryNode]
  );
  const editingPerImage = Boolean(
    isLayerPerImageMode(primaryNode, animOpen) && primaryActiveMedia
  );
  const anyTransformed = useMemo(
    () =>
      nodes.some(
        (n) =>
          n.rotation !== 0 ||
          (n.offsetX ?? 0) !== 0 ||
          (n.offsetY ?? 0) !== 0 ||
          (n.scaleX ?? 1) !== 1 ||
          (n.scaleY ?? 1) !== 1 ||
          (n.skewX ?? 0) !== 0 ||
          Boolean(n.flipX) ||
          Boolean(n.flipY)
      ),
    [nodes]
  );

  const commitRename = () => {
    if (editingId && editingName.trim()) {
      onRenameNode(editingId, editingName.trim());
    }
    setEditingId(null);
  };

  const handleRowClick = (e: React.MouseEvent, id: string) => {
    if (e.shiftKey && lastClickedIdRef.current) {
      const idxA = flatRows.findIndex((r) => r.node.id === lastClickedIdRef.current);
      const idxB = flatRows.findIndex((r) => r.node.id === id);
      if (idxA !== -1 && idxB !== -1) {
        const start = Math.min(idxA, idxB);
        const end = Math.max(idxA, idxB);
        const rangeIds = flatRows.slice(start, end + 1).map((r) => r.node.id);
        onSelectionChange(rangeIds, id);
        return;
      }
    }

    if (e.ctrlKey || e.metaKey) {
      lastClickedIdRef.current = id;
      if (selectedSet.has(id)) {
        const next = selectedIds.filter((s) => s !== id);
        onSelectionChange(next, next[next.length - 1] ?? null);
      } else {
        onSelectionChange([...selectedIds, id], id);
      }
      return;
    }

    lastClickedIdRef.current = id;
    onSelectionChange([id], id);
  };

  const toggleCheckbox = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    lastClickedIdRef.current = id;
    if (selectedSet.has(id)) {
      const next = selectedIds.filter((s) => s !== id);
      onSelectionChange(next, next[next.length - 1] ?? null);
    } else {
      onSelectionChange([...selectedIds, id], id);
    }
  };

  return (
    <aside className="w-[300px] shrink-0 bg-[#1B1D21] border-r border-[#2A2D34] flex flex-col min-h-0">
      {/* Header & Actions */}
      <div className="p-3 border-b border-[#2A2D34] space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[13px] font-semibold text-[#F0F2F5] whitespace-nowrap">
              Layer
            </span>
            <span className="text-[12px] font-mono tabular-nums text-[#7D8594]">
              {nodes.filter((n) => n.kind === 'layer').length}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              title="Hoàn tác 1 bước (Ctrl+Z)"
              className="p-1.5 rounded border border-[#323640] bg-[#23262D] hover:bg-[#2E323B] text-[#E2E6ED] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              title="Tiến lại 1 bước (Ctrl+Shift+Z)"
              className="p-1.5 rounded border border-[#323640] bg-[#23262D] hover:bg-[#2E323B] text-[#E2E6ED] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onSaveNow}
              disabled={nodes.length === 0}
              title="Lưu ngay vào trình duyệt (Ctrl+S)"
              className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                savingState === 'saved'
                  ? 'border-[#16A34A]/60 bg-[#14532D]/40 text-[#86EFAC]'
                  : 'border-[#323640] bg-[#23262D] hover:bg-[#2E323B] text-[#E2E6ED]'
              }`}
            >
              {savingState === 'saved' ? (
                <>
                  <Check className="w-3 h-3" />
                  <span>Đã lưu</span>
                </>
              ) : (
                <>
                  <Save className="w-3 h-3" />
                  <span>Lưu</span>
                </>
              )}
            </button>
            {nodes.length > 0 && (
              <button
                type="button"
                onClick={onClearAll}
                className="text-[11px] text-[#8E96A4] hover:text-[#F87171] transition-colors whitespace-nowrap cursor-pointer ml-0.5"
              >
                Xóa
              </button>
            )}
          </div>
        </div>

        {/* Folder, Add PNG & Sheet Slicer buttons */}
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="flex-1 py-2 px-2.5 rounded-md bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0" />
              <span>Chọn thư mục</span>
            </button>
            <button
              type="button"
              onClick={() => addFilesInputRef.current?.click()}
              title="Chọn 1 hoặc nhiều file ảnh PNG lẻ để thêm vào"
              className="py-2 px-2.5 rounded-md bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
            >
              <ImagePlus className="w-3.5 h-3.5 shrink-0" />
              <span>Thêm PNG</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onOpenSlicer}
            title="Chỉnh ảnh, cắt gọn, xóa mảng màu, cục tẩy và tách khung từ bảng ảnh"
            className="w-full py-1.5 px-2.5 rounded-md bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#93C5FD] hover:text-white text-[12px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Scissors className="w-3.5 h-3.5 shrink-0" />
            <span>Chỉnh ảnh</span>
          </button>
        </div>

        {nodes.length > 0 && (
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] text-[#7D8594] truncate min-w-0" title={folderName ?? ''}>
              {folderName ? `${folderName}` : 'Chọn nhiều để gộp'}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              {(() => {
                const selNodes = nodes.filter((n) => selectedSet.has(n.id));
                const affectedLayers = selNodes.flatMap((n) =>
                  n.kind === 'layer'
                    ? [n]
                    : nodes.filter((c) => c.kind === 'layer' && c.parentId === n.id)
                );
                const anyLinkOn = affectedLayers.some((l) => Boolean(l.variantsLinked));
                const allLinkOn =
                  affectedLayers.length > 0 && affectedLayers.every((l) => Boolean(l.variantsLinked));
                const canLink = affectedLayers.length > 0;
                return (
                  <button
                    type="button"
                    onClick={() => onToggleLink()}
                    disabled={!canLink}
                    title={
                      allLinkOn
                        ? 'Đang BẬT liên kết cụm ảnh — sửa 1 ảnh sẽ sửa tất cả ảnh trong cụm & xương đi theo. Bấm để tắt.'
                        : 'Bật liên kết cụm ảnh — sửa kích thước/vị trí/góc xoay của 1 ảnh sẽ áp dụng cho mọi ảnh trong cụm & xương đi theo'
                    }
                    className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition-colors whitespace-nowrap cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                      anyLinkOn
                        ? 'bg-[#14532D]/50 hover:bg-[#166534]/60 text-[#86EFAC] border-[#22C55E]/60'
                        : 'bg-[#23262D] hover:bg-[#2E323B] text-[#C5CBD6] border-[#323640]'
                    }`}
                  >
                    {anyLinkOn ? <Link2 className="w-3 h-3" /> : <Link2Off className="w-3 h-3" />}
                    <span>{allLinkOn ? 'Đang LK' : 'Liên kết'}</span>
                  </button>
                );
              })()}
              <button
                type="button"
                onClick={onGroupSelected}
                disabled={selectedIds.length === 0}
                title="Gộp các layer đang chọn thành 1 Group (Ctrl+G)"
                className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#253147] hover:bg-[#2F4160] text-[#93C5FD] border border-[#3B82F6]/40 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
              >
                <FolderPlus className="w-3 h-3" />
                <span>
                  Gộp{selectedIds.length > 1 ? ` (${selectedIds.length})` : ''}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Tree Layer list */}
      <div className="flex-1 overflow-y-auto min-h-0">
        {flatRows.length === 0 ? (
          <div className="px-4 py-8 text-center text-[12px] text-[#7D8594] leading-relaxed">
            Chọn thư mục hoặc bấm <strong>Thêm PNG</strong> để tải ảnh theo đúng kích thước và tọa độ gốc.
          </div>
        ) : (
          <ul className="divide-y divide-[#22252B]">
            {flatRows.map(({ node, depth }) => {
              const isSelected = selectedSet.has(node.id);
              const isPrimary = node.id === primarySelectedId;
              const isDropBefore = dropTarget?.id === node.id && dropTarget.mode === 'before';
              const isDropInside = dropTarget?.id === node.id && dropTarget.mode === 'inside';
              const isDropMerge = dropTarget?.id === node.id && dropTarget.mode === 'merge';
              const childCount =
                node.kind === 'group'
                  ? nodes.filter((n) => n.parentId === node.id).length
                  : 0;

              return (
                <li
                  key={node.id}
                  draggable={editingId !== node.id}
                  onDragStart={(e) => {
                    setDragId(node.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', node.id);
                  }}
                  onDragOver={(e) => {
                    if (!dragId || dragId === node.id) return;
                    e.preventDefault();
                    const rect = e.currentTarget.getBoundingClientRect();
                    const relY = (e.clientY - rect.top) / rect.height;
                    const draggedNode = nodes.find((n) => n.id === dragId);
                    if (node.kind === 'group' && relY > 0.25 && relY < 0.85) {
                      setDropTarget({ id: node.id, mode: 'inside' });
                    } else if (
                      draggedNode?.kind === 'layer' &&
                      node.kind === 'layer' &&
                      relY > 0.22 &&
                      relY < 0.78
                    ) {
                      setDropTarget({ id: node.id, mode: 'merge' });
                    } else {
                      setDropTarget({ id: node.id, mode: 'before' });
                    }
                  }}
                  onDragLeave={() => {
                    if (dropTarget?.id === node.id) setDropTarget(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const target = dropTarget;
                    setDropTarget(null);
                    if (dragId && dragId !== node.id && target) {
                      if (target.mode === 'merge') {
                        onMergeLayerIntoTarget(dragId, node.id);
                      } else {
                        onDropNode(dragId, node.id, target.mode);
                      }
                    }
                    setDragId(null);
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDropTarget(null);
                  }}
                  onClick={(e) => handleRowClick(e, node.id)}
                  onDoubleClick={(e) => {
                    if (editingId === node.id) return;
                    if (node.kind === 'layer') {
                      e.stopPropagation();
                      onEditImage(node.id, 'erase');
                    } else {
                      e.stopPropagation();
                      setEditingId(node.id);
                      setEditingName(node.name);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!selectedSet.has(node.id)) {
                      onSelectionChange([node.id], node.id);
                    }
                    const menuW = 196;
                    const menuH = node.kind === 'layer' ? 305 : 190;
                    const x = Math.min(window.innerWidth - menuW - 8, Math.max(8, e.clientX));
                    const y = Math.min(window.innerHeight - menuH - 8, Math.max(8, e.clientY));
                    setContextMenu({ nodeId: node.id, x, y });
                  }}
                  title={
                    node.kind === 'layer'
                      ? 'Nhấn đúp để mở Chỉnh ảnh · Chuột phải để chọn chế độ'
                      : 'Nhấn đúp để đổi tên · Chuột phải để mở menu'
                  }
                  style={{ paddingLeft: 8 + depth * 16 }}
                  className={`group flex items-center gap-2 pr-2 py-1.5 cursor-pointer transition-colors ${
                    isPrimary
                      ? 'bg-[#253147] text-[#F0F2F5]'
                      : isSelected
                      ? 'bg-[#1F293B] text-[#E2E6ED]'
                      : 'hover:bg-[#22252B] text-[#C5CBD6]'
                  } ${isDropBefore ? 'border-t-2 border-t-[#3B82F6]' : ''} ${
                    isDropInside ? 'ring-1 ring-inset ring-[#3B82F6] bg-[#253147]/70' : ''
                  } ${isDropMerge ? 'ring-1 ring-inset ring-[#F59E0B] bg-[#453112]/45' : ''}`}
                >
                  <button
                    type="button"
                    onClick={(e) => toggleCheckbox(e, node.id)}
                    title="Tích chọn nhiều layer"
                    className={`w-3.5 h-3.5 rounded-sm border shrink-0 flex items-center justify-center transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#3B82F6] border-[#3B82F6] text-white'
                        : 'border-[#444B59] bg-transparent opacity-40 group-hover:opacity-100'
                    }`}
                  >
                    {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </button>

                  {node.kind === 'group' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleExpand(node.id);
                      }}
                      className="p-0.5 text-[#8E96A4] hover:text-white shrink-0 cursor-pointer"
                    >
                      {(node.expanded ?? true) ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}

                  {node.kind === 'group' ? (
                    <div className="w-8 h-8 rounded shrink-0 bg-[#262A33] border border-[#363B46] flex items-center justify-center text-[#60A5FA]">
                      <Folder className="w-4 h-4" />
                    </div>
                  ) : (
                    <div className="w-8 h-8 rounded shrink-0 checker-bg-sm border border-[#323640] flex items-center justify-center overflow-hidden">
                      <img
                        src={getActiveLayerMedia(node).src}
                        alt={node.name}
                        className={`max-w-full max-h-full object-contain ${
                          !node.visible ? 'opacity-30' : ''
                        }`}
                      />
                    </div>
                  )}

                  <div className="flex-1 min-w-0">
                    {editingId === node.id ? (
                      <input
                        autoFocus
                        type="text"
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onBlur={commitRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitRename();
                          if (e.key === 'Escape') setEditingId(null);
                        }}
                        onClick={(e) => e.stopPropagation()}
                        className="w-full bg-[#141517] border border-[#3B82F6] rounded px-1.5 py-0.5 text-[12px] text-white focus:outline-none"
                      />
                    ) : (
                      <div
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          if (node.kind === 'layer') {
                            onEditImage(node.id, 'erase');
                          } else {
                            setEditingId(node.id);
                            setEditingName(node.name);
                          }
                        }}
                        title={
                          node.kind === 'layer'
                            ? 'Nhấn đúp để mở Chỉnh ảnh · Chuột phải để đổi tên hoặc chọn chế độ'
                            : 'Nhấn đúp để đổi tên'
                        }
                        className={`text-[12px] font-medium truncate ${
                          !node.visible ? 'opacity-45' : ''
                        }`}
                      >
                        {node.name}
                      </div>
                    )}
                    <div className="text-[10px] font-mono tabular-nums text-[#7D8594] truncate">
                      {node.kind === 'group'
                        ? `Group · ${childCount} mục`
                        : `${node.width}×${node.height}px`}
                      {node.rotation !== 0 ? ` · ${node.rotation}°` : ''}
                      {(node.offsetX ?? 0) !== 0 || (node.offsetY ?? 0) !== 0
                        ? ` · Δ(${Math.round(node.offsetX ?? 0)},${Math.round(node.offsetY ?? 0)})`
                        : ''}
                    </div>
                  </div>

                  {node.kind === 'layer' &&
                    (node.variantsLinked || (node.variants && node.variants.length > 0)) && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleLink(node.id);
                        }}
                        title={
                          node.variantsLinked
                            ? 'Đang liên kết tất cả ảnh trong cụm (xương đi theo) — bấm để tắt'
                            : 'Đang chỉnh riêng từng ảnh — bấm để liên kết tất cả (xương đi theo)'
                        }
                        className={`p-0.5 rounded shrink-0 hover:bg-[#2F343D] cursor-pointer ${
                          node.variantsLinked ? 'text-[#4ADE80]' : 'text-[#6B7280] opacity-70 hover:text-white'
                        }`}
                      >
                        {node.variantsLinked ? (
                          <Link2 className="w-3 h-3" />
                        ) : (
                          <Link2Off className="w-3 h-3" />
                        )}
                      </button>
                    )}

                  {isDropMerge ? (
                    <span className="px-1.5 py-0.5 rounded bg-[#F59E0B] text-[#141517] text-[9px] font-semibold shrink-0">
                      Gộp ảnh
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenVariants(node.id);
                      }}
                      title={
                        node.kind === 'group'
                          ? 'Quản lý kho ảnh trang phục của Group'
                          : node.variants && node.variants.length > 0
                          ? `Quản lý ${node.variants.length + 1} ảnh trong bộ phận này`
                          : 'Mở kho ảnh (kéo thả layer khác vào đây hoặc thêm PNG)'
                      }
                      className={`p-1 rounded hover:bg-[#2F343D] transition-colors shrink-0 cursor-pointer flex items-center gap-0.5 ${
                        node.kind === 'layer' && node.variants && node.variants.length > 0
                          ? 'text-[#60A5FA]'
                          : 'text-[#6B7280] opacity-55 group-hover:opacity-100 hover:text-white'
                      }`}
                    >
                      <Images className="w-3.5 h-3.5" />
                      {node.kind === 'layer' && node.variants && node.variants.length > 0 && (
                        <span className="text-[9px] font-mono tabular-nums leading-none">
                          {node.variants.length + 1}
                        </span>
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleVisibility(node.id);
                    }}
                    title={node.visible ? 'Ẩn' : 'Hiện'}
                    className={`p-1 rounded hover:bg-[#2F343D] transition-colors shrink-0 cursor-pointer ${
                      node.visible ? 'text-[#9BA1AC]' : 'text-[#525866]'
                    }`}
                  >
                    {node.visible ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Selected item controls + compact reset row at bottom */}
      {primaryNode && (
        <div className="p-3 border-t border-[#2A2D34] bg-[#17191D] space-y-2.5 shrink-0">
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onMoveSibling(primaryNode.id, 'up')}
                title="Đưa lên trên"
                className="p-1.5 text-[#C5CBD6] hover:text-white bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] rounded transition-colors cursor-pointer"
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onMoveSibling(primaryNode.id, 'down')}
                title="Đưa xuống dưới"
                className="p-1.5 text-[#C5CBD6] hover:text-white bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] rounded transition-colors cursor-pointer"
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>
              {primaryNode.kind === 'layer' && (
                <>
                  <button
                    type="button"
                    onClick={() => onCropLayer(primaryNode.id)}
                    title="Cắt gọn ảnh đang hiển thị hoặc tách vùng chọn thành layer mới"
                    className="flex items-center gap-1 px-2 py-1 text-[11px] text-[#C5CBD6] hover:text-white bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] rounded transition-colors cursor-pointer"
                  >
                    <Crop className="w-3 h-3 text-[#60A5FA]" />
                    <span>Cắt</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReplaceTargetId(primaryNode.id);
                      replaceInputRef.current?.click();
                    }}
                    title="Thay file PNG mới cho layer này (giữ nguyên vị trí, group & xương)"
                    className="flex items-center gap-1 px-2 py-1 text-[11px] text-[#C5CBD6] hover:text-white bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] rounded transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Thay</span>
                  </button>
                </>
              )}
              {primaryNode.kind === 'group' && (
                <button
                  type="button"
                  onClick={() => onUngroup(primaryNode.id)}
                  title="Bỏ gộp group"
                  className="flex items-center gap-1 px-2 py-1 text-[11px] text-[#C5CBD6] hover:text-white bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] rounded transition-colors cursor-pointer"
                >
                  <Ungroup className="w-3.5 h-3.5" />
                  <span>Bỏ group</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onDuplicateSelected}
                title="Nhân bản nhanh (Ctrl+D) — tự ghép cặp liên kết sẵn"
                className="p-1.5 text-[#C5CBD6] hover:text-white bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] rounded transition-colors cursor-pointer"
              >
                <CopyPlus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onCopySelected}
                title="Sao chép mục đang chọn (Ctrl+C)"
                className="p-1.5 text-[#C5CBD6] hover:text-white bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] rounded transition-colors cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
              {hasClipboard && (
                <button
                  type="button"
                  onClick={onPasteClipboard}
                  title="Dán bản sao (Ctrl+V)"
                  className="p-1.5 text-[#93C5FD] hover:text-white bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 rounded transition-colors cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onDeleteNode(primaryNode.id)}
                title={primaryNode.kind === 'group' ? 'Xóa cả group' : 'Xóa layer này'}
                className="p-1.5 text-[#C5CBD6] hover:text-[#F87171] bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] rounded transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between text-[11px] mb-1">
              <span className="text-[#8E96A4]">Độ mờ</span>
              <span className="font-mono tabular-nums text-[#E2E6ED]">
                {Math.round(primaryNode.opacity * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={primaryNode.opacity}
              onChange={(e) => onChangeOpacity(primaryNode.id, Number(e.target.value))}
              className="w-full accent-[#3B82F6] h-1.5 bg-[#2A2D34] rounded cursor-pointer"
            />
          </div>

          {/* Quick numbered skin switch for LAYER */}
          {primaryNode.kind === 'layer' && primaryLayerSlots.length > 1 && (
            <div className="pt-2 border-t border-[#25282F] space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[#8E96A4] shrink-0">Ảnh số</span>
                <div className="flex items-center gap-1 flex-wrap justify-end">
                  {primaryLayerSlots.map((slot) => {
                    const isActive = (primaryNode.activeVariantId ?? 'default') === slot.variantId;
                    return (
                      <button
                        key={slot.variantId}
                        type="button"
                        onClick={() => onSelectVariant(primaryNode.id, slot.variantId)}
                        title={slot.label}
                        className={`min-w-[22px] h-5 px-1.5 rounded text-[11px] font-mono tabular-nums border cursor-pointer transition-colors ${
                          isActive
                            ? 'bg-[#3B82F6] border-[#3B82F6] text-white font-semibold'
                            : 'bg-[#23262D] border-[#323640] text-[#C5CBD6] hover:text-white hover:border-[#4B5563]'
                        }`}
                      >
                        {slot.slotNumber}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => onToggleLink(primaryNode.id)}
                    title={
                      primaryNode.variantsLinked
                        ? 'Đang BẬT liên kết tất cả ảnh — sửa 1 ảnh sẽ áp dụng cho mọi ảnh & xương đi theo'
                        : 'Bấm để liên kết tất cả ảnh trong cụm (xương đi theo)'
                    }
                    className={`p-1 rounded border cursor-pointer shrink-0 transition-colors ${
                      primaryNode.variantsLinked
                        ? 'bg-[#14532D]/50 border-[#22C55E]/60 text-[#86EFAC]'
                        : 'bg-[#23262D] hover:bg-[#2E323B] border-[#323640] text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    {primaryNode.variantsLinked ? (
                      <Link2 className="w-3 h-3" />
                    ) : (
                      <Link2Off className="w-3 h-3" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenVariants(primaryNode.id)}
                    title="Mở kho ảnh để chỉnh số & quản lý ảnh"
                    className="p-1 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#93C5FD] cursor-pointer shrink-0"
                  >
                    <Images className="w-3 h-3" />
                  </button>
                </div>
              </div>

              {primaryActiveMedia && (
                <div className="flex items-center gap-1.5 text-[10px]">
                  <span className="text-[#7D8594] shrink-0">
                    {editingPerImage ? `Vị trí #${primaryActiveMedia.slotNumber}` : 'Vị trí chung'}
                  </span>
                  <label className="flex-1 flex items-center gap-1 bg-[#111316] border border-[#2E323B] rounded px-1.5 py-0.5 text-[#8E96A4]">
                    <span>X</span>
                    <input
                      type="number"
                      step={1}
                      value={Math.round(
                        editingPerImage ? primaryActiveMedia.offsetX : primaryNode.offsetX ?? 0
                      )}
                      onChange={(e) =>
                        onUpdateActiveImageOffset(
                          primaryNode.id,
                          Number(e.target.value) || 0,
                          editingPerImage ? primaryActiveMedia.offsetY : primaryNode.offsetY ?? 0
                        )
                      }
                      className="w-full min-w-0 bg-transparent text-[#E2E6ED] font-mono tabular-nums focus:outline-none text-right"
                    />
                  </label>
                  <label className="flex-1 flex items-center gap-1 bg-[#111316] border border-[#2E323B] rounded px-1.5 py-0.5 text-[#8E96A4]">
                    <span>Y</span>
                    <input
                      type="number"
                      step={1}
                      value={Math.round(
                        editingPerImage ? primaryActiveMedia.offsetY : primaryNode.offsetY ?? 0
                      )}
                      onChange={(e) =>
                        onUpdateActiveImageOffset(
                          primaryNode.id,
                          editingPerImage ? primaryActiveMedia.offsetX : primaryNode.offsetX ?? 0,
                          Number(e.target.value) || 0
                        )
                      }
                      className="w-full min-w-0 bg-transparent text-[#E2E6ED] font-mono tabular-nums focus:outline-none text-right"
                    />
                  </label>
                </div>
              )}
            </div>
          )}

          {/* Quick numbered costume switch for GROUP (switches every child layer together; missing numbers use highest slot) */}
          {primaryNode.kind === 'group' && primaryGroupSlots.length > 1 && (
            <div className="pt-2 border-t border-[#25282F] flex items-center justify-between gap-2 text-[11px]">
              <span className="text-[#8E96A4] shrink-0">Trang phục</span>
              <div className="flex items-center gap-1 flex-wrap justify-end">
                {primaryGroupSlots.map((num) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => onSelectGroupSlot(primaryNode.id, num)}
                    title={`Đổi toàn bộ ảnh trong Group sang số ${num} (bộ phận không có sẽ dùng số cao nhất)`}
                    className="min-w-[22px] h-5 px-1.5 rounded text-[11px] font-mono tabular-nums border bg-[#23262D] border-[#323640] text-[#E2E6ED] hover:bg-[#3B82F6] hover:border-[#3B82F6] hover:text-white cursor-pointer transition-colors"
                  >
                    {num}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => onOpenVariants(primaryNode.id)}
                  title="Mở kho ảnh trang phục của Group"
                  className="p-1 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#93C5FD] cursor-pointer shrink-0"
                >
                  <Images className="w-3 h-3" />
                </button>
              </div>
            </div>
          )}

          {/* Compact angle / position / Reset row at the bottom */}
          {(() => {
            const activeRot =
              editingPerImage && primaryActiveMedia
                ? primaryActiveMedia.rotation
                : primaryNode.rotation;
            const activeOx =
              editingPerImage && primaryActiveMedia
                ? primaryActiveMedia.offsetX
                : primaryNode.offsetX ?? 0;
            const activeOy =
              editingPerImage && primaryActiveMedia
                ? primaryActiveMedia.offsetY
                : primaryNode.offsetY ?? 0;
            const activeSx =
              editingPerImage && primaryActiveMedia
                ? primaryActiveMedia.scaleX
                : primaryNode.scaleX ?? 1;
            const activeSy =
              editingPerImage && primaryActiveMedia
                ? primaryActiveMedia.scaleY
                : primaryNode.scaleY ?? 1;
            const activeSkew =
              editingPerImage && primaryActiveMedia
                ? primaryActiveMedia.skewX
                : primaryNode.skewX ?? 0;
            const activeFlipX =
              editingPerImage && primaryActiveMedia
                ? primaryActiveMedia.flipX
                : Boolean(primaryNode.flipX);
            const activeFlipY =
              editingPerImage && primaryActiveMedia
                ? primaryActiveMedia.flipY
                : Boolean(primaryNode.flipY);
            const hasScaleOrSkew =
              activeSx !== 1 || activeSy !== 1 || activeSkew !== 0 || activeFlipX || activeFlipY;
            const hasOffset = activeOx !== 0 || activeOy !== 0;
            const showRow =
              primaryNode.bone ||
              activeRot !== 0 ||
              hasOffset ||
              hasScaleOrSkew ||
              anyTransformed;
            if (!showRow) return null;
            return (
              <div className="pt-2 border-t border-[#25282F] space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-mono tabular-nums text-[#C5CBD6] truncate">
                    {editingPerImage && primaryActiveMedia
                      ? `Ảnh #${primaryActiveMedia.slotNumber} · ${activeRot}°${
                          hasScaleOrSkew
                            ? ` · ${Math.round(activeSx * 100)}×${Math.round(activeSy * 100)}%`
                            : ''
                        }`
                      : activeRot !== 0 || primaryNode.bone
                      ? `Góc: ${activeRot}°`
                      : 'Góc: 0°'}
                  </span>
                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    {activeRot !== 0 && (
                      <button
                        type="button"
                        onClick={() => onResetRotation(primaryNode.id)}
                        title={
                          editingPerImage
                            ? 'Đưa góc xoay riêng của ảnh này về 0°'
                            : 'Đưa góc xoay mục này về 0°'
                        }
                        className="flex items-center gap-1 text-[#9BA1AC] hover:text-white cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Về 0°</span>
                      </button>
                    )}
                    {hasOffset && (
                      <button
                        type="button"
                        onClick={() => onResetOffset(primaryNode.id)}
                        title={
                          editingPerImage
                            ? 'Đưa vị trí riêng của ảnh này về (0, 0)'
                            : 'Đưa vị trí mục này về tọa độ gốc (0, 0)'
                        }
                        className="text-[#9BA1AC] hover:text-white cursor-pointer"
                      >
                        Về gốc
                      </button>
                    )}
                    {hasScaleOrSkew && (
                      <button
                        type="button"
                        onClick={() => onResetScaleSkew(primaryNode.id)}
                        title={
                          editingPerImage
                            ? 'Đưa co giãn & nghiêng riêng của ảnh này về mặc định (100%, 0°)'
                            : 'Đưa co giãn & nghiêng về mặc định (100%, 0°)'
                        }
                        className="text-[#9BA1AC] hover:text-[#FCD34D] cursor-pointer"
                      >
                        100%
                      </button>
                    )}
                    {anyTransformed && (
                      <button
                        type="button"
                        onClick={onResetAllRotations}
                        title="Reset toàn bộ góc xoay, vị trí & co giãn của tất cả layer & group về mặc định"
                        className="text-[#9BA1AC] hover:text-[#93C5FD] cursor-pointer"
                      >
                        Reset hết
                      </button>
                    )}
                    {primaryNode.bone && (
                      <button
                        type="button"
                        onClick={() => onDeleteBone(primaryNode.id)}
                        className="text-[#FCA5A5] hover:text-[#F87171] font-medium cursor-pointer"
                      >
                        Xóa xương
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Hidden inputs */}
      <input
        ref={folderInputRef}
        type="file"
        accept="image/png,.png"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onSelectFolder(e.target.files);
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
            onAddPngFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />
      {/* Context Menu on Right-Click */}
      {contextMenu &&
        (() => {
          const target = nodes.find((n) => n.id === contextMenu.nodeId);
          if (!target) return null;
          const run = (fn: () => void) => {
            setContextMenu(null);
            fn();
          };
          return (
            <div
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
              style={{ left: contextMenu.x, top: contextMenu.y }}
              className="fixed z-50 w-[196px] rounded-md bg-[#1F2228] border border-[#363B46] shadow-2xl py-1 text-[12px] text-[#E2E6ED]"
            >
              {target.kind === 'layer' ? (
                <>
                  <button
                    type="button"
                    onClick={() => run(() => onEditImage(target.id, 'erase'))}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#253147] text-[#93C5FD] hover:text-white cursor-pointer text-left font-medium"
                  >
                    <Scissors className="w-3.5 h-3.5 shrink-0" />
                    <span>Chỉnh ảnh (Xóa màu)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => run(() => onEditImage(target.id, 'brush'))}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                  >
                    <Brush className="w-3.5 h-3.5 shrink-0 text-[#F0ABFC]" />
                    <span>Cục tẩy</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => run(() => onEditImage(target.id, 'crop'))}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                  >
                    <Crop className="w-3.5 h-3.5 shrink-0 text-[#6EE7B7]" />
                    <span>Cắt ảnh</span>
                  </button>
                  <div className="my-1 border-t border-[#2E323B]" />
                  <button
                    type="button"
                    onClick={() => run(() => onOpenVariants(target.id))}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                  >
                    <Images className="w-3.5 h-3.5 shrink-0 text-[#60A5FA]" />
                    <span>Kho ảnh</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      run(() => {
                        setEditingId(target.id);
                        setEditingName(target.name);
                      })
                    }
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                  >
                    <Pencil className="w-3.5 h-3.5 shrink-0 text-[#9BA1AC]" />
                    <span>Đổi tên</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      run(() => {
                        setReplaceTargetId(target.id);
                        replaceInputRef.current?.click();
                      })
                    }
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                  >
                    <RefreshCw className="w-3.5 h-3.5 shrink-0 text-[#9BA1AC]" />
                    <span>Thay PNG</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => run(() => onOpenVariants(target.id))}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                  >
                    <Images className="w-3.5 h-3.5 shrink-0 text-[#60A5FA]" />
                    <span>Kho ảnh Group</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      run(() => {
                        setEditingId(target.id);
                        setEditingName(target.name);
                      })
                    }
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                  >
                    <Pencil className="w-3.5 h-3.5 shrink-0 text-[#9BA1AC]" />
                    <span>Đổi tên</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => run(() => onUngroup(target.id))}
                    className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                  >
                    <Ungroup className="w-3.5 h-3.5 shrink-0 text-[#9BA1AC]" />
                    <span>Bỏ group</span>
                  </button>
                </>
              )}
              <div className="my-1 border-t border-[#2E323B]" />
              <button
                type="button"
                onClick={() => run(onDuplicateSelected)}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
              >
                <CopyPlus className="w-3.5 h-3.5 shrink-0 text-[#93C5FD]" />
                <span>Nhân bản (Ctrl+D)</span>
              </button>
              <button
                type="button"
                onClick={() => run(() => onToggleLink(target.id))}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
              >
                {target.variantsLinked ? (
                  <Link2Off className="w-3.5 h-3.5 shrink-0 text-[#86EFAC]" />
                ) : (
                  <Link2 className="w-3.5 h-3.5 shrink-0 text-[#86EFAC]" />
                )}
                <span>
                  {target.kind === 'group'
                    ? 'Liên kết tất cả trong Group'
                    : target.variantsLinked
                    ? 'Tắt liên kết cụm ảnh'
                    : 'Liên kết tất cả cụm ảnh'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => run(onCopySelected)}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
              >
                <Copy className="w-3.5 h-3.5 shrink-0 text-[#9BA1AC]" />
                <span>Sao chép</span>
              </button>
              {hasClipboard && (
                <button
                  type="button"
                  onClick={() => run(onPasteClipboard)}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#2B303A] cursor-pointer text-left"
                >
                  <ClipboardPaste className="w-3.5 h-3.5 shrink-0 text-[#93C5FD]" />
                  <span>Dán</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => run(() => onDeleteNode(target.id))}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-[#3B181C] text-[#FCA5A5] hover:text-white cursor-pointer text-left"
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>{target.kind === 'group' ? 'Xóa group' : 'Xóa layer'}</span>
              </button>
            </div>
          );
        })()}

      <input
        ref={replaceInputRef}
        type="file"
        accept="image/png,.png"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f && replaceTargetId) {
            onReplaceLayerPng(replaceTargetId, f);
          }
          setReplaceTargetId(null);
          e.target.value = '';
        }}
      />
    </aside>
  );
};
