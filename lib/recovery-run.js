// The nightly external backup. A day is saved as several encrypted parts (each a
// complete pst-backup-v1 bundle for a group of accounts) plus a manifest that is
// written last: a day counts only when its manifest exists. A run that runs out
// of time keeps the parts it saved and the next run of the same UTC day
// continues after them. Before this, a day was the single file recovery/DAY.json,
// which is still read as a finished day.
import { encryptRecoveryBundle } from './recovery-crypto.js';
import { exportRecoveryParts } from './recovery-export.js';

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const PART = new RegExp(`^recovery/(\\d{4}-\\d{2}-\\d{2})/(\\d{4})_(${UUID})_(\\d+)_(\\d+)\\.json$`);
const DAY = /^recovery\/(\d{4}-\d{2}-\d{2})(?:\.json|\/)/;

export const manifestPath = day => `recovery/${day}/manifest.json`;
export const legacyPath = day => `recovery/${day}.json`;
export const partPath = (day, index, last, accounts, calls) =>
  `recovery/${day}/${String(index).padStart(4, '0')}_${last}_${accounts}_${calls}.json`;
export const parsePart = pathname => {
  const found = PART.exec(pathname);
  return found && { day: found[1], index: Number(found[2]), last: found[3], accounts: Number(found[4]), calls: Number(found[5]) };
};

class LostRace extends Error {}

// store: { list(prefix) -> [{pathname, url, size}], write(pathname, text) ->
// 'saved' | 'exists', remove(urls) }. The real one wraps Vercel Blob; the tests
// use memory.
export async function runRecoveryBackup({
  rpc, store, publicKey, day, finalRun = false, onStep = () => {}, now = Date.now,
  retentionDays = 31, storageLimit = 800 * 1024 * 1024, partMax = 32 * 1024 * 1024,
  maxBlobs = 10000, exportOptions = {},
}) {
  onStep('list');
  const blobs = await store.list('recovery/');
  if (blobs.length > maxBlobs) throw new Error('BACKUP_RETENTION_REVIEW_REQUIRED');
  const mine = blobs.filter(blob => blob.pathname === legacyPath(day) || blob.pathname.startsWith(`recovery/${day}/`));

  async function cleanup() {
    onStep('cleanup');
    // The last `retentionDays` nights stay, today included.
    const cutoff = new Date(Date.parse(`${day}T00:00:00Z`) - (retentionDays - 1) * 86400000).toISOString().slice(0, 10);
    const stale = blobs.filter(blob => (DAY.exec(blob.pathname)?.[1] ?? cutoff) < cutoff);
    for (let from = 0; from < stale.length; from += 100) await store.remove(stale.slice(from, from + 100).map(blob => blob.url));
    return stale.length;
  }

  if (mine.some(blob => blob.pathname === manifestPath(day) || blob.pathname === legacyPath(day))) {
    const removed = await cleanup();
    return { status: 'done', day, existing: true, removed };
  }

  const parts = mine.map(blob => ({ pathname: blob.pathname, size: blob.size, ...parsePart(blob.pathname) }))
    .filter(part => part.index).sort((a, b) => a.index - b.index);
  parts.forEach((part, position) => { if (part.index !== position + 1) throw new Error('BACKUP_PARTS_GAP'); });
  let used = blobs.reduce((total, blob) => total + blob.size, 0);
  let after = parts.at(-1)?.last ?? null;
  const saved = [...parts];

  let result;
  try {
    onStep('export');
    result = await exportRecoveryParts(rpc, async (bundle, meta) => {
      onStep('encrypt');
      const text = JSON.stringify(encryptRecoveryBundle(bundle, publicKey));
      const bytes = Buffer.byteLength(text);
      if (bytes > partMax) throw new Error('BACKUP_PART_TOO_LARGE');
      // Past the free storage of the Blob store it is blocked for a month, which
      // would take every later backup with it: stop here and say so.
      if (used + bytes > storageLimit) throw new Error('BACKUP_STORAGE_FULL');
      onStep('save');
      const pathname = partPath(day, saved.length + 1, meta.last, meta.accounts, meta.calls);
      if (await store.write(pathname, text) === 'exists') throw new LostRace();
      used += bytes;
      saved.push({ pathname, size: bytes, index: saved.length + 1, last: meta.last, accounts: meta.accounts, calls: meta.calls });
      onStep('export');
    }, { ...exportOptions, after, now });
  } catch (error) {
    // A simultaneous run saved the same part: it carries on, this one stops.
    if (error instanceof LostRace) return { status: 'partial', day, parts: saved.length, lostRace: true };
    throw error;
  }

  const total = key => saved.reduce((sum, part) => sum + part[key], 0);
  if (!result.complete) return { status: 'partial', day, parts: saved.length, accounts: total('accounts'), calls: total('calls'), stats: result.stats };

  onStep('manifest');
  await store.write(manifestPath(day), JSON.stringify({
    format: 'pst-backup-manifest-v1', day, complete: true, created_at: new Date(now()).toISOString(),
    accounts: total('accounts'), calls: total('calls'),
    parts: saved.map(part => ({ pathname: part.pathname, size: part.size })),
  }));
  const removed = await cleanup();
  return { status: 'done', day, parts: saved.length, accounts: total('accounts'), calls: total('calls'), removed, stats: result.stats };
}
