const key = 'everbrush.skill-map.seen.v1';
type Snapshot = { known: string[]; unread: string[] };
let fallback: Snapshot | undefined;

function readSnapshot(): Snapshot | undefined {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Array.isArray(stored?.known) && Array.isArray(stored?.unread)) return stored;
  } catch { /* Storage may be unavailable in a private window. */ }
  return fallback;
}

function save(snapshot: Snapshot) {
  fallback = snapshot;
  try { localStorage.setItem(key, JSON.stringify(snapshot)); } catch { /* Keep session state. */ }
}

export function syncDiscoveries(ids: string[], partial: boolean) {
  const previous = readSnapshot();
  const known = new Set(previous?.known ?? ids);
  const added = ids.filter(id => !known.has(id));
  const unread = new Set([...previous?.unread ?? [], ...added]);
  const current = new Set(ids);
  if (!partial) for (const id of unread) if (!current.has(id)) unread.delete(id);
  save({known: partial ? [...new Set([...known, ...ids])] : ids, unread: [...unread]});
  return { added, unread };
}

export function markSkillRead(id: string) {
  const previous = readSnapshot();
  const unread = new Set(previous?.unread);
  unread.delete(id);
  if (previous) save({...previous, unread: [...unread]});
  return unread;
}
