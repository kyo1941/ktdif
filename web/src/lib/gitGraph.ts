import type { CommitEntry } from '../api.ts';

export interface GraphSegment {
  fromLane: number;
  toLane: number;
  colorIndex: number;
}

export interface GitGraphRow {
  commit: CommitEntry;
  lane: number;
  colorIndex: number;
  isMerge: boolean;
  upperSegments: GraphSegment[];
  lowerSegments: GraphSegment[];
}

export interface GitGraphLayout {
  rows: GitGraphRow[];
  laneCount: number;
}

interface ActiveLane {
  sha: string;
  colorIndex: number;
}

function allocateLane(lanes: Array<ActiveLane | null>): number {
  const empty = lanes.indexOf(null);
  return empty >= 0 ? empty : lanes.length;
}

function trimTrailingNulls(lanes: Array<ActiveLane | null>): void {
  while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
    lanes.pop();
  }
}

export function buildGitGraph(commits: CommitEntry[]): GitGraphLayout {
  const activeLanes: Array<ActiveLane | null> = [];
  const rows: GitGraphRow[] = [];
  let nextColor = 0;
  let maxLane = 0;

  for (const commit of commits) {
    const matching: number[] = [];
    for (let i = 0; i < activeLanes.length; i++) {
      if (activeLanes[i]?.sha === commit.revision) {
        matching.push(i);
      }
    }

    let commitLane: number;
    let commitColor: number;
    if (matching.length > 0) {
      commitLane = matching[0];
      commitColor = activeLanes[commitLane]!.colorIndex;
    } else {
      commitLane = allocateLane(activeLanes);
      commitColor = nextColor++;
    }

    const upperSegments: GraphSegment[] = [];
    for (let i = 0; i < activeLanes.length; i++) {
      const lane = activeLanes[i];
      if (!lane) continue;
      if (lane.sha === commit.revision) {
        upperSegments.push({ fromLane: i, toLane: commitLane, colorIndex: lane.colorIndex });
      } else {
        upperSegments.push({ fromLane: i, toLane: i, colorIndex: lane.colorIndex });
      }
    }

    const matchingSet = new Set(matching);
    for (const idx of matching) {
      activeLanes[idx] = null;
    }

    const lowerSegments: GraphSegment[] = [];
    for (let i = 0; i < activeLanes.length; i++) {
      const lane = activeLanes[i];
      if (!lane || matchingSet.has(i)) continue;
      lowerSegments.push({ fromLane: i, toLane: i, colorIndex: lane.colorIndex });
    }

    const [firstParent, ...extraParents] = commit.parents;
    if (firstParent) {
      while (activeLanes.length <= commitLane) activeLanes.push(null);
      activeLanes[commitLane] = { sha: firstParent, colorIndex: commitColor };
      lowerSegments.push({ fromLane: commitLane, toLane: commitLane, colorIndex: commitColor });
    }

    for (const parentSha of extraParents) {
      const targetLane = allocateLane(activeLanes);
      const branchColor = nextColor++;
      while (activeLanes.length <= targetLane) activeLanes.push(null);
      activeLanes[targetLane] = { sha: parentSha, colorIndex: branchColor };
      lowerSegments.push({ fromLane: commitLane, toLane: targetLane, colorIndex: branchColor });
    }

    trimTrailingNulls(activeLanes);

    maxLane = Math.max(maxLane, commitLane);
    for (const seg of upperSegments) {
      maxLane = Math.max(maxLane, seg.fromLane, seg.toLane);
    }
    for (const seg of lowerSegments) {
      maxLane = Math.max(maxLane, seg.fromLane, seg.toLane);
    }

    rows.push({
      commit,
      lane: commitLane,
      colorIndex: commitColor,
      isMerge: commit.parents.length > 1,
      upperSegments,
      lowerSegments,
    });
  }

  return {
    rows,
    laneCount: commits.length ? maxLane + 1 : 0,
  };
}
