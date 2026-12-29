import type { AnimationClip, KeyframePoint, NodeKeyframePose, SceneNode } from '../types/layer';

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Shortest-arc angle interpolation in degrees (e.g. 170° → -170° goes +20°). */
export function lerpAngleDeg(a: number, b: number, t: number): number {
  let diff = ((b - a + 180) % 360 + 360) % 360 - 180;
  if (diff === -180 && b > a) diff = 180;
  return a + diff * t;
}

export function getSortedKeyframes(clip: AnimationClip): KeyframePoint[] {
  return [...clip.keyframes].sort((a, b) => a.time - b.time);
}

/** Returns all frame times where `nodeId` has an explicit keyframe. */
export function getNodeKeyframeTimes(clip: AnimationClip, nodeId: string): number[] {
  const times: number[] = [];
  for (const kf of clip.keyframes) {
    if (kf.nodes[nodeId]) times.push(kf.time);
  }
  return times.sort((a, b) => a - b);
}

export function hasNodeKeyframeAt(
  clip: AnimationClip,
  nodeId: string,
  frame: number
): boolean {
  const f = Math.round(frame);
  const kf = clip.keyframes.find((k) => k.time === f);
  return Boolean(kf && kf.nodes[nodeId]);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Samples the interpolated pose for a single node at fractional `frame`.
 * Returns `null` if the node has no keyframes at all in this clip (caller uses rest pose).
 */
export function sampleNodePose(
  clip: AnimationClip,
  nodeId: string,
  frame: number
): NodeKeyframePose | null {
  let prev: { time: number; pose: NodeKeyframePose } | null = null;
  let next: { time: number; pose: NodeKeyframePose } | null = null;

  for (const kf of clip.keyframes) {
    const pose = kf.nodes[nodeId];
    if (!pose) continue;
    if (kf.time <= frame && (!prev || kf.time > prev.time)) {
      prev = { time: kf.time, pose };
    }
    if (kf.time >= frame && (!next || kf.time < next.time)) {
      next = { time: kf.time, pose };
    }
  }

  if (!prev && !next) return null;
  const pick = (p: NodeKeyframePose): NodeKeyframePose => ({
    rotation: p.rotation,
    offsetX: p.offsetX,
    offsetY: p.offsetY,
    scaleX: p.scaleX ?? 1,
    scaleY: p.scaleY ?? 1,
    skewX: p.skewX ?? 0,
    ...(p.variantId !== undefined ? { variantId: p.variantId } : {}),
  });
  if (!prev) return pick(next!.pose);
  if (!next) return pick(prev.pose);
  if (prev.time === next.time) return pick(prev.pose);

  const t = (frame - prev.time) / (next.time - prev.time);
  const psx = prev.pose.scaleX ?? 1;
  const psy = prev.pose.scaleY ?? 1;
  const pskx = prev.pose.skewX ?? 0;
  const nsx = next.pose.scaleX ?? 1;
  const nsy = next.pose.scaleY ?? 1;
  const nskx = next.pose.skewX ?? 0;
  // Sprite swap is stepped/discrete: hold the previous keyframe's image until the next keyframe
  const variantId = prev.pose.variantId ?? next.pose.variantId;
  return {
    rotation: round1(lerpAngleDeg(prev.pose.rotation, next.pose.rotation, t)),
    offsetX: round1(prev.pose.offsetX + (next.pose.offsetX - prev.pose.offsetX) * t),
    offsetY: round1(prev.pose.offsetY + (next.pose.offsetY - prev.pose.offsetY) * t),
    scaleX: round2(psx + (nsx - psx) * t),
    scaleY: round2(psy + (nsy - psy) * t),
    skewX: round1(pskx + (nskx - pskx) * t),
    ...(variantId !== undefined ? { variantId } : {}),
  };
}

/**
 * Returns `nodes` with animated transforms and sprite swaps applied from `clip` at `frame`.
 * Nodes without keyframes in `clip` keep their base rest pose untouched.
 */
export function sampleNodesAtFrame(
  nodes: SceneNode[],
  clip: AnimationClip | null,
  frame: number
): SceneNode[] {
  if (!clip || clip.keyframes.length === 0) return nodes;
  let changed = false;
  const out = nodes.map((n) => {
    const sampled = sampleNodePose(clip, n.id, frame);
    if (!sampled) return n;
    const sx = sampled.scaleX ?? 1;
    const sy = sampled.scaleY ?? 1;
    const skx = sampled.skewX ?? 0;
    const nextVariantId =
      sampled.variantId !== undefined ? sampled.variantId : n.activeVariantId;
    if (
      n.rotation === sampled.rotation &&
      (n.offsetX ?? 0) === sampled.offsetX &&
      (n.offsetY ?? 0) === sampled.offsetY &&
      (n.scaleX ?? 1) === sx &&
      (n.scaleY ?? 1) === sy &&
      (n.skewX ?? 0) === skx &&
      n.activeVariantId === nextVariantId
    ) {
      return n;
    }
    changed = true;
    return {
      ...n,
      rotation: sampled.rotation,
      offsetX: sampled.offsetX,
      offsetY: sampled.offsetY,
      scaleX: sx,
      scaleY: sy,
      skewX: skx,
      activeVariantId: nextVariantId,
    };
  });
  return changed ? out : nodes;
}

/** Finds nearest previous and next keyframe times around `frame` for Onion Skin ghosts. */
export function getAdjacentKeyframeTimes(
  clip: AnimationClip | null,
  frame: number
): { prev: number | null; next: number | null } {
  if (!clip || clip.keyframes.length === 0) return { prev: null, next: null };
  const f = Math.round(frame);
  let prev: number | null = null;
  let next: number | null = null;
  for (const kf of clip.keyframes) {
    if (kf.time < f && (prev === null || kf.time > prev)) prev = kf.time;
    if (kf.time > f && (next === null || kf.time < next)) next = kf.time;
  }
  return { prev, next };
}

/** Inserts or updates a single node's pose keyframe at integer `frame`. */
export function upsertNodeKeyframe(
  clip: AnimationClip,
  nodeId: string,
  frame: number,
  pose: NodeKeyframePose
): AnimationClip {
  const f = Math.max(0, Math.round(frame));
  const existingIdx = clip.keyframes.findIndex((k) => k.time === f);
  const existingVariantId =
    existingIdx >= 0 ? clip.keyframes[existingIdx].nodes[nodeId]?.variantId : undefined;
  const finalVariantId =
    pose.variantId !== undefined ? pose.variantId : existingVariantId;

  const cleanPose: NodeKeyframePose = {
    rotation: round1(pose.rotation),
    offsetX: round1(pose.offsetX),
    offsetY: round1(pose.offsetY),
    scaleX: round2(pose.scaleX ?? 1),
    scaleY: round2(pose.scaleY ?? 1),
    skewX: round1(pose.skewX ?? 0),
    ...(finalVariantId !== undefined ? { variantId: finalVariantId } : {}),
  };

  let nextKeyframes: KeyframePoint[];
  if (existingIdx >= 0) {
    nextKeyframes = clip.keyframes.map((k, idx) =>
      idx === existingIdx
        ? { ...k, nodes: { ...k.nodes, [nodeId]: cleanPose } }
        : k
    );
  } else {
    nextKeyframes = [
      ...clip.keyframes,
      { time: f, nodes: { [nodeId]: cleanPose } },
    ].sort((a, b) => a.time - b.time);
  }

  return {
    ...clip,
    durationFrames: Math.max(clip.durationFrames, f),
    keyframes: nextKeyframes,
  };
}

/** Deletes a single node's keyframe at integer `frame`, removing empty keyframe buckets. */
export function removeNodeKeyframe(
  clip: AnimationClip,
  nodeId: string,
  frame: number
): AnimationClip {
  const f = Math.round(frame);
  const nextKeyframes: KeyframePoint[] = [];
  for (const k of clip.keyframes) {
    if (k.time !== f) {
      nextKeyframes.push(k);
      continue;
    }
    if (!k.nodes[nodeId]) {
      nextKeyframes.push(k);
      continue;
    }
    const nextNodes = { ...k.nodes };
    delete nextNodes[nodeId];
    if (Object.keys(nextNodes).length > 0) {
      nextKeyframes.push({ ...k, nodes: nextNodes });
    }
  }
  return { ...clip, keyframes: nextKeyframes };
}

/** Moves a single node's keyframe from `fromFrame` to `toFrame`. */
export function moveNodeKeyframe(
  clip: AnimationClip,
  nodeId: string,
  fromFrame: number,
  toFrame: number
): AnimationClip {
  const src = Math.round(fromFrame);
  const dst = Math.max(0, Math.min(clip.durationFrames, Math.round(toFrame)));
  if (src === dst) return clip;
  const srcKf = clip.keyframes.find((k) => k.time === src);
  const pose = srcKf?.nodes[nodeId];
  if (!pose) return clip;
  const without = removeNodeKeyframe(clip, nodeId, src);
  return upsertNodeKeyframe(without, nodeId, dst, pose);
}

/** Removes all keyframes referencing any deleted node id. */
export function pruneDeletedNodesFromClips(
  clips: AnimationClip[],
  removedIds: Set<string>
): AnimationClip[] {
  return clips.map((clip) => {
    const nextKeyframes: KeyframePoint[] = [];
    for (const k of clip.keyframes) {
      const nextNodes: Record<string, NodeKeyframePose> = {};
      for (const [nid, pose] of Object.entries(k.nodes)) {
        if (!removedIds.has(nid)) nextNodes[nid] = pose;
      }
      if (Object.keys(nextNodes).length > 0) {
        nextKeyframes.push({ ...k, nodes: nextNodes });
      }
    }
    return { ...clip, keyframes: nextKeyframes };
  });
}
