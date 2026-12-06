import { once } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeServer, question } from './server.js';

function response(server, url, data, cookie) {
  const req = Readable.from(data ? [JSON.stringify(data)] : []);
  req.url = url;
  req.method = data ? 'POST' : 'GET';
  req.headers = { 'content-type': 'application/json', cookie };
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
  res.setHeader = (name, value) => { res.headers ??= {}; res.headers[name] = value; };
  res.body = () => chunks.join('');
  server.emit('request', req, res);
  return res;
}

async function jsonResponse(server, path, data, status, cookie) {
  const res = response(server, path, data, cookie);
  await once(res, 'finish');
  assert.equal(res.status, status, res.body());
  return { body: JSON.parse(res.body()), cookie: res.headers?.['Set-Cookie'] };
}

async function action(server, data, status = 200, cookie) {
  return (await jsonResponse(server, '/action', data, status, cookie)).body;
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

test('accounts keep their balance across restarts and receive one reward per outright multiplayer win', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'zetaracer-'));
  const accountPath = join(directory, 'accounts.sqlite');
  const options = { countdown: 0, duration: 150, accountPath };
  let server = makeServer(options);
  t.after(async () => {
    server.close();
    await once(server, 'close');
    await rm(directory, { recursive: true, force: true });
  });

  const credentials = { username: 'Racer', password: 'test-password' };
  const signup = await jsonResponse(server, '/account', { ...credentials, action: 'signup' }, 200);
  assert.deepEqual(signup.body.account, { username: 'Racer', balance: 0 });
  assert.match(signup.cookie, /HttpOnly/);
  let cookie = signup.cookie.split(';')[0];
  await jsonResponse(server, '/account', { ...credentials, username: 'racer', action: 'signup' }, 409);
  await jsonResponse(server, '/account', { ...credentials, password: 'wrong-password', action: 'login' }, 401);
  await jsonResponse(server, '/account', { action: 'logout' }, 200, cookie);
  assert.equal((await jsonResponse(server, '/account', null, 200, cookie)).body.account, null);
  const login = await jsonResponse(server, '/account', { ...credentials, action: 'login' }, 200);
  cookie = login.cookie.split(';')[0];
  const balance = async () => (await jsonResponse(server, '/account', null, 200, cookie)).body.account.balance;

  async function create(solo = false) {
    const { state, token } = await action(server, { action: 'create', name: 'Driver', solo }, 200, cookie);
    return { code: state.code, id: state.you, token };
  }

  async function race(host, score) {
    await action(server, { ...host, action: 'start' });
    const { state } = await action(server, { ...host, action: 'sync' });
    if (score) {
      await action(server, { ...host, action: 'answer', index: 0, round: state.round, value: String(solve(state.question)) });
    }
    await delay(Math.max(0, state.end - Date.now()) + 15);
    const finished = await action(server, { ...host, action: 'sync' });
    assert.equal(finished.state.phase, 'results');
    return finished.state.earned;
  }

  const host = await create();
  await action(server, { action: 'join', name: 'Duplicate', code: host.code }, 409, cookie);
  const guest = await action(server, { action: 'join', name: 'Guest', code: host.code });
  assert.equal(await race(host, false), 0);
  assert.equal(await balance(), 0);
  assert.equal(await race(host, true), 50);
  assert.equal((await action(server, { ...host, action: 'sync' })).state.earned, 50);
  assert.equal(await balance(), 50);
  assert.equal(await race(host, true), 50);
  assert.equal(await balance(), 100);
  await action(server, { action: 'leave', code: host.code, id: guest.state.you, token: guest.token });
  assert.equal((await action(server, { ...host, action: 'sync' })).state.players.length, 2);
  assert.equal(await race(host, true), 0);
  assert.equal(await race(await create(true), true), 0);

  server.close();
  await once(server, 'close');
  server = makeServer(options);
  assert.equal(await balance(), 100);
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
