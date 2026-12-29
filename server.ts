import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface IncomingNodeMeta {
  id: string;
  kind: 'layer' | 'group';
  name: string;
  parentId: string | null;
  visible: boolean;
  hasBone: boolean;
  pivot?: { x: number; y: number } | null;
  boneAngleDeg?: number | null;
  bounds?: { x: number; y: number; width: number; height: number } | null;
  variants?: Array<{ id: string; label: string; category: string }>;
}

interface AnimateRequestBody {
  prompt: string;
  clipName?: string;
  fps: number;
  durationFrames: number;
  loop: boolean;
  canvasWidth: number;
  canvasHeight: number;
  snapshotBase64?: string | null;
  nodes: IncomingNodeMeta[];
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  app.post('/api/ai/animate', async (req, res) => {
    try {
      const body = req.body as Partial<AnimateRequestBody>;
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      const rawNodes = Array.isArray(body.nodes) ? body.nodes : [];

      if (!prompt) {
        return res.status(400).json({ error: 'Vui lòng mô tả chuyển động bạn muốn tạo.' });
      }
      if (rawNodes.length === 0) {
        return res.status(400).json({ error: 'Chưa có layer hoặc group nào để tạo chuyển động.' });
      }

      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'Chưa cấu hình GEMINI_API_KEY. Hãy kiểm tra mục Settings > Secrets.',
        });
      }

      const durationFrames = Math.round(clamp(Number(body.durationFrames) || 24, 4, 240));
      const fps = Math.round(clamp(Number(body.fps) || 12, 4, 60));
      const loop = Boolean(body.loop);
      const canvasWidth = Math.max(1, Number(body.canvasWidth) || 512);
      const canvasHeight = Math.max(1, Number(body.canvasHeight) || 512);
      const maxOffset = Math.max(40, Math.round(Math.max(canvasWidth, canvasHeight) * 0.35));

      const validIds = new Set(rawNodes.map((n) => n.id));
      const validVariantsByNode = new Map<string, Set<string>>();
      for (const n of rawNodes) {
        const set = new Set<string>(['default']);
        if (Array.isArray(n.variants)) {
          for (const v of n.variants) {
            if (v && typeof v.id === 'string') set.add(v.id);
          }
        }
        validVariantsByNode.set(n.id, set);
      }

      const nodeSummary = rawNodes.map((n) => ({
        id: n.id,
        kind: n.kind,
        name: n.name,
        parentId: n.parentId,
        hasBone: n.hasBone,
        pivot: n.pivot ? { x: Math.round(n.pivot.x), y: Math.round(n.pivot.y) } : null,
        boneAngleDeg: typeof n.boneAngleDeg === 'number' ? round1(n.boneAngleDeg) : null,
        bounds: n.bounds
          ? {
              x: Math.round(n.bounds.x),
              y: Math.round(n.bounds.y),
              w: Math.round(n.bounds.width),
              h: Math.round(n.bounds.height),
            }
          : null,
        ...(Array.isArray(n.variants) && n.variants.length > 0
          ? { variants: n.variants }
          : {}),
      }));

      const systemInstruction = `You are a senior 2D skeletal game animator (like Spine 2D / DragonBones).
Your job is to create natural, lively, well-timed keyframe animations for the user's rigged 2D character using the EXACT node IDs provided.

Coordinate system rules (CRITICAL):
- The character is drawn in a 2D pixel space where +X is RIGHT, +Y is DOWN.
- Positive rotation (degrees) is CLOCKWISE; negative rotation is COUNTER-CLOCKWISE.
- Every node's "rotation", "offsetX/offsetY", "scaleX/scaleY", and "skewX" are RELATIVE to its own rest pose (rotation/offset/skew = 0, scaleX/scaleY = 1).
- Squash & Stretch / Skew ("scaleX", "scaleY", "skewX"): use subtly and purposefully to give life and weight!
  - Breathing / idle: gentle chest/torso breathing scale (scaleY 0.98–1.03, scaleX 0.99–1.015), skewX 0 to ±2°.
  - Walk / run: light lean via skewX (±2° to ±6°), subtle bounce squash on contact (scaleY ~0.95, scaleX ~1.04) and stretch on push-off.
  - Jump / attack / impact: clear anticipation crouch squash (scaleY 0.86–0.92, scaleX 1.06–1.12), airborne stretch (scaleY 1.08–1.16, scaleX 0.90–0.95), landing squash then recover to (1, 1); fast weapon swings can add a quick smear/lean skewX (±6° to ±15°).
  - Keep scale strictly balanced (if scaleY goes up, scaleX slightly goes down to conserve volume) and NEVER distort excessively so the character still looks cohesive!
- Rotating a "group" rotates ALL of its child layers/groups together around the group's pivot.
- Follow-through & secondary motion: delay tips/hair/accessories/forearms slightly behind the torso/root (overlapping action) so motion feels organic, NOT robotic!
- Anticipation & ease: add subtle bounce on offsetY (negative offsetY = move UP) for breathing, walking, jumping, or attacks. Keep offsets subtle and grounded so feet/limbs do not detach wildly!
- For breathing / idle: keep rotations gentle (2°–8°), tiny offsetY bobbing (2–8px relative to canvas height), counter-rotate head slightly so gaze feels alive.
- For walk / run: swing arms and legs in opposite phase (left forward while right back), add double-frequency vertical bob on the root/body group (highest on passing pose, lowest on contact).
- Sprite swaps ("variantId"): If a layer includes a "variants" array (each tagged with category "idle", "walk", "attack", or "other"), you may set "variantId" to either "default" (original image) or one of that layer's exact variant IDs on the right keyframes (e.g. blink on idle, use "walk" variant while walking, switch to "attack" variant during strike/impact then back to "default"). Omit "variantId" for nodes without variants.
- If "loop" is true, make the final keyframe at time = ${durationFrames} match time = 0 EXACTLY (or return smoothly to frame 0 pose) so looping is seamless!
- Only include nodes that actually participate in the motion. Use strictly valid node IDs from the provided rig list.
- Output 4 to 8 well-spaced keyframes covering 0..${durationFrames} (always include frame 0 and frame ${durationFrames}).
- Write "summary" concisely in natural Vietnamese (1 sentence).`;

      const textPrompt = `Tạo chuyển động: "${prompt}"
Thông số clip:
- Tên clip: "${body.clipName || 'Anim'}"
- FPS: ${fps}
- Tổng số khung: 0 đến ${durationFrames} (${(durationFrames / fps).toFixed(2)} giây)
- Lặp lại (loop): ${loop ? 'CÓ — khung cuối phải khớp khung 0' : 'KHÔNG'}
- Kích thước gốc canvas nhân vật: ${canvasWidth} × ${canvasHeight} px

Danh sách rig (các layer và group có thể điều khiển):
${JSON.stringify(nodeSummary, null, 2)}

Hãy trả về keyframes thật tự nhiên, mượt mà, có nhịp điệu (anticipation, overlapping action, follow-through) bằng đúng các "id" ở trên.`;

      const inputBlocks: Array<
        | { type: 'image'; mime_type: string; data: string }
        | { type: 'text'; text: string }
      > = [];

      if (typeof body.snapshotBase64 === 'string' && body.snapshotBase64.length > 50) {
        const cleaned = body.snapshotBase64.replace(/^data:image\/\w+;base64,/, '');
        inputBlocks.push({
          type: 'image',
          mime_type: 'image/png',
          data: cleaned,
        });
      }
      inputBlocks.push({ type: 'text', text: textPrompt });

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: inputBlocks,
        generation_config: {
          thinking_level: 'medium',
        },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: {
                type: 'string',
                description: 'Short 1-sentence Vietnamese summary of the animation created.',
              },
              keyframes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    time: {
                      type: 'integer',
                      description: 'Frame index between 0 and durationFrames.',
                    },
                    nodes: {
                      type: 'array',
                      items: {
                        type: 'object',
                        properties: {
                          id: { type: 'string' },
                          rotation: {
                            type: 'number',
                            description: 'Degrees relative to rest pose (-180..180).',
                          },
                          offsetX: {
                            type: 'number',
                            description: 'Pixel offset X relative to rest pose.',
                          },
                          offsetY: {
                            type: 'number',
                            description: 'Pixel offset Y relative to rest pose (negative = UP).',
                          },
                          scaleX: {
                            type: 'number',
                            description: 'Horizontal squash/stretch factor (1.0 = default, keep in 0.7..1.4).',
                          },
                          scaleY: {
                            type: 'number',
                            description: 'Vertical squash/stretch factor (1.0 = default, keep in 0.7..1.4).',
                          },
                          skewX: {
                            type: 'number',
                            description: 'Horizontal skew/lean degrees (0 = default, keep in -25..25).',
                          },
                          variantId: {
                            type: 'string',
                            description: 'Optional sprite swap ID ("default" or exact id from that layer\'s variants list).',
                          },
                        },
                        required: ['id', 'rotation', 'offsetX', 'offsetY', 'scaleX', 'scaleY', 'skewX'],
                      },
                    },
                  },
                  required: ['time', 'nodes'],
                },
              },
            },
            required: ['summary', 'keyframes'],
          },
        },
      });

      const rawJson = interaction.output_text?.trim();
      if (!rawJson) {
        return res.status(502).json({ error: 'AI không trả về dữ liệu chuyển động. Vui lòng thử lại.' });
      }

      const round2 = (v: number) => Math.round(v * 100) / 100;

      const parsed = JSON.parse(rawJson) as {
        summary?: string;
        keyframes?: Array<{
          time: number;
          nodes: Array<{
            id: string;
            rotation: number;
            offsetX: number;
            offsetY: number;
            scaleX?: number;
            scaleY?: number;
            skewX?: number;
            variantId?: string;
          }>;
        }>;
      };

      const frameMap = new Map<
        number,
        Record<
          string,
          {
            rotation: number;
            offsetX: number;
            offsetY: number;
            scaleX: number;
            scaleY: number;
            skewX: number;
            variantId?: string;
          }
        >
      >();

      for (const kf of parsed.keyframes ?? []) {
        const t = Math.round(clamp(Number(kf.time), 0, durationFrames));
        if (!Array.isArray(kf.nodes)) continue;
        const bucket = frameMap.get(t) ?? {};
        for (const np of kf.nodes) {
          if (!np || typeof np.id !== 'string' || !validIds.has(np.id)) continue;
          const sx = Number.isFinite(Number(np.scaleX)) ? Number(np.scaleX) : 1;
          const sy = Number.isFinite(Number(np.scaleY)) ? Number(np.scaleY) : 1;
          const skx = Number.isFinite(Number(np.skewX)) ? Number(np.skewX) : 0;
          const allowedVariants = validVariantsByNode.get(np.id);
          const cleanVariantId =
            typeof np.variantId === 'string' &&
            allowedVariants &&
            allowedVariants.size > 1 &&
            allowedVariants.has(np.variantId)
              ? np.variantId
              : undefined;
          bucket[np.id] = {
            rotation: round1(clamp(Number(np.rotation), -180, 180)),
            offsetX: round1(clamp(Number(np.offsetX), -maxOffset, maxOffset)),
            offsetY: round1(clamp(Number(np.offsetY), -maxOffset, maxOffset)),
            scaleX: round2(clamp(sx, 0.4, 1.8)),
            scaleY: round2(clamp(sy, 0.4, 1.8)),
            skewX: round1(clamp(skx, -45, 45)),
            ...(cleanVariantId !== undefined ? { variantId: cleanVariantId } : {}),
          };
        }
        if (Object.keys(bucket).length > 0) {
          frameMap.set(t, bucket);
        }
      }

      // If looping and frame 0 exists, enforce exact seam closure at durationFrames
      if (loop && frameMap.has(0)) {
        const startBucket = frameMap.get(0)!;
        const endBucket = frameMap.get(durationFrames) ?? {};
        for (const [nid, pose] of Object.entries(startBucket)) {
          endBucket[nid] = { ...pose };
        }
        frameMap.set(durationFrames, endBucket);
      }

      const keyframes = Array.from(frameMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([time, nodes]) => ({ time, nodes }));

      if (keyframes.length === 0) {
        return res.status(502).json({
          error: 'AI chưa tạo được mốc khớp với danh sách layer. Hãy thử mô tả rõ hơn.',
        });
      }

      return res.json({
        summary: parsed.summary || 'Đã tạo chuyển động bằng AI.',
        keyframes,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[AI Animate Error]', message);

      if (/API_KEY_INVALID|PERMISSION_DENIED|401|403/i.test(message)) {
        return res.status(403).json({
          error: 'API key chưa hợp lệ hoặc thiếu quyền. Vui lòng kiểm tra Settings > Secrets.',
        });
      }
      if (/RESOURCE_EXHAUSTED|429/i.test(message)) {
        return res.status(429).json({
          error: 'Đã chạm giới hạn lượt gọi AI. Vui lòng đợi một lát hoặc kiểm tra gói API trong Settings > Secrets.',
        });
      }
      return res.status(500).json({
        error: `Lỗi khi tạo chuyển động AI: ${message}`,
      });
    }
  });

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SpriteRig server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
