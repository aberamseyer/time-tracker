import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrate, openDb } from '../src/db.js';

test('migrations create all tables (no segment)', () => {
  const db = openDb(':memory:');
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => (r as { name: string }).name);
  for (const t of ['user','client','task','tag','session','session_tag','settings']) {
    assert.ok(names.includes(t), `missing table ${t}`);
  }
  assert.ok(!names.includes('segment'), 'segment table should be gone');
});

test('settings row seeded with defaults', () => {
  const db = openDb(':memory:');
  const s = db.prepare('SELECT * FROM settings WHERE user_id = 1').get() as { rounding_minutes: number };
  assert.equal(s.rounding_minutes, 0);
});

test('only one active session allowed per user', () => {
  const db = openDb(':memory:');
  const ins = db.prepare('INSERT INTO session (created_at, start_utc, end_utc, user_id) VALUES (?, ?, NULL, ?)');
  ins.run(1, 1, 1);
  assert.throws(() => ins.run(2, 2, 1));
  // Different user can have active session
  ins.run(3, 3, 2);
});
test('migrate adds client.po_number to an existing database and is repeatable', () => {
  const db = openDb(':memory:');
  db.exec('ALTER TABLE client DROP COLUMN po_number');
  db.prepare("INSERT INTO client (name, user_id) VALUES ('Acme', 1)").run();
  migrate(db);
  migrate(db);
  const c = db.prepare('SELECT name, po_number FROM client').get();
  assert.deepEqual({ ...(c as object) }, { name: 'Acme', po_number: '' });
});
