// Reads the external backup from bounded database pages, one group of accounts
// at a time, so neither a database call nor the server memory has to hold all of
// it. Every group becomes a complete pst-backup-v1 bundle for its accounts and is
// handed to save() before the next group is read.
// daily_backups stays empty: each of its rows is a full copy of an account, so
// including them stored every call about 31 times. The history of the external
// backup is the nightly files themselves.
// event_months (one row per account and month of shifts and pauses) is read the
// same way as the calls and travels in the bundle of its account. The database
// must already have that table (supabase/migrations/20261217210000_event_months.sql):
// without it export_recovery_page refuses the part and the backup fails visibly.
const SCHEMA_PARTS = ['columns', 'auth_columns', 'policies', 'indexes', 'functions', 'jobs'];

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// The id right below this one: a page that starts after it includes this account.
export function previousId(id) {
  const value = BigInt('0x' + id.replaceAll('-', ''));
  const hex = (value ? value - 1n : 0n).toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Each account is consistent on its own: every save of calls also changes
// user_data.updated_at. The calls are read first and user_data after them, so an
// account that saved during the run shows a recent updated_at and is read again
// until nothing moves between two reads. Accounts do not depend on each other, so
// a save by one person never forces the others to be read again. The accounts
// are read last: one that was deleted meanwhile is left out with its rows.
//
// Accounts are taken in id order starting after `after` (null = from the first).
// When softMs has passed no new group is started and complete is false; the
// caller continues later from the last id it was given. deadlineMs is the hard
// limit for every database call, so a failure can still be recorded in time.
export async function exportRecoveryParts(rpc, save, {
  after = null, budget = 1000000, maxPages = 50000, retries = 1, passes = 3, wait = pause,
  softMs = 200000, deadlineMs = 270000, callTimeoutMs = 15000, now = Date.now,
  partCalls = 50000, partAccounts = 50, recentMs = 300000, partMonthBytes = 16 * 1024 * 1024,
} = {}) {
  const startedAt = now(), wallStart = Date.now();
  const left = () => startedAt + deadlineMs - now();
  const spent = () => now() - startedAt;
  const stats = { pages: 0, leftOut: 0, reread: 0, groups: 0, accounts: 0, calls: 0, months: 0 };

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

  async function* rows(part, from = null) {
    let cursor = from;
    for (let page = 1; ; page++) {
      if (page > maxPages) throw new Error(`EXPORT_TOO_MANY_PAGES ${part}`);
      const result = await call(`${part}#${page}`, 'export_recovery_page', { p_part: part, p_after: cursor, p_budget: budget });
      stats.pages++;
      if (!Array.isArray(result?.rows)) throw new Error(`EXPORT_PAGE_INVALID ${part}#${page}`);
      yield* result.rows;
      if (!result.next) return;
      if (JSON.stringify(result.next) === JSON.stringify(cursor)) throw new Error(`EXPORT_CURSOR_STUCK ${part}#${page}`);
      cursor = result.next;
    }
  }

  // Rows of a table that is ordered by account, for the accounts in (from, last].
  async function range(part, from, last, key = 'user_id') {
    const found = [];
    for await (const row of rows(part, from === null ? null : [from])) {
      if (row[key] > last) break;
      found.push(row);
    }
    return found;
  }

  // All rows of one account in a table ordered by (account, second key): calls
  // and event_months.
  async function accountRows(part, id) {
    const found = [];
    for await (const row of rows(part, [previousId(id), ''])) {
      if (row.user_id > id) break;
      if (row.user_id === id) found.push(row);
    }
    return found;
  }

  // One pass over such a table, handing out the rows account by account.
  function accountStream(part, firstId) {
    const source = rows(part, [previousId(firstId), '']);
    let head = null;
    return async id => {
      const found = [];
      for (;;) {
        if (!head) {
          const next = await source.next();
          if (next.done) return found;
          head = next.value;
        }
        if (head.user_id > id) return found;
        if (head.user_id === id) found.push(head);
        else stats.leftOut++; // the account is not in the list of this run
        head = null;
      }
    };
  }

  async function settle(account, row) {
    const quiet = row ? Date.parse(row.updated_at) < wallStart - recentMs : !account.calls.length && !account.months.length;
    if (quiet) { account.data = row; return; }
    stats.reread++;
    for (let pass = 1; ; pass++) {
      // A save of calls or of months always moves user_data.updated_at too.
      const calls = await accountRows('calls', account.id);
      const months = await accountRows('event_months', account.id);
      const again = (await range('user_data', previousId(account.id), account.id)).find(item => item.user_id === account.id);
      if (again?.updated_at === row?.updated_at) { account.calls = calls; account.months = months; account.data = again; return; }
      if (pass >= passes) throw new Error('EXPORT_DATA_CHANGING');
      row = again;
      await wait(2000);
    }
  }

  const ids = [];
  for await (const user of rows('auth_users')) ids.push(user.id);
  // An empty list means something is wrong with the database, not a backup.
  if (!ids.length) throw new Error('EXPORT_NO_ACCOUNTS');
  const pending = after ? ids.filter(id => id > after) : ids;
  if (!pending.length) return { complete: true, stats: { ...stats, ms: spent() } };

  const identities = new Map();
  for await (const identity of rows('auth_identities')) {
    if (!identities.has(identity.user_id)) identities.set(identity.user_id, []);
    identities.get(identity.user_id).push(identity);
  }
  const manifest = {};
  await Promise.all(SCHEMA_PARTS.map(async part => {
    manifest[part] = await call(`schema_${part}`, 'export_recovery_schema', { p_part: part });
  }));

  const takeCalls = accountStream('calls', pending[0]);
  const takeMonths = accountStream('event_months', pending[0]);
  let index = 0, done = after;
  while (index < pending.length) {
    const group = [];
    let count = 0, monthBytes = 0;
    // A part also stops growing when its months are big, so years of shifts of
    // many accounts never make one part larger than the limit of a saved file.
    while (index < pending.length && group.length < partAccounts && count < partCalls && monthBytes < partMonthBytes) {
      if (group.length && spent() >= softMs) break;
      const id = pending[index++];
      const calls = await takeCalls(id);
      const months = await takeMonths(id);
      count += calls.length;
      for (const row of months) monthBytes += JSON.stringify(row).length;
      group.push({ id, calls, months });
    }
    const last = group.at(-1).id;
    const data = new Map((await range('user_data', done, last)).map(row => [row.user_id, row]));
    for (const account of group) await settle(account, data.get(account.id));
    const profiles = await range('profiles', done, last);
    const users = new Map((await range('auth_users', done, last, 'id')).map(row => [row.id, row]));
    const kept = group.filter(account => users.has(account.id));
    const keptIds = new Set(kept.map(account => account.id));
    stats.leftOut += group.length - kept.length;
    const bundle = {
      format: 'pst-backup-v1', created_at: new Date().toISOString(), schema_version: 2,
      auth_users: kept.map(account => users.get(account.id)),
      auth_identities: kept.flatMap(account => identities.get(account.id) || []),
      profiles: profiles.filter(row => keptIds.has(row.user_id)),
      user_data: kept.map(account => account.data).filter(Boolean),
      calls: kept.flatMap(account => account.calls),
      event_months: kept.flatMap(account => account.months),
      daily_backups: [], schema_manifest: manifest,
    };
    await save(bundle, { last, accounts: bundle.auth_users.length, calls: bundle.calls.length });
    stats.groups++; stats.accounts += bundle.auth_users.length; stats.calls += bundle.calls.length;
    stats.months += bundle.event_months.length;
    done = last;
    if (index < pending.length && spent() >= softMs) return { complete: false, stats: { ...stats, ms: spent() } };
  }
  return { complete: true, stats: { ...stats, ms: spent() } };
}
