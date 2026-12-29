import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Crop,
  Images,
  Link2,
  Link2Off,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { SceneNode } from '../types/layer';
import {
  getDescendantLayers,
  getGroupAvailableSlots,
  getLayerImageSlots,
} from '../utils/treeMath';

interface SpriteVariantsModalProps {
  open: boolean;
  onClose: () => void;
  targetNode: SceneNode | null; // Can be a Layer OR a Group!
  allNodes: SceneNode[]; // Displayed nodes (live animated pose if timeline open)
  animOpen: boolean;
  currentFrame: number;
  onAddVariants: (layerId: string, files: FileList) => void;
  onSelectVariant: (layerId: string, variantId: string) => void;
  onSelectGroupSlot: (groupId: string, slotNumber: number) => void;
  onUpdateBaseImage: (
    layerId: string,
    patch: {
      label?: string;
      slotNumber?: number;
      offsetX?: number;
      offsetY?: number;
      scaleX?: number;
      scaleY?: number;
      skewX?: number;
      rotation?: number;
      flipX?: boolean;
      flipY?: boolean;
    }
  ) => void;
  onUpdateVariant: (
    layerId: string,
    variantId: string,
    patch: {
      label?: string;
      slotNumber?: number;
      offsetX?: number;
      offsetY?: number;
      scaleX?: number;
      scaleY?: number;
      skewX?: number;
      rotation?: number;
      flipX?: boolean;
      flipY?: boolean;
    }
  ) => void;
  onToggleVariantsLinked: (nodeId: string) => void;
  onDeleteVariant: (layerId: string, variantId: string) => void;
  onExtractVariantToLayer: (layerId: string, variantId: string) => void;
  onCropVariant: (layerId: string, variantId: string) => void;
  onRenameNode: (nodeId: string, name: string) => void;
}

export const SpriteVariantsModal: React.FC<SpriteVariantsModalProps> = ({
  open,
  onClose,
  targetNode,
  allNodes,
  animOpen,
  currentFrame,
  onAddVariants,
  onSelectVariant,
  onSelectGroupSlot,
  onUpdateBaseImage,
  onUpdateVariant,
  onToggleVariantsLinked,
  onDeleteVariant,
  onExtractVariantToLayer,
  onCropVariant,
  onRenameNode,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [editingPartId, setEditingPartId] = useState<string | null>(null);
  const [editingPartName, setEditingPartName] = useState('');
  const [dragHover, setDragHover] = useState(false);

  const isGroup = targetNode?.kind === 'group';

  // For groups, list all child layers belonging to this group in top-down display order
  const groupLayers = useMemo(() => {
    if (!targetNode || targetNode.kind !== 'group') return [];
    return getDescendantLayers(allNodes, targetNode.id).slice().reverse();
  }, [allNodes, targetNode]);

  const groupSlots = useMemo(() => {
    if (!targetNode || targetNode.kind !== 'group') return [];
    return getGroupAvailableSlots(allNodes, targetNode.id);
  }, [allNodes, targetNode]);

  useEffect(() => {
    if (!open || !targetNode) return;
    if (targetNode.kind === 'group') {
      if (!selectedPartId || !groupLayers.some((l) => l.id === selectedPartId)) {
        setSelectedPartId(groupLayers[0]?.id ?? null);
      }
    } else {
      setSelectedPartId(targetNode.id);
    }
  }, [open, targetNode, groupLayers, selectedPartId]);

  if (!open || !targetNode) return null;

  const activeLayer: SceneNode | null = isGroup
    ? groupLayers.find((l) => l.id === selectedPartId) ?? groupLayers[0] ?? null
    : targetNode;

  const slots = activeLayer ? getLayerImageSlots(activeLayer) : [];
  const activeId = activeLayer?.activeVariantId ?? 'default';

  const commitPartRename = () => {
    if (editingPartId && editingPartName.trim()) {
      onRenameNode(editingPartId, editingPartName.trim());
    }
    setEditingPartId(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className={`w-full max-w-3xl bg-[#1B1D21] border rounded-lg overflow-hidden shadow-2xl flex flex-col max-h-[88vh] transition-colors ${
          dragHover ? 'border-[#3B82F6] ring-2 ring-[#3B82F6]/40' : 'border-[#2F343D]'
        }`}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          if (!activeLayer) return;
          e.preventDefault();
          setDragHover(true);
        }}
        onDragLeave={() => setDragHover(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragHover(false);
          if (activeLayer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onAddVariants(activeLayer.id, e.dataTransfer.files);
          }
        }}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#2A2D34] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Images className="w-4 h-4 text-[#60A5FA] shrink-0" />
            <h2 className="text-[14px] font-semibold text-[#F0F2F5] truncate">
              {isGroup ? `Kho ảnh Group — ${targetNode.name}` : `Kho ảnh — ${targetNode.name}`}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {(() => {
              const linkedState = isGroup
                ? groupLayers.length > 0 && groupLayers.every((l) => Boolean(l.variantsLinked))
                : Boolean(activeLayer?.variantsLinked);
              const disabled = isGroup ? groupLayers.length === 0 : !activeLayer;
              return (
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onToggleVariantsLinked(isGroup ? targetNode.id : activeLayer!.id)}
                  title={
                    linkedState
                      ? 'Đang BẬT liên kết — sửa kích thước/vị trí/góc xoay của 1 ảnh sẽ áp dụng cho TẤT CẢ ảnh trong cụm và xương đi theo'
                      : 'Đang TẮT liên kết — mỗi ảnh đang chỉnh riêng. Bấm để liên kết toàn bộ ảnh trong cụm (xương đi theo)'
                  }
                  className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                    linkedState
                      ? 'bg-[#14532D]/50 hover:bg-[#166534]/60 text-[#86EFAC] border-[#22C55E]/60'
                      : 'bg-[#23262D] hover:bg-[#2E323B] text-[#C5CBD6] border-[#323640]'
                  }`}
                >
                  {linkedState ? <Link2 className="w-3.5 h-3.5" /> : <Link2Off className="w-3.5 h-3.5" />}
                  <span>{linkedState ? 'Đang liên kết' : 'Liên kết tất cả'}</span>
                </button>
              );
            })()}

            {isGroup && groupSlots.length > 1 && (
              <div className="flex items-center gap-1 bg-[#141517] border border-[#2A2D34] rounded px-1.5 py-0.5">
                <span className="text-[10px] text-[#8E96A4] mr-0.5">Đổi cả bộ:</span>
                {groupSlots.map((num) => (
                  <button
                    key={num}
                    type="button"
                    onClick={() => onSelectGroupSlot(targetNode.id, num)}
                    title={`Đổi toàn bộ ảnh trong Group sang số ${num} (bộ phận thiếu sẽ dùng số cao nhất)`}
                    className="min-w-[20px] h-5 px-1 rounded text-[11px] font-mono tabular-nums bg-[#23262D] hover:bg-[#3B82F6] text-[#E2E6ED] hover:text-white transition-colors cursor-pointer"
                  >
                    {num}
                  </button>
                ))}
              </div>
            )}

            {activeLayer && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-semibold bg-[#3B82F6] hover:bg-[#2563EB] text-white cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Thêm ảnh PNG</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded text-[#8E96A4] hover:text-white hover:bg-[#2A2D34] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Group Part Tabs (named after each child layer, double-click or click pencil to rename) */}
        {isGroup && (
          <div className="px-4 py-2 border-b border-[#25282F] bg-[#17191D] flex items-center gap-1.5 overflow-x-auto shrink-0">
            {groupLayers.length === 0 ? (
              <span className="text-[11px] text-[#7D8594]">Group này chưa có layer ảnh nào.</span>
            ) : (
              groupLayers.map((part) => {
                const isSelected = activeLayer?.id === part.id;
                const count = (part.variants?.length ?? 0) + 1;
                return (
                  <div
                    key={part.id}
                    onClick={() => setSelectedPartId(part.id)}
                    onDoubleClick={() => {
                      setEditingPartId(part.id);
                      setEditingPartName(part.name);
                    }}
                    title="Bấm để xem ảnh của bộ phận này · Nhấn đúp để đổi tên"
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium border whitespace-nowrap cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-[#253147] border-[#3B82F6]/70 text-[#93C5FD]'
                        : 'bg-[#23262D] border-[#323640] text-[#9BA1AC] hover:text-white'
                    }`}
                  >
                    {editingPartId === part.id ? (
                      <input
                        autoFocus
                        type="text"
                        value={editingPartName}
                        onChange={(e) => setEditingPartName(e.target.value)}
                        onBlur={commitPartRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitPartRename();
                          if (e.key === 'Escape') setEditingPartId(null);
                        }}
                        onClick={(e) => e.stopPropagation()}
                        className="w-24 bg-[#141517] border border-[#3B82F6] rounded px-1 py-0 text-[11px] text-white focus:outline-none"
                      />
                    ) : (
                      <>
                        <span>{part.name}</span>
                        <span className="text-[10px] font-mono tabular-nums opacity-70">
                          ({count})
                        </span>
                        {isSelected && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingPartId(part.id);
                              setEditingPartName(part.name);
                            }}
                            title="Đổi tên bộ phận này"
                            className="p-0.5 text-[#93C5FD]/80 hover:text-white cursor-pointer"
                          >
                            <Pencil className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Helpful 1-line tip */}
        <div className="px-4 py-1.5 bg-[#141517] border-b border-[#25282F] text-[11px] text-[#8E96A4] shrink-0 flex items-center justify-between gap-2">
          <span>
            {animOpen ? (
              <>
                Đang ở <span className="text-[#E2E6ED] font-mono">khung {Math.round(currentFrame)}</span> · bấm 1 ảnh để đổi ngay · ảnh số nhỏ nhất là <strong>Gốc</strong> (xóa số 1 thì số tiếp theo tự làm gốc).
              </>
            ) : (
              <>
                Bật <strong>Liên kết tất cả</strong> để sửa kích thước, vị trí & xoay cho mọi ảnh cùng lúc (xương đi theo) · có thể xóa/tách/cắt bất kỳ ảnh nào.
              </>
            )}
          </span>
          {dragHover && (
            <span className="text-[#60A5FA] font-medium shrink-0">Thả PNG để thêm vào đây!</span>
          )}
        </div>

        {/* Cards grid */}
        {activeLayer ? (
          <div className="p-4 overflow-y-auto grid grid-cols-2 sm:grid-cols-3 gap-3">
            {slots.map((slot, idx) => {
              const isActive = activeId === slot.variantId;
              const isLowestRoot = idx === 0;
              const canRemoveOrExtract = slots.length > 1;
              return (
                <div
                  key={slot.variantId}
                  onClick={() => onSelectVariant(activeLayer.id, slot.variantId)}
                  className={`rounded-md border p-2.5 flex flex-col gap-2 cursor-pointer transition-colors ${
                    isActive
                      ? 'bg-[#1D283A] border-[#3B82F6]'
                      : 'bg-[#202329] border-[#2F343D] hover:border-[#4B5563]'
                  }`}
                >
                  {/* Preview thumbnail */}
                  <div className="relative h-24 rounded checker-bg-sm border border-[#2C313A] flex items-center justify-center overflow-hidden p-1.5">
                    {slot.src && (
                      <img
                        src={slot.src}
                        alt={slot.label}
                        className="max-w-full max-h-full object-contain"
                      />
                    )}
                    <div className="absolute top-1.5 left-1.5 flex items-center gap-1">
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold tabular-nums bg-[#141517]/90 border border-[#3B4252] text-[#FCD34D]">
                        #{slot.slotNumber}
                      </span>
                      {isLowestRoot && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[#14532D]/90 border border-[#22C55E]/60 text-[#86EFAC]">
                          Gốc
                        </span>
                      )}
                    </div>
                    {isActive && (
                      <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-[#3B82F6] text-white flex items-center justify-center">
                        <Check className="w-2.5 h-2.5 stroke-[3]" />
                      </span>
                    )}
                  </div>

                  {/* Controls */}
                  <div className="flex flex-col gap-1.5" onClick={(e) => e.stopPropagation()}>
                    {/* Number + Name row */}
                    <div className="flex items-center gap-1">
                      <label
                        title="Số thứ tự (không cần liền nhau, ví dụ 1 nhảy lên 3)"
                        className="flex items-center bg-[#141517] border border-[#2E323B] rounded px-1 py-0.5 text-[11px] font-mono text-[#FCD34D] shrink-0"
                      >
                        <span className="opacity-60 mr-0.5">#</span>
                        <input
                          type="number"
                          min={1}
                          max={999}
                          value={slot.slotNumber}
                          onChange={(e) => {
                            const val = Math.max(1, Math.min(999, Math.round(Number(e.target.value) || 1)));
                            if (slot.isBase) {
                              onUpdateBaseImage(activeLayer.id, { slotNumber: val });
                            } else {
                              onUpdateVariant(activeLayer.id, slot.variantId, { slotNumber: val });
                            }
                          }}
                          className="w-9 bg-transparent focus:outline-none text-center tabular-nums"
                        />
                      </label>

                      <input
                        type="text"
                        value={slot.label}
                        onChange={(e) => {
                          if (slot.isBase) {
                            onUpdateBaseImage(activeLayer.id, { label: e.target.value });
                          } else {
                            onUpdateVariant(activeLayer.id, slot.variantId, {
                              label: e.target.value,
                            });
                          }
                        }}
                        placeholder="Tên ảnh..."
                        className="flex-1 min-w-0 bg-[#141517] border border-[#2E323B] rounded px-1.5 py-0.5 text-[11px] text-[#F0F2F5] focus:outline-none focus:border-[#3B82F6]"
                      />
                    </div>

                    {/* Actions row — available for ALL images including base */}
                    <div className="flex items-center justify-end gap-1 pt-0.5">
                      <button
                        type="button"
                        onClick={() => onCropVariant(activeLayer.id, slot.variantId)}
                        title="Mở Chỉnh ảnh (cắt gọn, xóa màu, cục tẩy & tách khung)"
                        className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] text-[#9BA1AC] hover:text-[#60A5FA] hover:bg-[#2F343D] cursor-pointer"
                      >
                        <Crop className="w-3 h-3" />
                        <span>Cắt / Sửa</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canRemoveOrExtract}
                        onClick={() => onExtractVariantToLayer(activeLayer.id, slot.variantId)}
                        title={
                          canRemoveOrExtract
                            ? 'Tách ảnh này ra thành layer riêng bên ngoài'
                            : 'Cần ít nhất 2 ảnh trong kho mới tách ra được'
                        }
                        className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] text-[#9BA1AC] hover:text-[#93C5FD] hover:bg-[#2F343D] cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      >
                        <ArrowUpRight className="w-3 h-3" />
                        <span>Tách ra</span>
                      </button>
                      <button
                        type="button"
                        disabled={!canRemoveOrExtract}
                        onClick={() => onDeleteVariant(activeLayer.id, slot.variantId)}
                        title={
                          canRemoveOrExtract
                            ? isLowestRoot
                              ? 'Xóa ảnh gốc này (ảnh số tiếp theo sẽ tự làm ảnh gốc)'
                              : 'Xóa ảnh này khỏi kho'
                            : 'Layer chỉ còn 1 ảnh — hãy xóa layer ở danh sách bên ngoài'
                        }
                        className="p-1 rounded text-[#7D8594] hover:text-[#F87171] hover:bg-[#2F343D] cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="p-10 text-center text-[12px] text-[#7D8594]">
            Group này chưa có layer ảnh nào. Kéo layer thả vào Group để quản lý trang phục.
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,.png"
          multiple
          className="hidden"
          onChange={(e) => {
            if (activeLayer && e.target.files && e.target.files.length > 0) {
              onAddVariants(activeLayer.id, e.target.files);
            }
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
};
