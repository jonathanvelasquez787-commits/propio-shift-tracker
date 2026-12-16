// Builds the bundle of the SQL function export_recovery_bundle from bounded
// pages, so no single database call has to carry the whole backup. The one
// difference is daily_backups, which is not read and stays empty: each of its
// rows is a full copy of an account, so including them stored every call about
// 31 times. The history of the external backup is the nightly files themselves.
// Children are read before their parents (auth.users last): a user created
// during the run can never appear without its parent row, and rows of a user
// deleted during the run are left out, as that account no longer exists.
const DATA_PARTS = ['calls', 'user_data', 'profiles', 'auth_identities', 'auth_users'];
const CHILD_PARTS = ['auth_identities', 'profiles', 'user_data', 'calls'];
const SCHEMA_PARTS = ['columns', 'auth_columns', 'policies', 'indexes', 'functions', 'jobs'];

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// The pages are separate database calls. The stamp taken before and after them
// must match; otherwise someone saved in between and the read is done again, so
// a mixed copy is never kept. Every call gets only the time that is left, which
// lets the caller record a failure before the platform stops it.
export async function exportRecoveryBundle(rpc, {
  budget = 1000000, maxPages = 5000, retries = 1, passes = 3, wait = pause,
  deadlineMs = 40000, callTimeoutMs = 15000, now = Date.now,
} = {}) {
  const startedAt = now();
  const left = () => startedAt + deadlineMs - now();
  let pages = 0;

  async function call(label, name, body) {
    for (let tries = 0; ; tries++) {
      if (left() <= 0) throw new Error(`EXPORT_DEADLINE ${label}`);
      try { return await rpc(name, body, { timeout: Math.min(callTimeoutMs, left()) }); }
      catch (error) {
        if (tries >= retries || left() <= 2000) {
          const failed = new Error(`${String(error?.message || '')} ${label}`.trim());
          failed.name = error?.name || 'Error';
          throw failed;
        }
        await wait(1000);
      }
    }
  }

  async function stamp() {
    const value = await call('stamp', 'export_recovery_stamp', {});
    if (!DATA_PARTS.every(part => typeof value?.[part] === 'string')) throw new Error('EXPORT_STAMP_INVALID');
    return DATA_PARTS.map(part => value[part]).join('|');
  }

  async function readTables() {
    const tables = {};
    for (const part of DATA_PARTS) {
      const rows = [];
      let after = null;
      for (let page = 1; ; page++) {
        if (page > maxPages) throw new Error(`EXPORT_TOO_MANY_PAGES ${part}`);
        const result = await call(`${part}#${page}`, 'export_recovery_page', { p_part: part, p_after: after, p_budget: budget });
        pages++;
        if (!Array.isArray(result?.rows)) throw new Error(`EXPORT_PAGE_INVALID ${part}#${page}`);
        for (const row of result.rows) rows.push(row);
        if (!result.next) break;
        if (JSON.stringify(result.next) === JSON.stringify(after)) throw new Error(`EXPORT_CURSOR_STUCK ${part}#${page}`);
        after = result.next;
      }
      tables[part] = rows;
    }
    return tables;
  }

  let tables, pass = 1;
  for (; ; pass++) {
    const before = await stamp();
    tables = await readTables();
    if (before === await stamp()) break;
    if (pass >= passes) throw new Error('EXPORT_DATA_CHANGING');
    await wait(2000);
  }

  const manifest = {};
  await Promise.all(SCHEMA_PARTS.map(async part => {
    manifest[part] = await call(`schema_${part}`, 'export_recovery_schema', { p_part: part });
    pages++;
  }));

  const users = new Set(tables.auth_users.map(row => row.id));
  let orphans = 0;
  if (!users.size && CHILD_PARTS.some(part => tables[part].length)) throw new Error('EXPORT_INCONSISTENT');
  for (const part of CHILD_PARTS) {
    const kept = tables[part].filter(row => users.has(row.user_id));
    orphans += tables[part].length - kept.length;
    tables[part] = kept;
  }
  const bundle = {
    format: 'pst-backup-v1', created_at: new Date().toISOString(), schema_version: 2,
    auth_users: tables.auth_users, auth_identities: tables.auth_identities, profiles: tables.profiles,
    user_data: tables.user_data, calls: tables.calls, daily_backups: [],
    schema_manifest: {
      columns: manifest.columns, auth_columns: manifest.auth_columns, policies: manifest.policies,
      indexes: manifest.indexes, functions: manifest.functions, jobs: manifest.jobs,
    },
  };
  return { bundle, stats: { pages, passes: pass, orphans, ms: now() - startedAt } };
}
