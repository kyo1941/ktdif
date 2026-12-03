import { diffstatPips } from '../lib/diff';

interface DiffstatProps {
  additions: number | null | undefined;
  deletions: number | null | undefined;
  showPips?: boolean;
}

export function Diffstat({ additions, deletions, showPips = true }: DiffstatProps) {
  if (additions === null && deletions === null) {
    return <span className="commit-meta">BIN</span>;
  }
  const add = additions ?? 0;
  const del = deletions ?? 0;
  return (
    <>
      <span className="stat-add">+{add}</span>
      <span className="stat-del">-{del}</span>
      {showPips && (
        <span className="stat-pips" aria-hidden="true">
          {diffstatPips(add, del).map((kind, idx) => (
            <span key={idx} className={kind === 'neutral' ? 'stat-pip' : `stat-pip ${kind}`} />
          ))}
        </span>
      )}
    </>
  );
}
