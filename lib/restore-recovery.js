const tables = [
  ['auth_users','auth','users'], ['auth_identities','auth','identities'],
  ['profiles','public','profiles'], ['user_data','public','user_data'],
  ['calls','public','calls'], ['event_months','public','event_months'],
  ['daily_backups','public','daily_backups'],
];
// A backup made before event_months existed has no such list: it counts as empty.
const OPTIONAL = new Set(['event_months']);
const quote = name => '"'+name.replaceAll('"','""')+'"';
// Tables that are inserted many rows per statement. A month row can be large, so
// its statements are also cut by size.
const BATCHED = { calls: { rows: 500, bytes: Infinity }, event_months: { rows: 100, bytes: 8*1024*1024 } };
function* batches(rows, { rows: maxRows, bytes: maxBytes }) {
  let chunk = [], size = 0;
  for (const row of rows) {
    const bytes = maxBytes === Infinity ? 0 : JSON.stringify(row).length;
    if (chunk.length && (chunk.length >= maxRows || size + bytes > maxBytes)) { yield chunk; chunk = []; size = 0; }
    chunk.push(row); size += bytes;
  }
  if (chunk.length) yield chunk;
}

// Restore only into an empty, migrated recovery database. Credentials and
// target selection belong to the operator; this never connects to production.
export async function restoreRecoveryBundle(db,bundle) { return restoreRecoveryParts(db,[bundle]); }

// A nightly backup is several bundles, each holding complete accounts. They are
// restored one after the other in ONE transaction: all of them or nothing.
// `parts` may be an array or an (async) iterable, so a large backup never has to
// be in memory at once.
export async function restoreRecoveryParts(db,parts) {
  await db.query('begin');
  try {
    await db.query('lock table auth.users, public.user_data in exclusive mode');
    const occupied = await db.query('select exists(select 1 from auth.users) or exists(select 1 from public.user_data) as occupied');
    if (occupied.rows[0].occupied) throw new Error('RECOVERY_TARGET_NOT_EMPTY');
    const metadata = {};
    const expected = Object.fromEntries(tables.map(([key])=>[key,0]));
    let seen = 0;
    for await (const bundle of parts) {
      if (bundle?.format !== 'pst-backup-v1' || !bundle.schema_manifest
          || tables.some(([key])=>!Array.isArray(bundle[key]) && !(OPTIONAL.has(key) && bundle[key]===undefined))) throw new Error('BACKUP_INVALID');
      seen++;
      for (const [key,schema,table] of tables) {
        metadata[key] ??= (await db.query(`select column_name,data_type,is_generated,identity_generation from information_schema.columns
          where table_schema=$1 and table_name=$2`,[schema,table])).rows;
        const columns = metadata[key].filter(c=>c.is_generated==='NEVER' && c.identity_generation!=='ALWAYS');
        const target = `${quote(schema)}.${quote(table)}`;
        const conflictKey = table==='profiles'||table==='user_data' ? 'user_id' : null;
        const rows = bundle[key] ?? [];
        for (const row of rows) {
          if(Object.keys(row).some(name=>!metadata[key].some(c=>c.column_name===name))) throw new Error('RECOVERY_SCHEMA_MISMATCH');
        }
        if (BATCHED[key]) {
          // The bulk of a backup: many rows per statement instead of one each.
          for (const chunk of batches(rows,BATCHED[key])) {
            const included = columns.filter(c=>Object.hasOwn(chunk[0],c.column_name));
            if (!included.length) throw new Error('BACKUP_ROW_INVALID');
            const names = included.map(c=>quote(c.column_name)).join(',');
            await db.query(`insert into ${target} (${names}) select ${names} from jsonb_populate_recordset(null::${target}, $1::jsonb)`,[JSON.stringify(chunk)]);
          }
        } else {
          for (const row of rows) {
            const included = columns.filter(c=>Object.hasOwn(row,c.column_name));
            if (!included.length) throw new Error('BACKUP_ROW_INVALID');
            const names = included.map(c=>quote(c.column_name));
            const values = included.map(c=>c.data_type==='jsonb'||c.data_type==='json' ? JSON.stringify(row[c.column_name]) : row[c.column_name]);
            const update = conflictKey ? ` on conflict (${quote(conflictKey)}) do update set `+
              names.filter(n=>n!==quote(conflictKey)).map(n=>`${n}=excluded.${n}`).join(',') : '';
            await db.query(`insert into ${target} (${names.join(',')})
              values (${values.map((_,i)=>'$'+(i+1)).join(',')})${update}`,values);
          }
        }
        expected[key] += rows.length;
        if (key==='auth_users' && rows.length) {
          // Creating an account makes its profile and data row with a name taken
          // from its e-mail. What the backup holds replaces them: otherwise two
          // accounts whose real names were swapped by that rule collide, and an
          // account that had wiped its data would get an empty row it never had.
          const ids = rows.map(row=>row.id);
          await db.query('delete from public.profiles where user_id = any($1::uuid[])',[ids]);
          await db.query('delete from public.user_data where user_id = any($1::uuid[])',[ids]);
        }
      }
    }
    if (!seen) throw new Error('BACKUP_INVALID');
    const counts = {};
    for (const [key,schema,table] of tables) {
      const result=await db.query(`select count(*)::integer as count from ${quote(schema)}.${quote(table)}`);
      counts[key]=result.rows[0].count;
      if(counts[key]!==expected[key]) throw new Error('RECOVERY_ROW_COUNT_MISMATCH');
    }
    // Nightly bundles carry no daily copies. Without a first one the recovered
    // project fails backup_coverage and restore_user_backup has nothing to use.
    if (!expected.daily_backups) await db.query('select public.create_daily_backup()');
    await db.query('commit');
    return counts;
  } catch(error) { await db.query('rollback'); throw error; }
}
