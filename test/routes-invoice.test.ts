import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, login } from './helpers.js';
import { createSession } from '../src/sessions.js';

const UID = 1;

test('invoice form requires a client', async () => {
  const { app, db } = makeApp();
  const agent = request.agent(app);
  await login(agent, db);
  const res = await agent.get('/partials/invoice-form');
  assert.match(res.text, /Select a client/i);
});

test('POST /invoice renders invoice and bumps counter', async () => {
  const { app, db } = makeApp();
  const agent = request.agent(app);
  await login(agent, db);
  // seed a client so bill-to resolves
  db.prepare("INSERT INTO client (name, address, user_id) VALUES ('Acme', '123 St', ?)").run(UID);
  const clientId = (db.prepare('SELECT id FROM client WHERE user_id = ?').get(UID) as { id: number }).id;
  const res = await agent.post('/invoice').type('form').send({
    type: 'week', ps: String(Date.UTC(2026, 8, 14)), clientId: String(clientId),
    number: '1', date: '2026-09-22', discountPct: '', taxPct: '',
  });
  assert.match(res.text, /INVOICE/);
  assert.match(res.text, /Acme/);
  const seq = (db.prepare('SELECT invoice_seq FROM settings WHERE user_id = ?').get(UID) as { invoice_seq: number }).invoice_seq;
  assert.equal(seq, 1);
});

test('invoice form prefills bill-to from client', async () => {
  const { app, db } = makeApp();
  const agent = request.agent(app);
  await login(agent, db);
  db.prepare("INSERT INTO client (name, address, user_id) VALUES ('Acme', '123 St', ?)").run(UID);
  const clientId = (db.prepare('SELECT id FROM client WHERE user_id = ?').get(UID) as { id: number }).id;
  const res = await agent.get(`/partials/invoice-form?clientId=${clientId}`);
  assert.match(res.text, /name="billToName" type="text" value="Acme"/);
  assert.match(res.text, /name="billToAddress" rows="4">123 St</);
});

test('POST /invoice uses edited bill-to', async () => {
  const { app, db } = makeApp();
  const agent = request.agent(app);
  await login(agent, db);
  db.prepare("INSERT INTO client (name, address, user_id) VALUES ('Acme', '123 St', ?)").run(UID);
  const clientId = (db.prepare('SELECT id FROM client WHERE user_id = ?').get(UID) as { id: number }).id;
  const res = await agent.post('/invoice').type('form').send({
    type: 'week', ps: String(Date.UTC(2026, 8, 14)), clientId: String(clientId),
    number: '1', date: '2026-09-22', billToName: 'Acme Corp', billToAddress: '9 Main Ave',
  });
  assert.match(res.text, /Acme Corp/);
  assert.match(res.text, /9 Main Ave/);
  assert.doesNotMatch(res.text, /123 St/);
  const stored = db.prepare('SELECT name, address FROM client WHERE id = ?').get(clientId) as { name: string; address: string };
  assert.deepEqual(stored, { name: 'Acme', address: '123 St' });
});

test('invoice form splits From default into name and address', async () => {
  const { app, db } = makeApp();
  const agent = request.agent(app);
  await login(agent, db);
  db.prepare("UPDATE settings SET business_from = 'Me LLC\n1 Road' WHERE user_id = ?").run(UID);
  db.prepare("INSERT INTO client (name, address, user_id) VALUES ('Acme', '123 St', ?)").run(UID);
  const clientId = (db.prepare('SELECT id FROM client WHERE user_id = ?').get(UID) as { id: number }).id;
  const res = await agent.get(`/partials/invoice-form?clientId=${clientId}`);
  assert.match(res.text, /name="fromName" type="text" value="Me LLC"/);
  assert.match(res.text, /name="fromAddress" rows="4">1 Road</);
});

test('POST /invoice uses edited From', async () => {
  const { app, db } = makeApp();
  const agent = request.agent(app);
  await login(agent, db);
  db.prepare("UPDATE settings SET business_from = 'Me LLC\n1 Road' WHERE user_id = ?").run(UID);
  db.prepare("INSERT INTO client (name, address, user_id) VALUES ('Acme', '123 St', ?)").run(UID);
  const clientId = (db.prepare('SELECT id FROM client WHERE user_id = ?').get(UID) as { id: number }).id;
  const res = await agent.post('/invoice').type('form').send({
    type: 'week', ps: String(Date.UTC(2026, 8, 14)), clientId: String(clientId),
    number: '1', date: '2026-09-22', fromName: 'Other Co', fromAddress: '2 Lane',
  });
  assert.match(res.text, /<div class="name">Other Co<\/div>/);
  assert.match(res.text, /<div class="addr">2 Lane<\/div>/);
  assert.doesNotMatch(res.text, /Me LLC/);
});

test('client PO number is saved, prefills the invoice form, and can be overridden or cleared per invoice', async () => {
  const { app, db } = makeApp();
  const agent = request.agent(app);
  await login(agent, db);
  db.prepare("INSERT INTO client (name, user_id) VALUES ('Acme', ?), ('Other', ?)").run(UID, UID);
  const idOf = (name: string) => (db.prepare('SELECT id FROM client WHERE name = ?').get(name) as { id: number }).id;
  const clientId = idOf('Acme');

  await agent.post(`/clients/${clientId}`).type('form').send({ name: 'Acme', poNumber: ' PO-42 ' });
  const edit = await agent.get(`/clients/${clientId}/edit`);
  assert.match(edit.text, /name="poNumber" value="PO-42"/);
  const form = await agent.get(`/partials/invoice-form?clientId=${clientId}`);
  assert.match(form.text, /name="poNumber" type="text" value="PO-42"/);
  const other = await agent.get(`/partials/invoice-form?clientId=${idOf('Other')}`);
  assert.match(other.text, /name="poNumber" type="text" value=""/);

  const base = { type: 'week', ps: String(Date.UTC(2026, 8, 14)), clientId: String(clientId), number: '1', date: '2026-09-22' };
  const overridden = await agent.post('/invoice').type('form').send({ ...base, poNumber: 'PO-99' });
  assert.match(overridden.text, /PO-99/);
  const cleared = await agent.post('/invoice').type('form').send({ ...base, poNumber: '' });
  assert.doesNotMatch(cleared.text, /PO Number/);
  const stored = db.prepare('SELECT po_number FROM client WHERE id = ?').get(clientId) as { po_number: string };
  assert.equal(stored.po_number, 'PO-42');
});

test('POST /invoice hides session dates when hideDates is set', async () => {
  const { app, db } = makeApp();
  const agent = request.agent(app);
  await login(agent, db);
  db.prepare("INSERT INTO client (name, address, user_id) VALUES ('Acme', '', ?)").run(UID);
  const clientId = (db.prepare('SELECT id FROM client WHERE user_id = ?').get(UID) as { id: number }).id;
  db.prepare("INSERT INTO task (name, client_id, user_id) VALUES ('Work', ?, ?)").run(clientId, UID);
  const taskId = (db.prepare('SELECT id FROM task WHERE user_id = ?').get(UID) as { id: number }).id;
  createSession(db, { taskId, description: 'batch run', startUtc: Date.UTC(2026, 8, 15, 9), endUtc: Date.UTC(2026, 8, 15, 10), userId: UID });
  const base = { type: 'week', ps: String(Date.UTC(2026, 8, 15)), clientId: String(clientId), number: '1', date: '2026-09-22' };

  const shown = await agent.post('/invoice').type('form').send(base);
  assert.match(shown.text, /Sep 15, 2026 · batch run/);
  const hidden = await agent.post('/invoice').type('form').send({ ...base, hideDates: '1' });
  assert.match(hidden.text, /batch run/);
  assert.doesNotMatch(hidden.text, /Sep 15, 2026/);
});
