import { once } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeServer, question } from './server.js';

function response(server, url, data) {
  const req = Readable.from(data ? [JSON.stringify(data)] : []);
  req.url = url;
  req.method = data ? 'POST' : 'GET';
  const chunks = [];
  const res = new Writable({
    write(chunk, encoding, done) {
      chunks.push(chunk.toString());
      done();
    },
  });
  res.writeHead = status => {
    res.status = status;
    res.headersSent = true;
  };
  res.body = () => chunks.join('');
  server.emit('request', req, res);
  return res;
}

async function action(server, data, status = 200) {
  const res = response(server, '/action', data);
  await once(res, 'finish');
  assert.equal(res.status, status, res.body());
  return JSON.parse(res.body());
}

function solve(text) {
  const [left, operation, right] = text.split(' ');
  const a = Number(left);
  const b = Number(right);
  return { '+': a + b, '−': a - b, '×': a * b, '÷': a / b }[operation];
}

test('arithmetic uses the configured ranges and their inverses', () => {
  for (let i = 0; i < 1000; i++) {
    const { text, answer } = question();
    const [left, operation, right] = text.split(' ');
    assert.equal(answer, solve(text));
    const a = operation === '−' || operation === '÷' ? Number(right) : Number(left);
    const b = operation === '−' || operation === '÷' ? answer : Number(right);
    assert.ok(a >= 2 && a <= ('+−'.includes(operation) ? 100 : 12));
    assert.ok(Number.isInteger(b) && b >= 2 && b <= 100);
  }
});

test('four drivers can share a race, score once per prompt, and rematch', async t => {
  const server = makeServer({ countdown: 30, duration: 250 });
  t.after(() => server.close());
  const created = await action(server, { action: 'create', name: 'Host' });
  const { code } = created.state;
  const host = { code, id: created.state.you, token: created.token };
  const sessions = [host];
  for (const name of ['A', 'B', 'C']) {
    const joined = await action(server, { action: 'join', name, code });
    sessions.push({ code, id: joined.state.you, token: joined.token });
  }
  await action(server, { action: 'join', name: 'Extra', code }, 409);
  await action(server, { ...sessions[1], action: 'start' }, 409);
  const stream = response(server, `/events?${new URLSearchParams(host)}`);
  t.after(() => stream.destroy());
  const snapshots = () => stream.body().trim().split('\n\n').map(line => JSON.parse(line.slice(6)));

  await action(server, { ...host, action: 'start' });
  assert.equal(snapshots().at(-1).question, null);
  assert.equal(snapshots().at(-1).phase, 'countdown');
  await delay(45);

  const racing = snapshots().at(-1);
  assert.equal(racing.phase, 'racing');
  for (const session of sessions) {
    const { state } = await action(server, { ...session, action: 'sync' });
    assert.equal(state.question, racing.question);
    assert.equal(state.end, racing.end);
  }

  const value = String(solve(racing.question));
  const submit = { ...host, action: 'answer', index: 0, round: racing.round, value };
  await action(server, { ...submit, value: '0' });
  assert.equal(snapshots().at(-1).players[0].score, 0);
  await action(server, submit);
  await action(server, submit);
  assert.equal(snapshots().at(-1).players[0].score, 1);

  await delay(Math.max(0, racing.end - Date.now()) + 20);
  assert.equal(snapshots().at(-1).phase, 'results');
  await action(server, { ...submit, index: 1, value: String(solve(snapshots().findLast(s => s.question).question)) });
  assert.equal((await action(server, { ...host, action: 'sync' })).state.players[0].score, 1);
  await action(server, { ...host, action: 'start' });
  assert.equal(snapshots().at(-1).players[0].score, 0);
  assert.notEqual(snapshots().at(-1).round, racing.round);
  await action(server, { ...host, action: 'leave' });
  assert.equal((await action(server, { ...sessions[1], action: 'sync' })).state.host, sessions[1].id);
});
