import type { ClassDiagram, ClassDiagramEdge, ClassDiagramEdgeKind, ClassDiagramNode } from '../api.ts';

const STRENGTH: ClassDiagramEdgeKind[] = ['extends', 'implements', 'nested', 'holds', 'signature', 'uses'];

export function selectKeyRelations(edges: ReadonlyArray<ClassDiagramEdge>): ClassDiagramEdge[] {
  const reachable = new Map<string, string[]>();
  const leadsTo = (from: string, to: string): boolean => {
    const visited = new Set([from]);
    const pending = [from];
    while (pending.length) {
      for (const next of reachable.get(pending.pop()!) ?? []) {
        if (next === to) return true;
        if (!visited.has(next)) {
          visited.add(next);
          pending.push(next);
        }
      }
    }
    return false;
  };

  const strongestFirst = [...edges].sort((a, b) =>
    STRENGTH.indexOf(a.kind) - STRENGTH.indexOf(b.kind)
    || Number(b.changed) - Number(a.changed)
    || a.id.localeCompare(b.id));
  const selected = new Set<ClassDiagramEdge>();
  for (const edge of strongestFirst) {
    const canBeImplied = edge.kind === 'signature' || edge.kind === 'uses';
    if (canBeImplied && leadsTo(edge.from, edge.to)) continue;
    selected.add(edge);
    reachable.set(edge.from, [...reachable.get(edge.from) ?? [], edge.to]);
  }
  return edges.filter(edge => selected.has(edge));
}

export interface VisibleDiagram {
  nodes: ClassDiagramNode[];
  edges: ClassDiagramEdge[];
  impliedEdges: ClassDiagramEdge[];
  hiddenTests: number;
}

export function selectVisibleDiagram(
  diagram: ClassDiagram,
  { showTests, showAllRelations }: { showTests: boolean; showAllRelations: boolean },
): VisibleDiagram {
  const production = diagram.nodes.filter(node => !node.isTest);
  const hidesTests = !showTests && production.some(node => node.status !== 'context');
  const candidates = hidesTests ? production : diagram.nodes;
  const candidateIds = new Set(candidates.map(node => node.id));
  const related = diagram.edges.filter(edge => candidateIds.has(edge.from) && candidateIds.has(edge.to));
  const edges = showAllRelations ? related : selectKeyRelations(related);
  const shown = new Set(edges);
  const connected = new Set(related.flatMap(edge => [edge.from, edge.to]));
  const changesAnything = candidates.some(node => node.status !== 'context');
  return {
    nodes: candidates.filter(node => node.status !== 'context' || !changesAnything || connected.has(node.id)),
    edges,
    impliedEdges: related.filter(edge => !shown.has(edge)),
    hiddenTests: diagram.nodes.length - candidates.length,
  };
}
