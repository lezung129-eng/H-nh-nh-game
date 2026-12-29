import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  ClipboardPaste,
  Diamond,
  Download,
  Film,
  Folder,
  Layers,
  Pause,
  Play,
  Plus,
  Repeat,
  SkipBack,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { AnimationClip, SceneNode } from '../types/layer';
import { getNodeKeyframeTimes, hasNodeKeyframeAt } from '../utils/animationMath';

interface TimelinePanelProps {
  open: boolean;
  onToggleOpen: () => void;
  nodes: SceneNode[];
  selectedId: string | null;
  clips: AnimationClip[];
  activeClip: AnimationClip | null;
  currentFrame: number;
  isPlaying: boolean;
  autoKey: boolean;
  onionSkin: boolean;
  hasCopiedPose: boolean;
  onTogglePlay: () => void;
  onToggleLoop: () => void;
  onToggleAutoKey: () => void;
  onToggleOnionSkin: () => void;
  onSeek: (frame: number) => void;
  onSelectNode: (id: string) => void;
  onSelectClip: (clipId: string) => void;
  onAddClip: () => void;
  onRenameClip: (clipId: string, name: string) => void;
  onDeleteClip: (clipId: string) => void;
  onChangeFps: (fps: number) => void;
  onChangeDuration: (frames: number) => void;
  onAddOrUpdateKeyframe: () => void;
  onDeleteKeyframeAtCurrent: () => void;
  onDeleteKeyframe: (nodeId: string, frame: number) => void;
  onMoveKeyframe: (nodeId: string, fromFrame: number, toFrame: number) => void;
  onBeginInteraction: () => void;
  onEndInteraction: (didChange: boolean) => void;
  onCopyPose: () => void;
  onPastePose: () => void;
  onOpenAiAnimate: () => void;
  onOpenExport: () => void;
}

const FRAME_W = 24;
const FPS_OPTIONS = [8, 12, 15, 24, 30, 60];

interface TrackRow {
  node: SceneNode;
  depth: number;
}

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  open,
  onToggleOpen,
  nodes,
  selectedId,
  clips,
  activeClip,
  currentFrame,
  isPlaying,
  autoKey,
  onionSkin,
  hasCopiedPose,
  onTogglePlay,
  onToggleLoop,
  onToggleAutoKey,
  onToggleOnionSkin,
  onSeek,
  onSelectNode,
  onSelectClip,
  onAddClip,
  onRenameClip,
  onDeleteClip,
  onChangeFps,
  onChangeDuration,
  onAddOrUpdateKeyframe,
  onDeleteKeyframeAtCurrent,
  onDeleteKeyframe,
  onMoveKeyframe,
  onBeginInteraction,
  onEndInteraction,
  onCopyPose,
  onPastePose,
  onOpenAiAnimate,
  onOpenExport,
}) => {
  const rulerRef = useRef<HTMLDivElement>(null);
  const trackScrollRef = useRef<HTMLDivElement>(null);
  const [editingClipId, setEditingClipId] = useState<string | null>(null);
  const [editingClipName, setEditingClipName] = useState('');

  const dragRef = useRef<
    | { kind: 'scrub' }
    | {
        kind: 'moveKf';
        nodeId: string;
        currentFromFrame: number;
        didMove: boolean;
      }
    | null
  >(null);

  const trackRows = useMemo<TrackRow[]>(() => {
    const out: TrackRow[] = [];
    const visit = (parentId: string | null, depth: number) => {
      const children = nodes.filter((n) => n.parentId === parentId);
      for (let i = children.length - 1; i >= 0; i--) {
        const child = children[i];
        out.push({ node: child, depth });
        if (child.kind === 'group') {
          visit(child.id, depth + 1);
        }
      }
    };
    visit(null, 0);
    return out;
  }, [nodes]);

  const roundedFrame = Math.round(currentFrame);
  const duration = activeClip?.durationFrames ?? 24;
  const totalWidth = (duration + 1) * FRAME_W + 24;

  const canDeleteCurrentKf = Boolean(
    activeClip && selectedId && hasNodeKeyframeAt(activeClip, selectedId, roundedFrame)
  );

  const clientXToFrame = (clientX: number): number => {
    const el = trackScrollRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft - FRAME_W / 2;
    return Math.max(0, Math.min(duration, Math.round(x / FRAME_W)));
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragRef.current = { kind: 'scrub' };
    e.currentTarget.setPointerCapture(e.pointerId);
    onSeek(clientXToFrame(e.clientX));
  };

  const handleRulerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.kind !== 'scrub') return;
    onSeek(clientXToFrame(e.clientX));
  };

  const handleRulerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.kind !== 'scrub') return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleDiamondPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    nodeId: string,
    frame: number
  ) => {
    if (e.button === 2) return;
    e.stopPropagation();
    e.preventDefault();
    onSelectNode(nodeId);
    onSeek(frame);
    onBeginInteraction();
    dragRef.current = {
      kind: 'moveKf',
      nodeId,
      currentFromFrame: frame,
      didMove: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleDiamondPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== 'moveKf') return;
    const targetFrame = clientXToFrame(e.clientX);
    if (targetFrame !== drag.currentFromFrame) {
      onMoveKeyframe(drag.nodeId, drag.currentFromFrame, targetFrame);
      drag.currentFromFrame = targetFrame;
      drag.didMove = true;
      onSeek(targetFrame);
    }
  };

  const handleDiamondPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== 'moveKf') return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    onEndInteraction(drag.didMove);
  };

  const commitClipRename = () => {
    if (editingClipId && editingClipName.trim()) {
      onRenameClip(editingClipId, editingClipName.trim());
    }
    setEditingClipId(null);
  };

  const tickStep = duration <= 24 ? 2 : duration <= 60 ? 5 : 10;

  if (nodes.length === 0) return null;

  // Collapsed slim bar
  if (!open) {
    return (
      <div className="h-[34px] shrink-0 bg-[#1B1D21] border-t border-[#2A2D34] px-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onToggleOpen}
            className="flex items-center gap-1.5 text-[12px] font-medium text-[#E2E6ED] hover:text-white cursor-pointer"
          >
            <Film className="w-3.5 h-3.5 text-[#60A5FA]" />
            <span>Chuyển động</span>
            <ChevronUp className="w-3.5 h-3.5 text-[#7D8594]" />
          </button>
          {activeClip && (
            <span className="text-[11px] font-mono tabular-nums text-[#7D8594]">
              {activeClip.name} · {activeClip.fps} FPS · {roundedFrame}/{duration}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenExport}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] text-[11px] font-medium cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>Xuất</span>
          </button>
          <button
            type="button"
            onClick={onOpenAiAnimate}
            className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 text-[#93C5FD] text-[11px] font-medium cursor-pointer"
          >
            <Sparkles className="w-3 h-3" />
            <span>AI Tạo</span>
          </button>
          {activeClip && activeClip.keyframes.length > 0 && (
            <button
              type="button"
              onClick={onTogglePlay}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] text-[11px] font-medium cursor-pointer"
            >
              {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              <span>{isPlaying ? 'Dừng' : 'Phát'}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section className="h-[236px] shrink-0 bg-[#17191D] border-t border-[#2A2D34] flex flex-col min-h-0 select-none">
      {/* Row 1: Clip tabs & collapse */}
      <div className="h-[32px] shrink-0 bg-[#1B1D21] border-b border-[#262930] px-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 min-w-0 overflow-x-auto">
          <div className="flex items-center gap-1 text-[11px] font-medium text-[#8E96A4] pr-1.5 shrink-0">
            <Film className="w-3.5 h-3.5 text-[#60A5FA]" />
            <span>Chuyển động</span>
          </div>

          {clips.map((clip) => {
            const isActive = clip.id === activeClip?.id;
            return (
              <div
                key={clip.id}
                onClick={() => onSelectClip(clip.id)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingClipId(clip.id);
                  setEditingClipName(clip.name);
                }}
                title="Nhấn đúp để đổi tên chuyển động"
                className={`group flex items-center gap-1.5 h-[22px] px-2 rounded text-[11px] font-medium cursor-pointer shrink-0 border transition-colors ${
                  isActive
                    ? 'bg-[#253147] border-[#3B82F6]/60 text-[#F0F2F5]'
                    : 'bg-[#21242B] border-transparent text-[#9BA1AC] hover:text-white'
                }`}
              >
                {editingClipId === clip.id ? (
                  <input
                    autoFocus
                    type="text"
                    value={editingClipName}
                    onChange={(e) => setEditingClipName(e.target.value)}
                    onBlur={commitClipRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitClipRename();
                      if (e.key === 'Escape') setEditingClipId(null);
                    }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-20 bg-[#141517] border border-[#3B82F6] rounded px-1 text-[11px] text-white focus:outline-none"
                  />
                ) : (
                  <span className="max-w-[110px] truncate">{clip.name}</span>
                )}
                {clips.length > 1 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteClip(clip.id);
                    }}
                    title="Xóa chuyển động này"
                    className="text-[#6B7280] hover:text-[#F87171] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={onAddClip}
            title="Thêm chuyển động mới (ví dụ: Idle, Run, Attack)"
            className="h-[22px] px-1.5 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#C5CBD6] hover:text-white flex items-center gap-0.5 text-[11px] cursor-pointer shrink-0"
          >
            <Plus className="w-3 h-3" />
            <span>Mới</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleOpen}
          title="Thu gọn thanh chuyển động (về chế độ dựng hình gốc)"
          className="p-1 text-[#8E96A4] hover:text-white rounded hover:bg-[#2A2D34] cursor-pointer shrink-0"
        >
          <ChevronDown className="w-4 h-4" />
        </button>
      </div>

      {/* Row 2: Transport & Keyframe controls */}
      <div className="h-[36px] shrink-0 bg-[#17191D] border-b border-[#262930] px-2.5 flex items-center justify-between gap-2 overflow-x-auto">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onSeek(0)}
            title="Về khung 0"
            className="p-1.5 rounded text-[#C5CBD6] hover:text-white hover:bg-[#262A33] cursor-pointer"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[11px] font-semibold cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isPlaying ? 'Dừng' : 'Phát'}</span>
          </button>
          <button
            type="button"
            onClick={onToggleLoop}
            title="Lặp lại chuyển động"
            className={`p-1.5 rounded border cursor-pointer transition-colors ${
              activeClip?.loop
                ? 'bg-[#253147] border-[#3B82F6]/60 text-[#93C5FD]'
                : 'bg-transparent border-transparent text-[#7D8594] hover:text-white hover:bg-[#262A33]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>

          <span className="font-mono tabular-nums text-[11px] text-[#E2E6ED] bg-[#111316] border border-[#262930] rounded px-2 py-0.5 min-w-[58px] text-center">
            {roundedFrame} / {duration}
          </span>

          <label className="flex items-center gap-1 text-[11px] text-[#8E96A4] ml-1">
            <span>FPS</span>
            <select
              value={activeClip?.fps ?? 12}
              onChange={(e) => onChangeFps(Number(e.target.value))}
              className="bg-[#111316] border border-[#2E323B] rounded px-1.5 py-0.5 text-[11px] font-mono text-[#E2E6ED] focus:outline-none focus:border-[#3B82F6] cursor-pointer"
            >
              {FPS_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-1 text-[11px] text-[#8E96A4] ml-1">
            <span>Khung</span>
            <input
              type="number"
              min={4}
              max={240}
              value={duration}
              onChange={(e) => {
                const v = Math.max(4, Math.min(240, Math.round(Number(e.target.value) || 4)));
                onChangeDuration(v);
              }}
              className="w-12 bg-[#111316] border border-[#2E323B] rounded px-1.5 py-0.5 text-[11px] font-mono text-[#E2E6ED] focus:outline-none focus:border-[#3B82F6]"
            />
          </label>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onOpenExport}
            title="Xuất Sprite Sheet PNG, file JSON và ảnh động APNG kèm xem trước"
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] hover:text-white cursor-pointer transition-colors"
          >
            <Download className="w-3 h-3" />
            <span>Xuất</span>
          </button>

          <button
            type="button"
            onClick={onOpenAiAnimate}
            title="Dùng AI tự tạo chuyển động tự nhiên cho nhân vật"
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/50 text-[#93C5FD] cursor-pointer transition-colors"
          >
            <Sparkles className="w-3 h-3" />
            <span>AI Tạo</span>
          </button>

          <button
            type="button"
            onClick={onToggleOnionSkin}
            title="Hiện bóng mờ khung trước (đỏ) và khung sau (xanh lá) để dễ căn nhịp chuyển động"
            className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border cursor-pointer transition-colors ${
              onionSkin
                ? 'bg-[#16342A] border-[#10B981]/60 text-[#6EE7B7]'
                : 'bg-[#23262D] border-[#323640] text-[#8E96A4] hover:text-white'
            }`}
          >
            <Layers className="w-3 h-3" />
            <span>Bóng mờ</span>
          </button>

          <button
            type="button"
            onClick={onToggleAutoKey}
            title="Khi bật: xoay, di chuyển hoặc co giãn bộ phận sẽ tự đặt mốc tại khung hiện tại"
            className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer transition-colors ${
              autoKey
                ? 'bg-[#453112] border-[#D97706]/60 text-[#FCD34D]'
                : 'bg-[#23262D] border-[#323640] text-[#8E96A4] hover:text-white'
            }`}
          >
            Tự đặt mốc
          </button>

          <button
            type="button"
            onClick={onAddOrUpdateKeyframe}
            disabled={!selectedId}
            title="Đặt / cập nhật mốc cho layer hoặc group đang chọn tại khung hiện tại"
            className="flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 text-[#93C5FD] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <Diamond className="w-3 h-3" />
            <span>{canDeleteCurrentKf ? 'Cập nhật' : 'Đặt mốc'}</span>
          </button>

          <button
            type="button"
            onClick={onCopyPose}
            disabled={!selectedId}
            title="Sao chép góc xoay & vị trí của bộ phận đang chọn"
            className="p-1.5 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#C5CBD6] hover:text-white cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <ClipboardCopy className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onPastePose}
            disabled={!selectedId || !hasCopiedPose}
            title="Dán tư thế đã sao chép vào khung hiện tại"
            className="p-1.5 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#C5CBD6] hover:text-white cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onDeleteKeyframeAtCurrent}
            disabled={!canDeleteCurrentKf}
            title="Xóa mốc của bộ phận đang chọn tại khung hiện tại"
            className="p-1.5 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#C5CBD6] hover:text-[#F87171] cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Row 3: Dopesheet grid */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left node names column */}
        <div className="w-[180px] shrink-0 bg-[#1B1D21] border-r border-[#2A2D34] flex flex-col min-h-0">
          <div className="h-[24px] shrink-0 border-b border-[#262930] px-2.5 flex items-center text-[10px] font-medium text-[#7D8594]">
            Bộ phận
          </div>
          <div className="flex-1 overflow-y-auto overflow-x-hidden">
            {trackRows.map(({ node, depth }) => {
              const isSelected = node.id === selectedId;
              const kfCount = activeClip ? getNodeKeyframeTimes(activeClip, node.id).length : 0;
              return (
                <div
                  key={node.id}
                  onClick={() => onSelectNode(node.id)}
                  style={{ paddingLeft: 8 + depth * 12 }}
                  className={`h-[26px] pr-2 flex items-center justify-between gap-1.5 border-b border-[#22252B] cursor-pointer text-[11px] transition-colors ${
                    isSelected
                      ? 'bg-[#253147] text-[#F0F2F5]'
                      : 'text-[#C5CBD6] hover:bg-[#22252B]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {node.kind === 'group' && (
                      <Folder className="w-3 h-3 text-[#60A5FA] shrink-0" />
                    )}
                    <span className="truncate">{node.name}</span>
                  </div>
                  {kfCount > 0 && (
                    <span className="text-[10px] font-mono tabular-nums text-[#FCD34D] shrink-0">
                      {kfCount}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right scrollable ruler + diamond tracks */}
        <div
          ref={trackScrollRef}
          className="flex-1 min-w-0 overflow-auto relative bg-[#141517]"
        >
          <div style={{ width: totalWidth, minHeight: '100%' }} className="relative">
            {/* Frame ruler */}
            <div
              ref={rulerRef}
              onPointerDown={handleRulerPointerDown}
              onPointerMove={handleRulerPointerMove}
              onPointerUp={handleRulerPointerUp}
              onPointerCancel={handleRulerPointerUp}
              className="sticky top-0 z-20 h-[24px] bg-[#1B1D21] border-b border-[#2A2D34] relative cursor-ew-resize"
            >
              {Array.from({ length: duration + 1 }, (_, i) => {
                const isMajor = i % tickStep === 0 || i === duration;
                return (
                  <div
                    key={i}
                    style={{ left: i * FRAME_W + FRAME_W / 2 }}
                    className="absolute top-0 bottom-0 -translate-x-1/2 flex flex-col items-center justify-end pointer-events-none"
                  >
                    {isMajor && (
                      <span className="text-[10px] font-mono tabular-nums text-[#8E96A4] leading-none mb-0.5">
                        {i}
                      </span>
                    )}
                    <div
                      className={`w-px ${
                        isMajor ? 'h-2 bg-[#4B5563]' : 'h-1 bg-[#2F343D]'
                      }`}
                    />
                  </div>
                );
              })}
            </div>

            {/* Track lanes */}
            <div className="relative">
              {/* Subtle vertical frame gridlines */}
              {Array.from({ length: duration + 1 }, (_, i) => (
                <div
                  key={`g_${i}`}
                  style={{ left: i * FRAME_W + FRAME_W / 2 }}
                  className={`absolute top-0 bottom-0 w-px pointer-events-none ${
                    i % tickStep === 0 ? 'bg-[#22252C]' : 'bg-[#1B1E24]'
                  }`}
                />
              ))}

              {trackRows.map(({ node }) => {
                const isSelected = node.id === selectedId;
                const times = activeClip ? getNodeKeyframeTimes(activeClip, node.id) : [];
                return (
                  <div
                    key={node.id}
                    onClick={(e) => {
                      onSelectNode(node.id);
                      onSeek(clientXToFrame(e.clientX));
                    }}
                    className={`h-[26px] relative border-b border-[#1E2026] cursor-pointer ${
                      isSelected ? 'bg-[#1C2536]/70' : ''
                    }`}
                  >
                    {times.map((t) => {
                      const isAtCurrent = t === roundedFrame && isSelected;
                      return (
                        <button
                          key={t}
                          type="button"
                          onPointerDown={(e) => handleDiamondPointerDown(e, node.id, t)}
                          onPointerMove={handleDiamondPointerMove}
                          onPointerUp={handleDiamondPointerUp}
                          onPointerCancel={handleDiamondPointerUp}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onDeleteKeyframe(node.id, t);
                          }}
                          title={`Khung ${t} — Kéo để dời mốc · Chuột phải để xóa`}
                          style={{ left: t * FRAME_W + FRAME_W / 2 }}
                          className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-[11px] h-[11px] rotate-45 border cursor-grab active:cursor-grabbing transition-transform hover:scale-125 ${
                            isAtCurrent
                              ? 'bg-[#60A5FA] border-white'
                              : node.kind === 'group'
                              ? 'bg-[#38BDF8] border-[#141517]'
                              : isSelected
                              ? 'bg-[#F59E0B] border-[#141517]'
                              : 'bg-[#D97706]/85 border-[#141517]'
                          }`}
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>

            {/* Playhead line */}
            <div
              style={{ left: currentFrame * FRAME_W + FRAME_W / 2 }}
              className="absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-[#3B82F6] pointer-events-none z-30"
            >
              <div className="w-[10px] h-[10px] -ml-[4px] bg-[#3B82F6] rounded-b-sm" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
