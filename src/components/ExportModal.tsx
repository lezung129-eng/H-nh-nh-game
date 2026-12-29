import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FileCode2,
  Film,
  Grid3X3,
  Image as ImageIcon,
  Loader2,
  Pause,
  Play,
  X,
} from 'lucide-react';
import { AnimationClip, SceneNode } from '../types/layer';
import {
  canvasToBlob,
  encodeApngBlob,
  ExportBgMode,
  ExportCropMode,
  ExportLayoutMode,
  ExportResult,
  renderClipExport,
  sanitizeFileName,
  triggerBlobDownload,
} from '../utils/exportRenderer';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  nodes: SceneNode[];
  activeClip: AnimationClip | null;
  onNotice: (msg: string) => void;
}

const SCALE_OPTIONS = [0.25, 0.5, 1, 2];

export const ExportModal: React.FC<ExportModalProps> = ({
  open,
  onClose,
  nodes,
  activeClip,
  onNotice,
}) => {
  const [scale, setScale] = useState(1);
  const [cropMode, setCropMode] = useState<ExportCropMode>('safe');
  const [layout, setLayout] = useState<ExportLayoutMode>('grid');
  const [bgMode, setBgMode] = useState<ExportBgMode>('transparent');
  const [previewTab, setPreviewTab] = useState<'anim' | 'sheet'>('anim');
  const [playing, setPlaying] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [exportingType, setExportingType] = useState<'sheet' | 'json' | 'apng' | null>(null);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [previewFrameIdx, setPreviewFrameIdx] = useState(0);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sheetPreviewRef = useRef<HTMLCanvasElement | null>(null);

  // Re-render offscreen export whenever modal opens or options change
  useEffect(() => {
    if (!open || !activeClip || nodes.length === 0) return;
    let cancelled = false;
    setRendering(true);
    setRenderError(null);

    const timer = window.setTimeout(() => {
      renderClipExport(nodes, activeClip, {
        scale,
        cropMode,
        layout,
        bgMode,
        padding: 12,
      })
        .then((res) => {
          if (cancelled) return;
          setResult(res);
          setPreviewFrameIdx(0);
          setRendering(false);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setRenderError(err instanceof Error ? err.message : 'Không dựng được bản xem trước.');
          setRendering(false);
        });
    }, 60);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, activeClip, nodes, scale, cropMode, layout, bgMode]);

  // Animated playback loop inside preview modal
  useEffect(() => {
    if (!open || !result || !playing || previewTab !== 'anim' || result.frames.length <= 1) return;
    let rafId = 0;
    let last = performance.now();
    let acc = 0;
    const stepMs = 1000 / Math.max(1, result.fps);

    const tick = (now: number) => {
      acc += Math.min(100, now - last);
      last = now;
      if (acc >= stepMs) {
        const advance = Math.floor(acc / stepMs);
        acc -= advance * stepMs;
        setPreviewFrameIdx((idx) => (idx + advance) % result.frames.length);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [open, result, playing, previewTab]);

  // Blit active animation frame onto preview canvas
  useEffect(() => {
    const target = previewCanvasRef.current;
    if (!target || !result || previewTab !== 'anim') return;
    const frame = result.frames[Math.min(previewFrameIdx, result.frames.length - 1)];
    if (!frame) return;
    target.width = frame.width;
    target.height = frame.height;
    const ctx = target.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(frame, 0, 0);
  }, [result, previewFrameIdx, previewTab]);

  // Blit sprite sheet onto sheet preview canvas
  useEffect(() => {
    const target = sheetPreviewRef.current;
    if (!target || !result || previewTab !== 'sheet') return;
    target.width = result.sheetWidth;
    target.height = result.sheetHeight;
    const ctx = target.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, target.width, target.height);
    ctx.drawImage(result.sheetCanvas, 0, 0);
  }, [result, previewTab]);

  const baseName = useMemo(
    () => sanitizeFileName(activeClip?.name || 'animation'),
    [activeClip?.name]
  );

  if (!open || !activeClip) return null;

  const isOversizedSheet = Boolean(
    result && (result.sheetWidth > 8192 || result.sheetHeight > 8192)
  );

  const handleDownloadSheet = async () => {
    if (!result || exportingType) return;
    setExportingType('sheet');
    try {
      const blob = await canvasToBlob(result.sheetCanvas);
      triggerBlobDownload(blob, `${baseName}_sheet.png`);
      onNotice(`Đã tải ${baseName}_sheet.png (${result.sheetWidth}×${result.sheetHeight}px)`);
    } catch {
      setRenderError('Không xuất được file Sprite Sheet PNG.');
    } finally {
      setExportingType(null);
    }
  };

  const handleDownloadJson = () => {
    if (!result || exportingType) return;
    setExportingType('json');
    try {
      const json = JSON.stringify(result.metadata, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      triggerBlobDownload(blob, `${baseName}_sheet.json`);
      onNotice(`Đã tải ${baseName}_sheet.json`);
    } finally {
      setExportingType(null);
    }
  };

  const handleDownloadApng = async () => {
    if (!result || exportingType) return;
    setExportingType('apng');
    setRenderError(null);
    try {
      const blob = await encodeApngBlob(result.frames, result.fps, result.loop);
      triggerBlobDownload(blob, `${baseName}_anim.png`);
      onNotice(`Đã tải ảnh động ${baseName}_anim.png (APNG trong suốt)`);
    } catch (err: unknown) {
      setRenderError(err instanceof Error ? err.message : 'Không xuất được ảnh động APNG.');
    } finally {
      setExportingType(null);
    }
  };

  const checkerboardBg =
    bgMode === 'transparent'
      ? {
          backgroundImage:
            'linear-gradient(45deg, #252830 25%, transparent 25%), linear-gradient(-45deg, #252830 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #252830 75%), linear-gradient(-45deg, transparent 75%, #252830 75%)',
          backgroundSize: '16px 16px',
          backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
          backgroundColor: '#1B1E24',
        }
      : { backgroundColor: bgMode === 'light' ? '#F3F4F6' : '#141517' };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
      onClick={() => {
        if (!exportingType) onClose();
      }}
    >
      <div
        className="w-full max-w-3xl bg-[#1B1D21] border border-[#2F343D] rounded-lg overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#2A2D34] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <Download className="w-4 h-4 text-[#60A5FA]" />
            <h2 className="text-[14px] font-semibold text-[#F0F2F5]">
              Xuất chuyển động — {activeClip.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={Boolean(exportingType)}
            className="p-1 rounded text-[#8E96A4] hover:text-white hover:bg-[#2A2D34] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 flex flex-col md:flex-row gap-4 min-h-0 overflow-y-auto">
          {/* Left: Live preview */}
          <div className="flex-1 min-w-0 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-[#111316] p-0.5 rounded border border-[#2A2D34]">
                <button
                  type="button"
                  onClick={() => setPreviewTab('anim')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                    previewTab === 'anim'
                      ? 'bg-[#253147] text-[#93C5FD]'
                      : 'text-[#8E96A4] hover:text-white'
                  }`}
                >
                  <Film className="w-3 h-3" />
                  <span>Xem động</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewTab('sheet')}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                    previewTab === 'sheet'
                      ? 'bg-[#253147] text-[#93C5FD]'
                      : 'text-[#8E96A4] hover:text-white'
                  }`}
                >
                  <Grid3X3 className="w-3 h-3" />
                  <span>Xem bảng ảnh</span>
                </button>
              </div>

              {previewTab === 'anim' && result && (
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums text-[11px] text-[#8E96A4]">
                    {previewFrameIdx + 1}/{result.frameCount}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPlaying((p) => !p)}
                    className="p-1 rounded bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] text-[#E2E6ED] cursor-pointer"
                  >
                    {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  </button>
                </div>
              )}
            </div>

            <div
              className="relative h-[300px] rounded-md border border-[#2F343D] flex items-center justify-center overflow-hidden p-3"
              style={checkerboardBg}
            >
              {rendering ? (
                <div className="flex items-center gap-2 text-[12px] text-[#C5CBD6] bg-[#141517]/80 px-3 py-1.5 rounded">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#60A5FA]" />
                  <span>Đang dựng bản xuất...</span>
                </div>
              ) : previewTab === 'anim' ? (
                <canvas
                  ref={previewCanvasRef}
                  className="max-w-full max-h-full object-contain"
                />
              ) : (
                <canvas
                  ref={sheetPreviewRef}
                  className="max-w-full max-h-full object-contain"
                />
              )}
            </div>

            {result && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-[#8E96A4]">
                <span>{result.frameCount} khung · {result.fps} FPS</span>
                <span>1 khung: <span className="text-[#E2E6ED]">{result.frameWidth}×{result.frameHeight}px</span></span>
                <span>Sheet: <span className="text-[#E2E6ED]">{result.sheetWidth}×{result.sheetHeight}px</span> ({result.columns}×{result.rows})</span>
              </div>
            )}
          </div>

          {/* Right: Settings & Download buttons */}
          <div className="w-full md:w-[250px] shrink-0 flex flex-col gap-3">
            <div className="space-y-1.5">
              <div className="text-[11px] text-[#9BA1AC]">Khung cắt</div>
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  ['safe', 'Tự mở rộng'],
                  ['original', 'Khung gốc'],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setCropMode(val)}
                    className={`px-2 py-1.5 rounded text-[11px] font-medium border cursor-pointer transition-colors ${
                      cropMode === val
                        ? 'bg-[#253147] border-[#3B82F6]/60 text-[#93C5FD]'
                        : 'bg-[#23262D] border-[#323640] text-[#C5CBD6] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-[#9BA1AC]">Tỉ lệ xuất</div>
              <div className="grid grid-cols-4 gap-1.5">
                {SCALE_OPTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setScale(s)}
                    className={`px-1.5 py-1.5 rounded text-[11px] font-mono font-medium border cursor-pointer transition-colors ${
                      scale === s
                        ? 'bg-[#253147] border-[#3B82F6]/60 text-[#93C5FD]'
                        : 'bg-[#23262D] border-[#323640] text-[#C5CBD6] hover:text-white'
                    }`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-[#9BA1AC]">Bố cục Sprite Sheet</div>
              <div className="grid grid-cols-2 gap-1.5">
                {([
                  ['grid', 'Lưới gọn'],
                  ['strip', '1 hàng ngang'],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setLayout(val)}
                    className={`px-2 py-1.5 rounded text-[11px] font-medium border cursor-pointer transition-colors ${
                      layout === val
                        ? 'bg-[#253147] border-[#3B82F6]/60 text-[#93C5FD]'
                        : 'bg-[#23262D] border-[#323640] text-[#C5CBD6] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] text-[#9BA1AC]">Màu nền</div>
              <div className="grid grid-cols-3 gap-1.5">
                {([
                  ['transparent', 'Trong suốt'],
                  ['dark', 'Nền tối'],
                  ['light', 'Nền trắng'],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setBgMode(val)}
                    className={`px-1.5 py-1.5 rounded text-[11px] font-medium border cursor-pointer transition-colors ${
                      bgMode === val
                        ? 'bg-[#253147] border-[#3B82F6]/60 text-[#93C5FD]'
                        : 'bg-[#23262D] border-[#323640] text-[#C5CBD6] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {isOversizedSheet && (
              <div className="rounded bg-[#3B2F12] border border-[#D97706]/40 px-2.5 py-1.5 text-[11px] text-[#FCD34D]">
                Bảng ảnh khá lớn ({result?.sheetWidth}×{result?.sheetHeight}px). Nên giảm tỉ lệ xuống 0.5x hoặc 0.25x cho nhẹ game.
              </div>
            )}

            {renderError && (
              <div className="rounded bg-[#3B181C] border border-[#EF4444]/40 px-2.5 py-1.5 text-[11px] text-[#FCA5A5]">
                {renderError}
              </div>
            )}

            <div className="pt-2 mt-auto border-t border-[#2A2D34] flex flex-col gap-2">
              <button
                type="button"
                disabled={!result || rendering || Boolean(exportingType)}
                onClick={handleDownloadSheet}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-md text-[12px] font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {exportingType === 'sheet' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ImageIcon className="w-3.5 h-3.5" />
                )}
                <span>Tải Sprite Sheet (.png)</span>
              </button>

              <button
                type="button"
                disabled={!result || rendering || Boolean(exportingType)}
                onClick={handleDownloadJson}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium text-[#E2E6ED] bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <FileCode2 className="w-3.5 h-3.5" />
                <span>Tải thông số (.json)</span>
              </button>

              <button
                type="button"
                disabled={!result || rendering || Boolean(exportingType)}
                onClick={handleDownloadApng}
                className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium text-[#93C5FD] bg-[#253147] hover:bg-[#2F4160] border border-[#3B82F6]/40 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              >
                {exportingType === 'apng' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Film className="w-3.5 h-3.5" />
                )}
                <span>Tải ảnh động (.png / APNG)</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
