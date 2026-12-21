import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { applicationDatabase } from './helpers/postgres-fixture.mjs';

// La imitación de net.http_get devuelve siempre 1: justo el caso del contador que volvió atrás.
async function withStoredProbe() {
  const db = await applicationDatabase();
  await db.exec(`insert into vault.decrypted_secrets values ('propio-operations-token','solo-prueba');
    insert into public.operation_http_requests(request_id,queued_at,processed) values (1, now() - interval '3 days', true);`);
  return db;
}
const probes = async db => (await db.query(`select request_id::int as id, processed,
  queued_at > now() - interval '1 minute' as recent from public.operation_http_requests`)).rows;

test('sonda del monitor: un número de envío repetido se reemplaza y la sonda sale igual', async () => {
  const db = await withStoredProbe();
  try {
    assert.equal((await db.query('select public.queue_operation_probe()::int as id')).rows[0].id, 1);
    assert.deepEqual(await probes(db), [{ id: 1, processed: false, recent: true }]);
  } finally { await db.close(); }
});

test('sonda del monitor: el archivo SQL termina en LISTO, se puede correr dos veces y no abre permisos', async () => {
  const db = await withStoredProbe();
  try {
    const sql = await fs.readFile(new URL('../supabase/migrations/20261221200000_monitor_probe_id_reuse.sql', import.meta.url), 'utf8');
    for (let run = 0; run < 2; run++) assert.equal((await db.exec(sql)).at(-1).rows[0].resultado, 'LISTO');
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select public.queue_operation_probe()'), /permission denied/);
  } finally { await db.close(); }
});
