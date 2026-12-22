import { useEffect, useState } from 'react';
import type { ClassDiagram } from '../api';
import { layoutClassDiagram } from '../lib/diagramLayout';
import type { CardGrouping, ClassDiagramLayout } from '../lib/diagramLayout';
import type { VisibleDiagram } from '../lib/diagramRelations';

export interface DiagramArrangement {
  diagram: ClassDiagram;
  visible: VisibleDiagram;
  layout: ClassDiagramLayout;
}

export function useDiagramArrangement(
  diagram: ClassDiagram | null,
  visible: VisibleDiagram | null,
  grouping: CardGrouping,
  expandedIds: ReadonlySet<string>,
  foldedGroupIds: ReadonlySet<string>,
): { arranged: DiagramArrangement | null; error: string } {
  const [arrangement, setArrangement] = useState<DiagramArrangement | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    if (!diagram || !visible) {
      setArrangement(null);
      return;
    }
    let current = true;
    layoutClassDiagram(visible, { grouping, expandedIds, foldedGroupIds }).then(
      layout => {
        if (current) setArrangement({ diagram, visible, layout });
      },
      reason => {
        if (current) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [diagram, expandedIds, foldedGroupIds, grouping, visible]);
  return { arranged: visible && arrangement?.diagram === diagram ? arrangement : null, error };
}
