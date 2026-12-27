import {
  SCALAR_EDIT_SETTING_KEYS,
  channelGainsEditSettingsEqual,
  copyChannelGainsEditSettings,
  copyCropEditSettings,
  copyLevelsEditSettings,
  copyResizeEditSettings,
  cropEditSettingsEqual,
  levelsEditSettingsEqual,
  resizeEditSettingsEqual,
  type ChannelGainsEditSettings,
  type CropEditSettings,
  type LevelsEditSettings,
  type ResizeEditSettings,
  type ScalarEditSettingKey,
} from './imageVersioning.js';
import {
  parseRevisionId,
  parseSnapshotId,
  type RevisionId,
  type SnapshotId,
} from './revisionIdentity.js';
import type {
  VerifiedImageRepositoryState,
  VerifiedImageRevision,
} from './verifiedImageVersioning.js';

export interface VerifiedRevisionGraphNode {
  revisionId: RevisionId;
  snapshotId: SnapshotId;
  parentId: RevisionId | null;
  mergeParentId: RevisionId | null;
  message: string;
  createdAt: string;
  branches: string[];
  isCurrentHead: boolean;
}

export interface VerifiedRevisionGraphEdge {
  fromRevisionId: RevisionId;
  toRevisionId: RevisionId;
  kind: 'parent' | 'merge-parent';
}

export interface VerifiedRevisionGraph {
  nodes: VerifiedRevisionGraphNode[];
  edges: VerifiedRevisionGraphEdge[];
  roots: RevisionId[];
  branchHeads: Record<string, RevisionId>;
  currentBranch: string;
  currentRevisionId: RevisionId;
}

export type VerifiedRevisionRelationship =
  | 'identical'
  | 'left-ancestor'
  | 'right-ancestor'
  | 'diverged';

export interface VerifiedRevisionEditDifference {
  key: ScalarEditSettingKey;
  left: number;
  right: number;
  delta: number;
}

export interface VerifiedRevisionCropDifference {
  left: CropEditSettings;
  right: CropEditSettings;
}

export interface VerifiedRevisionResizeDifference {
  left: ResizeEditSettings;
  right: ResizeEditSettings;
}

export interface VerifiedRevisionLevelsDifference {
  left: LevelsEditSettings;
  right: LevelsEditSettings;
}

export interface VerifiedRevisionChannelGainsDifference {
  left: ChannelGainsEditSettings;
  right: ChannelGainsEditSettings;
}

export interface VerifiedRevisionComparison {
  leftRevisionId: RevisionId;
  rightRevisionId: RevisionId;
  leftSnapshotId: SnapshotId;
  rightSnapshotId: SnapshotId;
  relationship: VerifiedRevisionRelationship;
  mergeBaseRevisionId: RevisionId;
  leftDistanceFromBase: number;
  rightDistanceFromBase: number;
  leftAheadCount: number;
  rightAheadCount: number;
  leftUniqueRevisionIds: RevisionId[];
  rightUniqueRevisionIds: RevisionId[];
  leftBranches: string[];
  rightBranches: string[];
  sameSnapshot: boolean;
  editDifferences: VerifiedRevisionEditDifference[];
  cropDifference: VerifiedRevisionCropDifference | null;
  resizeDifference: VerifiedRevisionResizeDifference | null;
  levelsDifference: VerifiedRevisionLevelsDifference | null;
  channelGainsDifference: VerifiedRevisionChannelGainsDifference | null;
}

interface VerifiedRevisionModel {
  revisions: Map<RevisionId, VerifiedImageRevision>;
  graph: VerifiedRevisionGraph;
}

const invalidRepository = (message: string): never => {
  throw new Error('Invalid verified image repository: ' + message + '.');
};

const canonicalTimestamp = (value: string): number => {
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) {
    invalidRepository('revision timestamp is not canonical');
  }
  return time;
};

const revisionParents = (revision: VerifiedImageRevision): RevisionId[] =>
  [revision.parentId, revision.mergeParentId].filter((id): id is RevisionId => id !== null);

const createVerifiedRevisionModel = (
  repository: VerifiedImageRepositoryState,
): VerifiedRevisionModel => {
  const revisions = new Map<RevisionId, VerifiedImageRevision>();
  const snapshotIds = new Set<SnapshotId>();

  for (const [key, snapshot] of Object.entries(repository.snapshots)) {
    const id = parseSnapshotId(snapshot.id);
    if (key !== id) {
      invalidRepository('snapshot map key does not match its id');
    }
    snapshotIds.add(id);
  }

  for (const [key, revision] of Object.entries(repository.revisions)) {
    const id = parseRevisionId(revision.id);
    if (key !== id) {
      invalidRepository('revision map key does not match its id');
    }
    parseSnapshotId(revision.snapshotId);
    if (revision.parentId !== null) parseRevisionId(revision.parentId);
    if (revision.mergeParentId !== null) {
      parseRevisionId(revision.mergeParentId);
    }
    canonicalTimestamp(revision.createdAt);
    revisions.set(id, revision);
  }

  if (revisions.size === 0) {
    invalidRepository('repository has no revisions');
  }

  const usedSnapshots = new Set<SnapshotId>();
  for (const revision of revisions.values()) {
    if (!snapshotIds.has(revision.snapshotId)) {
      invalidRepository('revision references an unknown snapshot');
    }
    usedSnapshots.add(revision.snapshotId);
    for (const parentId of revisionParents(revision)) {
      if (!revisions.has(parentId)) {
        invalidRepository('revision references an unknown parent');
      }
    }
  }

  for (const snapshotId of snapshotIds) {
    if (!usedSnapshots.has(snapshotId)) {
      invalidRepository('repository contains an orphan snapshot');
    }
  }

  const visitState = new Map<RevisionId, 0 | 1 | 2>();
  const visit = (revisionId: RevisionId): void => {
    if (visitState.get(revisionId) === 1) {
      invalidRepository('revision graph contains a cycle');
    }
    if (visitState.get(revisionId) === 2) return;

    visitState.set(revisionId, 1);
    for (const parentId of revisionParents(revisions.get(revisionId)!)) {
      visit(parentId);
    }
    visitState.set(revisionId, 2);
  };
  for (const revisionId of revisions.keys()) visit(revisionId);

  const branchHeads: Record<string, RevisionId> = {};
  const branchLabels = new Map<RevisionId, string[]>();
  for (const branchName of Object.keys(repository.branches).sort()) {
    const revisionId = parseRevisionId(repository.branches[branchName]!);
    if (!revisions.has(revisionId)) {
      invalidRepository('branch references an unknown revision');
    }
    branchHeads[branchName] = revisionId;
    branchLabels.set(revisionId, [...(branchLabels.get(revisionId) ?? []), branchName]);
  }

  if (!Object.prototype.hasOwnProperty.call(branchHeads, repository.currentBranch)) {
    invalidRepository('current branch is unknown');
  }
  const currentRevisionId = branchHeads[repository.currentBranch]!;

  const orderedRevisions = [...revisions.values()].sort(
    (left, right) =>
      canonicalTimestamp(right.createdAt) - canonicalTimestamp(left.createdAt) ||
      left.id.localeCompare(right.id),
  );
  const nodes = orderedRevisions.map((revision) => ({
    revisionId: revision.id,
    snapshotId: revision.snapshotId,
    parentId: revision.parentId,
    mergeParentId: revision.mergeParentId,
    message: revision.message,
    createdAt: revision.createdAt,
    branches: [...(branchLabels.get(revision.id) ?? [])],
    isCurrentHead: revision.id === currentRevisionId,
  }));

  const edges: VerifiedRevisionGraphEdge[] = [];
  for (const revision of revisions.values()) {
    if (revision.parentId) {
      edges.push({
        fromRevisionId: revision.id,
        toRevisionId: revision.parentId,
        kind: 'parent',
      });
    }
    if (revision.mergeParentId) {
      edges.push({
        fromRevisionId: revision.id,
        toRevisionId: revision.mergeParentId,
        kind: 'merge-parent',
      });
    }
  }
  edges.sort(
    (left, right) =>
      left.fromRevisionId.localeCompare(right.fromRevisionId) ||
      (left.kind === right.kind ? 0 : left.kind === 'parent' ? -1 : 1) ||
      left.toRevisionId.localeCompare(right.toRevisionId),
  );

  const roots = [...revisions.values()]
    .filter((revision) => revisionParents(revision).length === 0)
    .map((revision) => revision.id)
    .sort();

  return {
    revisions,
    graph: {
      nodes,
      edges,
      roots,
      branchHeads: { ...branchHeads },
      currentBranch: repository.currentBranch,
      currentRevisionId,
    },
  };
};

const ancestorDistances = (
  model: VerifiedRevisionModel,
  start: RevisionId,
): Map<RevisionId, number> => {
  if (!model.revisions.has(start)) {
    invalidRepository('requested revision is unknown');
  }

  const distances = new Map<RevisionId, number>([[start, 0]]);
  const queue = [start];
  for (let index = 0; index < queue.length; index += 1) {
    const revisionId = queue[index]!;
    const nextDistance = distances.get(revisionId)! + 1;
    for (const parentId of revisionParents(model.revisions.get(revisionId)!)) {
      if (!distances.has(parentId) || nextDistance < distances.get(parentId)!) {
        distances.set(parentId, nextDistance);
        queue.push(parentId);
      }
    }
  }
  return distances;
};

export const buildVerifiedRevisionGraph = (
  repository: VerifiedImageRepositoryState,
): VerifiedRevisionGraph => {
  const graph = createVerifiedRevisionModel(repository).graph;
  return {
    ...graph,
    nodes: graph.nodes.map((node) => ({
      ...node,
      branches: [...node.branches],
    })),
    edges: graph.edges.map((edge) => ({ ...edge })),
    roots: [...graph.roots],
    branchHeads: { ...graph.branchHeads },
  };
};

export const isVerifiedRevisionAncestor = (
  repository: VerifiedImageRepositoryState,
  ancestorRevisionId: RevisionId,
  descendantRevisionId: RevisionId,
): boolean =>
  ancestorDistances(
    createVerifiedRevisionModel(repository),
    parseRevisionId(descendantRevisionId),
  ).has(parseRevisionId(ancestorRevisionId));

/**
 * Selects the common ancestor with the smallest maximum distance, then the
 * smallest summed distance, newest canonical timestamp, and lexical ID.
 */
export const findVerifiedRevisionMergeBase = (
  repository: VerifiedImageRepositoryState,
  leftRevisionId: RevisionId,
  rightRevisionId: RevisionId,
): RevisionId => {
  const model = createVerifiedRevisionModel(repository);
  const leftDistances = ancestorDistances(model, parseRevisionId(leftRevisionId));
  const rightDistances = ancestorDistances(model, parseRevisionId(rightRevisionId));
  const candidates = [...leftDistances.keys()].filter((revisionId) =>
    rightDistances.has(revisionId),
  );
  if (candidates.length === 0) {
    invalidRepository('revisions have no common ancestor');
  }

  candidates.sort(
    (left, right) =>
      Math.max(leftDistances.get(left)!, rightDistances.get(left)!) -
        Math.max(leftDistances.get(right)!, rightDistances.get(right)!) ||
      leftDistances.get(left)! +
        rightDistances.get(left)! -
        leftDistances.get(right)! -
        rightDistances.get(right)! ||
      canonicalTimestamp(model.revisions.get(right)!.createdAt) -
        canonicalTimestamp(model.revisions.get(left)!.createdAt) ||
      left.localeCompare(right),
  );
  return candidates[0]!;
};

export const compareVerifiedImageRevisions = (
  repository: VerifiedImageRepositoryState,
  leftRevisionId: RevisionId,
  rightRevisionId: RevisionId,
): VerifiedRevisionComparison => {
  const model = createVerifiedRevisionModel(repository);
  const leftId = parseRevisionId(leftRevisionId);
  const rightId = parseRevisionId(rightRevisionId);
  const leftDistances = ancestorDistances(model, leftId);
  const rightDistances = ancestorDistances(model, rightId);
  const mergeBaseRevisionId = findVerifiedRevisionMergeBase(repository, leftId, rightId);
  const leftRevision = model.revisions.get(leftId)!;
  const rightRevision = model.revisions.get(rightId)!;
  const leftSnapshot = repository.snapshots[leftRevision.snapshotId]!;
  const rightSnapshot = repository.snapshots[rightRevision.snapshotId]!;
  const leftOnly = new Set(
    [...leftDistances.keys()].filter((revisionId) => !rightDistances.has(revisionId)),
  );
  const rightOnly = new Set(
    [...rightDistances.keys()].filter((revisionId) => !leftDistances.has(revisionId)),
  );
  const orderedIds = model.graph.nodes.map((node) => node.revisionId);
  const relationship: VerifiedRevisionRelationship =
    leftId === rightId
      ? 'identical'
      : rightDistances.has(leftId)
        ? 'left-ancestor'
        : leftDistances.has(rightId)
          ? 'right-ancestor'
          : 'diverged';
  const branches = new Map<RevisionId, string[]>(
    model.graph.nodes.map((node): [RevisionId, string[]] => [node.revisionId, node.branches]),
  );

  return {
    leftRevisionId: leftId,
    rightRevisionId: rightId,
    leftSnapshotId: leftRevision.snapshotId,
    rightSnapshotId: rightRevision.snapshotId,
    relationship,
    mergeBaseRevisionId,
    leftDistanceFromBase: leftDistances.get(mergeBaseRevisionId)!,
    rightDistanceFromBase: rightDistances.get(mergeBaseRevisionId)!,
    leftAheadCount: leftOnly.size,
    rightAheadCount: rightOnly.size,
    leftUniqueRevisionIds: orderedIds.filter((revisionId) => leftOnly.has(revisionId)),
    rightUniqueRevisionIds: orderedIds.filter((revisionId) => rightOnly.has(revisionId)),
    leftBranches: [...(branches.get(leftId) ?? [])],
    rightBranches: [...(branches.get(rightId) ?? [])],
    sameSnapshot: leftRevision.snapshotId === rightRevision.snapshotId,
    editDifferences: SCALAR_EDIT_SETTING_KEYS.flatMap((key) =>
      leftSnapshot.edits[key] === rightSnapshot.edits[key]
        ? []
        : [
            {
              key,
              left: leftSnapshot.edits[key],
              right: rightSnapshot.edits[key],
              delta: rightSnapshot.edits[key] - leftSnapshot.edits[key],
            },
          ],
    ),
    cropDifference: cropEditSettingsEqual(leftSnapshot.edits, rightSnapshot.edits)
      ? null
      : {
          left: copyCropEditSettings(leftSnapshot.edits),
          right: copyCropEditSettings(rightSnapshot.edits),
        },
    resizeDifference: resizeEditSettingsEqual(leftSnapshot.edits, rightSnapshot.edits)
      ? null
      : {
          left: copyResizeEditSettings(leftSnapshot.edits),
          right: copyResizeEditSettings(rightSnapshot.edits),
        },
    levelsDifference: levelsEditSettingsEqual(leftSnapshot.edits, rightSnapshot.edits)
      ? null
      : {
          left: copyLevelsEditSettings(leftSnapshot.edits),
          right: copyLevelsEditSettings(rightSnapshot.edits),
        },
    channelGainsDifference: channelGainsEditSettingsEqual(leftSnapshot.edits, rightSnapshot.edits)
      ? null
      : {
          left: copyChannelGainsEditSettings(leftSnapshot.edits),
          right: copyChannelGainsEditSettings(rightSnapshot.edits),
        },
  };
};
