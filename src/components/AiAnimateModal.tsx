import React, { useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { AnimationClip } from '../types/layer';

interface AiAnimateModalProps {
  open: boolean;
  onClose: () => void;
  activeClip: AnimationClip | null;
  loading: boolean;
  error: string | null;
  onGenerate: (prompt: string, replaceExisting: boolean) => void;
}

const PRESETS: Array<{ label: string; prompt: string }> = [
  {
    label: 'Đứng thở',
    prompt: 'Nhân vật đứng thở nhẹ nhàng tự nhiên, thân hơi nhấp nhô lên xuống, đầu và tay có nhịp trễ nhẹ (nếu có ảnh trạng thái đứng thở/nhắm mắt thì chớp tự nhiên).',
  },
  {
    label: 'Đi',
    prompt: 'Chu kỳ đi bộ tự nhiên, hai tay và hai chân đánh ngược chiều nhau, thân nhún nhẹ 2 lần mỗi chu kỳ (ưu tiên đổi ảnh trạng thái Đi nếu có).',
  },
  {
    label: 'Đánh',
    prompt: 'Lùi lấy đà ngắn rồi vung tay/vũ khí đánh mạnh dứt khoát về phía trước, có nén giãn và quán tính rồi thu về tư thế gốc (ưu tiên đổi ảnh trạng thái Đánh nếu có).',
  },
];

export const AiAnimateModal: React.FC<AiAnimateModalProps> = ({
  open,
  onClose,
  activeClip,
  loading,
  error,
  onGenerate,
}) => {
  const [prompt, setPrompt] = useState(PRESETS[0].prompt);
  const [replaceExisting, setReplaceExisting] = useState(true);

  if (!open || !activeClip) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || loading) return;
    onGenerate(prompt.trim(), replaceExisting);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={() => {
        if (!loading) onClose();
      }}
    >
      <div
        className="w-full max-w-md bg-[#1B1D21] border border-[#2F343D] rounded-lg overflow-hidden shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[#2A2D34] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#60A5FA]" />
            <h2 className="text-[14px] font-semibold text-[#F0F2F5]">
              AI Tạo chuyển động
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={loading}
            className="p-1 rounded text-[#8E96A4] hover:text-white hover:bg-[#2A2D34] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3.5">
          <div className="text-[11px] font-mono tabular-nums text-[#8E96A4]">
            Clip: <span className="text-[#E2E6ED]">{activeClip.name}</span> · {activeClip.fps} FPS · {activeClip.durationFrames} khung · {activeClip.loop ? 'Lặp' : '1 lần'}
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] text-[#9BA1AC]">Chọn nhanh kiểu chuyển động</div>
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => {
                const active = prompt === p.prompt;
                return (
                  <button
                    key={p.label}
                    type="button"
                    disabled={loading}
                    onClick={() => setPrompt(p.prompt)}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-50 ${
                      active
                        ? 'bg-[#253147] border-[#3B82F6]/60 text-[#93C5FD]'
                        : 'bg-[#23262D] border-[#323640] text-[#C5CBD6] hover:text-white hover:bg-[#2E323B]'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ai-motion-prompt" className="text-[11px] text-[#9BA1AC]">
              Mô tả chuyển động (có thể sửa theo ý bạn)
            </label>
            <textarea
              id="ai-motion-prompt"
              rows={3}
              value={prompt}
              disabled={loading}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ví dụ: Nhân vật gật đầu thở nhẹ, tay cầm kiếm hơi đung đưa..."
              className="w-full rounded-md bg-[#111316] border border-[#2F343D] px-3 py-2 text-[12px] text-[#F0F2F5] placeholder-[#6B7280] focus:outline-none focus:border-[#3B82F6] resize-none"
            />
          </div>

          <label className="flex items-center gap-2 text-[12px] text-[#C5CBD6] cursor-pointer">
            <input
              type="checkbox"
              checked={replaceExisting}
              disabled={loading}
              onChange={(e) => setReplaceExisting(e.target.checked)}
              className="accent-[#3B82F6]"
            />
            <span>Thay thế mốc cũ trong clip này (hoàn tác được bằng Ctrl+Z)</span>
          </label>

          {error && (
            <div className="rounded-md bg-[#3B181C] border border-[#EF4444]/40 px-3 py-2 text-[12px] text-[#FCA5A5]">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="px-3 py-1.5 rounded-md text-[12px] font-medium text-[#C5CBD6] hover:text-white bg-[#23262D] hover:bg-[#2E323B] border border-[#323640] cursor-pointer disabled:opacity-40"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!prompt.trim() || loading}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-[12px] font-semibold text-white bg-[#3B82F6] hover:bg-[#2563EB] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {loading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Đang tạo...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Tạo chuyển động</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
