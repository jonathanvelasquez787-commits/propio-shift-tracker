// Builds the same bundle as the SQL function export_recovery_bundle, but from
// bounded pages so no single database call has to carry the whole backup.
// Children are read before their parents (auth.users last): a user created
// during the run can never appear without its parent row, and rows of a user
// deleted during the run are left out, as that account no longer exists.
const DATA_PARTS = ['daily_backups', 'calls', 'user_data', 'profiles', 'auth_identities', 'auth_users'];
const CHILD_PARTS = ['auth_identities', 'profiles', 'user_data', 'calls', 'daily_backups'];
const SCHEMA_PARTS = ['columns', 'auth_columns', 'policies', 'indexes', 'functions', 'jobs'];

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function attempt(label, work, { retries, wait }) {
  for (let tries = 0; ; tries++) {
    try { return await work(); }
    catch (error) {
      if (tries >= retries) {
        const failed = new Error(`${String(error?.message || '')} ${label}`.trim());
        failed.name = error?.name || 'Error';
        throw failed;
      }
      await wait(1000);
    }
  }
}

export async function exportRecoveryBundle(rpc, { budget = 250000, maxPages = 5000, retries = 1, wait = pause } = {}) {
  const startedAt = Date.now();
  const tables = {};
  let pages = 0;
  for (const part of DATA_PARTS) {
    const rows = [];
    let after = null;
    for (let page = 1; ; page++) {
      if (page > maxPages) throw new Error(`EXPORT_TOO_MANY_PAGES ${part}`);
      const result = await attempt(`${part}#${page}`,
        () => rpc('export_recovery_page', { p_part: part, p_after: after, p_budget: budget }), { retries, wait });
      pages++;
      if (!Array.isArray(result?.rows)) throw new Error(`EXPORT_PAGE_INVALID ${part}#${page}`);
      for (const row of result.rows) rows.push(row);
      if (!result.next) break;
      if (JSON.stringify(result.next) === JSON.stringify(after)) throw new Error(`EXPORT_CURSOR_STUCK ${part}#${page}`);
      after = result.next;
    }
    tables[part] = rows;
  }
  const manifest = {};
  await Promise.all(SCHEMA_PARTS.map(async part => {
    manifest[part] = await attempt(`schema_${part}`,
      () => rpc('export_recovery_schema', { p_part: part }), { retries, wait });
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
    user_data: tables.user_data, calls: tables.calls, daily_backups: tables.daily_backups,
    schema_manifest: {
      columns: manifest.columns, auth_columns: manifest.auth_columns, policies: manifest.policies,
      indexes: manifest.indexes, functions: manifest.functions, jobs: manifest.jobs,
    },
  };
  return { bundle, stats: { pages, orphans, ms: Date.now() - startedAt } };
}
