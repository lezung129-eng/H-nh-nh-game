import type { PixelRect } from '../utils/bounds';

export interface BoneSegment {
  x1: number; // Start point = rotation pivot (in parent's local pixel space)
  y1: number;
  x2: number; // End point = rotation handle (at rotation = 0)
  y2: number;
}

export type SpriteVariantCategory = 'idle' | 'walk' | 'attack' | 'other';

export interface SpriteVariant {
  id: string;
  label: string;
  category: SpriteVariantCategory;
  slotNumber?: number; // User-editable skin number (e.g. 1, 2, 3...)
  offsetX?: number; // Per-image alignment offset X in px
  offsetY?: number; // Per-image alignment offset Y in px
  scaleX?: number; // Per-image horizontal scale multiplier (default 1)
  scaleY?: number; // Per-image vertical scale multiplier (default 1)
  skewX?: number; // Per-image horizontal skew/distortion in degrees (default 0)
  rotation?: number; // Per-image rotation adjustment in degrees (default 0)
  flipX?: boolean; // Per-image horizontal mirror flip
  flipY?: boolean; // Per-image vertical mirror flip
  relativePath?: string;
  src?: string;
  width?: number;
  height?: number;
  contentBounds?: PixelRect;
}

export interface StoredSpriteVariant {
  id: string;
  label: string;
  category: SpriteVariantCategory;
  slotNumber?: number;
  offsetX?: number;
  offsetY?: number;
  scaleX?: number;
  scaleY?: number;
  skewX?: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  relativePath?: string;
  blob: Blob;
  width: number;
  height: number;
  contentBounds?: PixelRect;
}

export interface SceneNode {
  id: string;
  kind: 'layer' | 'group';
  name: string;
  parentId: string | null; // null = root level
  visible: boolean;
  opacity: number; // 0..1
  rotation: number; // Current rotation angle in degrees around bone start (x1, y1)
  offsetX?: number; // Translation X in parent's local pixel space (default 0)
  offsetY?: number; // Translation Y in parent's local pixel space (default 0)
  scaleX?: number; // Horizontal scale multiplier (default 1)
  scaleY?: number; // Vertical scale multiplier (default 1)
  skewX?: number; // Horizontal skew/distortion in degrees (default 0)
  flipX?: boolean; // Horizontal mirror flip
  flipY?: boolean; // Vertical mirror flip
  bone?: BoneSegment;
  expanded?: boolean; // Only for groups
  variantsLinked?: boolean; // When true, editing position/size/rotation/flip applies to ALL images in this layer (and bone follows)
  // Layer-specific fields (present when kind === 'layer')
  relativePath?: string;
  src?: string; // Object URL pointing to original PNG Blob (lossless, untouched pixels)
  width?: number; // Exact naturalWidth
  height?: number; // Exact naturalHeight
  contentBounds?: PixelRect; // Tight non-transparent pixel bounding box
  baseLabel?: string; // Editable name for base image (defaults to 'Ảnh gốc')
  baseSlotNumber?: number; // Skin number for original image (default 1)
  baseOffsetX?: number; // Per-image alignment offset X for original image (default 0)
  baseOffsetY?: number; // Per-image alignment offset Y for original image (default 0)
  baseScaleX?: number; // Per-image horizontal scale for original image (default 1)
  baseScaleY?: number; // Per-image vertical scale for original image (default 1)
  baseSkewX?: number; // Per-image horizontal skew for original image (default 0)
  baseRotation?: number; // Per-image rotation adjustment for original image (default 0)
  baseFlipX?: boolean; // Per-image horizontal mirror flip for original image
  baseFlipY?: boolean; // Per-image vertical mirror flip for original image
  variants?: SpriteVariant[]; // Additional state/skin images for this layer (original image is 'default')
  activeVariantId?: string; // 'default' or undefined means original image
}

export interface StoredNodeRecord {
  id: string;
  kind: 'layer' | 'group';
  name: string;
  parentId: string | null;
  visible: boolean;
  opacity: number;
  rotation: number;
  offsetX?: number;
  offsetY?: number;
  scaleX?: number;
  scaleY?: number;
  skewX?: number;
  flipX?: boolean;
  flipY?: boolean;
  bone?: BoneSegment;
  expanded?: boolean;
  variantsLinked?: boolean;
  relativePath?: string;
  blob?: Blob;
  width?: number;
  height?: number;
  contentBounds?: PixelRect;
  baseLabel?: string;
  baseSlotNumber?: number;
  baseOffsetX?: number;
  baseOffsetY?: number;
  baseScaleX?: number;
  baseScaleY?: number;
  baseSkewX?: number;
  baseRotation?: number;
  baseFlipX?: boolean;
  baseFlipY?: boolean;
  variants?: StoredSpriteVariant[];
  activeVariantId?: string;
}

// Legacy v1 layer record kept solely to migrate previously saved IndexedDB data without loss
export interface LegacyStoredLayerRecord {
  id: string;
  name: string;
  relativePath: string;
  blob: Blob;
  width: number;
  height: number;
  visible: boolean;
  opacity: number;
  rotation: number;
  bone?: BoneSegment;
  contentBounds?: PixelRect;
}

export type CanvasTool = 'select' | 'drawBone' | 'rotate';

export interface NodeKeyframePose {
  rotation: number;
  offsetX: number;
  offsetY: number;
  scaleX?: number;
  scaleY?: number;
  skewX?: number;
  variantId?: string; // Discrete sprite state swap ('default' or SpriteVariant.id)
}

export interface KeyframePoint {
  time: number; // Integer frame index >= 0
  nodes: Record<string, NodeKeyframePose>;
}

export interface AnimationClip {
  id: string;
  name: string;
  fps: number;
  durationFrames: number;
  loop: boolean;
  keyframes: KeyframePoint[];
}

export interface StoredWorkspace {
  folderName: string | null;
  selectedId: string | null;
  nodes?: StoredNodeRecord[];
  clips?: AnimationClip[];
  activeClipId?: string | null;
  // Legacy fallback fields
  selectedLayerId?: string | null;
  layers?: LegacyStoredLayerRecord[];
}
