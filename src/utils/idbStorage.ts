import { AnimationClip, SceneNode, StoredNodeRecord, StoredWorkspace } from '../types/layer';

const DB_NAME = 'spriterig_workspace_db';
const DB_VERSION = 1;
const STORE_NAME = 'workspace';
const KEY = 'current';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveWorkspace(
  folderName: string | null,
  selectedId: string | null,
  nodes: SceneNode[],
  blobMap: Map<string, Blob>,
  clips: AnimationClip[] = [],
  activeClipId: string | null = null
): Promise<void> {
  const records: StoredNodeRecord[] = [];
  for (const n of nodes) {
    if (n.kind === 'layer') {
      const blob = blobMap.get(n.id);
      if (!blob) continue;
      const storedVariants = (n.variants ?? [])
        .map((v) => {
          const vBlob = blobMap.get(`${n.id}::${v.id}`);
          if (!vBlob) return null;
          return {
            id: v.id,
            label: v.label,
            category: v.category,
            slotNumber: v.slotNumber,
            offsetX: v.offsetX ?? 0,
            offsetY: v.offsetY ?? 0,
            scaleX: v.scaleX ?? 1,
            scaleY: v.scaleY ?? 1,
            skewX: v.skewX ?? 0,
            rotation: v.rotation ?? 0,
            flipX: Boolean(v.flipX),
            flipY: Boolean(v.flipY),
            relativePath: v.relativePath,
            blob: vBlob,
            width: v.width ?? n.width ?? 0,
            height: v.height ?? n.height ?? 0,
            contentBounds: v.contentBounds,
          };
        })
        .filter((v): v is NonNullable<typeof v> => v !== null);
      records.push({
        id: n.id,
        kind: 'layer',
        name: n.name,
        parentId: n.parentId,
        visible: n.visible,
        opacity: n.opacity,
        rotation: n.rotation,
        offsetX: n.offsetX ?? 0,
        offsetY: n.offsetY ?? 0,
        scaleX: n.scaleX ?? 1,
        scaleY: n.scaleY ?? 1,
        skewX: n.skewX ?? 0,
        flipX: Boolean(n.flipX),
        flipY: Boolean(n.flipY),
        bone: n.bone,
        variantsLinked: n.variantsLinked,
        relativePath: n.relativePath,
        blob,
        width: n.width,
        height: n.height,
        contentBounds: n.contentBounds,
        baseLabel: n.baseLabel,
        baseSlotNumber: n.baseSlotNumber,
        baseOffsetX: n.baseOffsetX ?? 0,
        baseOffsetY: n.baseOffsetY ?? 0,
        baseScaleX: n.baseScaleX ?? 1,
        baseScaleY: n.baseScaleY ?? 1,
        baseSkewX: n.baseSkewX ?? 0,
        baseRotation: n.baseRotation ?? 0,
        baseFlipX: Boolean(n.baseFlipX),
        baseFlipY: Boolean(n.baseFlipY),
        variants: storedVariants.length > 0 ? storedVariants : undefined,
        activeVariantId: n.activeVariantId,
      });
    } else {
      records.push({
        id: n.id,
        kind: 'group',
        name: n.name,
        parentId: n.parentId,
        visible: n.visible,
        opacity: n.opacity,
        rotation: n.rotation,
        offsetX: n.offsetX ?? 0,
        offsetY: n.offsetY ?? 0,
        scaleX: n.scaleX ?? 1,
        scaleY: n.scaleY ?? 1,
        skewX: n.skewX ?? 0,
        flipX: Boolean(n.flipX),
        flipY: Boolean(n.flipY),
        bone: n.bone,
        expanded: n.expanded ?? true,
      });
    }
  }

  const payload: StoredWorkspace = {
    folderName,
    selectedId,
    nodes: records,
    clips,
    activeClipId,
  };

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(payload, KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadWorkspace(): Promise<StoredWorkspace | null> {
  try {
    const db = await openDb();
    const result = await new Promise<StoredWorkspace | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(KEY);
      req.onsuccess = () => resolve(req.result as StoredWorkspace | undefined);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!result) return null;
    if (!Array.isArray(result.nodes) && !Array.isArray(result.layers)) return null;
    return result;
  } catch {
    return null;
  }
}

export async function clearWorkspace(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}
