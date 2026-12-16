import { timingSafeEqual } from 'node:crypto';
import { put, list, get, del } from '@vercel/blob';
import { encryptRecoveryBundle } from '../lib/recovery-crypto.js';
import { runRecoveryBackup, manifestPath, legacyPath } from '../lib/recovery-run.js';
import { cleanDiagnostic } from '../lib/diagnostic-redaction.js';

// The nightly backup is started by several cron entries (vercel.json) so that a
// run which runs out of time is continued by the next one on the same UTC day.
// The last of them must finish the day or the failure is recorded.
const LAST_BACKUP_HOUR_UTC = 10;
// Free Blob storage is 1 GB; past it the store is blocked for a month. Raise this
// (BACKUP_STORAGE_LIMIT_MB) only together with the Blob plan.
const STORAGE_LIMIT_BYTES = (Number(process.env.BACKUP_STORAGE_LIMIT_MB) || 800) * 1024 * 1024;

const blobStore = {
  async list(prefix) {
    const found = [];
    let cursor;
    for (let pages = 0; pages < 20; pages++) {
      const page = await list({ prefix, limit: 1000, cursor });
      found.push(...page.blobs);
      if (!page.hasMore) return found;
      cursor = page.cursor;
    }
    throw new Error('BACKUP_RETENTION_REVIEW_REQUIRED');
  },
  async write(pathname, text) {
    try {
      await put(pathname, text, { access: 'private', addRandomSuffix: false, allowOverwrite: false, contentType: 'application/json' });
      return 'saved';
    } catch (error) {
      // A simultaneous run may have committed the immutable file.
      const existing = await get(pathname, { access: 'private' });
      if (!existing || existing.statusCode !== 200) throw error;
      await existing.stream.cancel();
      return 'exists';
    }
  },
  async remove(urls) { if (urls.length) await del(urls); },
};

function authorized(req) {
  const expected = process.env.CRON_SECRET;
  const supplied = String(req.headers?.authorization || '').replace(/^Bearer /, '');
  if (!expected || !supplied) return false;
  const a = Buffer.from(expected), b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function rpc(name, body = {}, { timeout = 45000 } = {}) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const response = await fetch(`${process.env.SUPABASE_URL}/rest/v1/rpc/${name}`, {
    method: 'POST', signal: AbortSignal.timeout(timeout),
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    // Only the SQLSTATE/PostgREST code is kept: the error text can echo row values.
    let code = '';
    try { const found = JSON.parse(await response.text())?.code; if (/^[A-Za-z0-9]{3,10}$/.test(found)) code = ` code_${found}`; } catch {}
    throw new Error(`OPERATIONS_DATABASE_UNAVAILABLE ${name} http_${response.status}${code}`);
  }
  // PostgREST returns 204 for a void SQL function such as record_operation.
  // A successful empty response must not flip the committed status to failure.
  const bodyText = await response.text();
  return bodyText ? JSON.parse(bodyText) : null;
}

function failureReason(step, error) {
  const name = String(error?.name || 'Error').replace(/\W/g, '').slice(0, 40);
  const message = cleanDiagnostic(String(error?.message || ''), 160).replace(/\s+/g, ' ').trim();
  return `${step}: ${name}${message ? ` ${message}` : ''}`;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'METHOD_NOT_ALLOWED' });
  if (!authorized(req)) return res.status(401).json({ error: 'NOT_AUTHORIZED' });
  const mode = req.query?.mode || 'backup';
  if (!['monitor', 'backup', 'download'].includes(mode)) return res.status(400).json({ error: 'MODE_INVALID' });
  let step = 'start';
  try {
    if (mode === 'download') {
      const date = String(req.query?.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'DATE_INVALID' });
      const part = req.query?.part === undefined ? null : String(req.query.part);
      if (part !== null && !/^\d{4}_[0-9a-f-]{36}_\d+_\d+\.json$/.test(part)) return res.status(400).json({ error: 'PART_INVALID' });
      // A day is its manifest plus its parts (download each part by name); a day
      // saved before the parts existed is the single file.
      const wanted = part ? [`recovery/${date}/${part}`] : [manifestPath(date), legacyPath(date)];
      let file = null;
      for (const pathname of wanted) {
        file = await get(pathname, { access: 'private' });
        if (file?.statusCode === 200) break;
        file = null;
      }
      if (!file) return res.status(404).json({ error: 'BACKUP_NOT_FOUND' });
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="propio-recovery-${date}${part ? `-${part}` : ''}.encrypted.json"`);
      const reader = file.stream.getReader();
      for (;;) { const { value, done } = await reader.read(); if (done) break; res.write(value); }
      return res.end();
    }
    if (mode === 'monitor') {
      step = 'readiness';
      const readiness = await rpc('production_readiness');
      step = 'app';
      const app = await fetch('https://propio-shift-tracker.vercel.app/app', { signal: AbortSignal.timeout(15000) });
      const ok = readiness?.ok === true && app.ok
        && app.headers.has('content-security-policy') && app.headers.has('strict-transport-security');
      step = 'record';
      await rpc('record_operation', { p_kind: 'monitor', p_ok: ok });
      return res.status(ok ? 200 : 503).json({ ok });
    }
    step = 'config';
    if (!process.env.BACKUP_PUBLIC_KEY || !process.env.BLOB_STORE_ID) throw new Error('BACKUP_NOT_CONFIGURED');
    const startedAt = new Date();
    const day = startedAt.toISOString().slice(0, 10);
    const finalRun = startedAt.getUTCHours() >= LAST_BACKUP_HOUR_UTC;
    const result = await runRecoveryBackup({
      rpc, store: blobStore, publicKey: process.env.BACKUP_PUBLIC_KEY, day, finalRun,
      onStep: name => { step = name; }, storageLimit: STORAGE_LIMIT_BYTES,
    });
    if (result.status === 'partial') {
      console.log(`operations: backup continues (parts ${result.parts}, accounts ${result.accounts ?? '-'}, calls ${result.calls ?? '-'}${result.lostRace ? ', another run is saving the same part' : ''})`);
      // Not a failure: the next cron entry of the day carries on. Only the last one has to finish.
      if (finalRun) throw new Error('BACKUP_INCOMPLETE');
      return res.status(202).json({ ok: true, partial: true, date: day, parts: result.parts });
    }
    if (!result.existing) {
      const { stats } = result;
      console.log(`operations: backup saved (parts ${result.parts}, accounts ${result.accounts}, calls ${result.calls}, pages ${stats.pages}, ${stats.ms} ms of this run, left out ${stats.leftOut} rows of deleted accounts)`);
    }
    step = 'record';
    await rpc('record_operation', { p_kind: 'backup', p_ok: true });
    return res.status(200).json({ ok: true, date: day });
  } catch (error) {
    const reason = failureReason(step, error);
    if (mode !== 'download') {
      try { await rpc('record_operation', { p_kind: mode, p_ok: false }, { timeout: 10000 }); } catch {}
    }
    console.error(`operations: ${mode} failed (${reason})`);
    return res.status(503).json({ error: 'OPERATIONS_UNAVAILABLE', reason });
  }
}
