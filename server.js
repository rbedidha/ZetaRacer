import { createServer } from 'node:http';
import { randomInt, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openAccounts } from './accounts.js';

export function question() {
  const operation = randomInt(4);
  const a = randomInt(2, operation < 2 ? 101 : 13);
  const b = randomInt(2, 101);
  return [
    { text: `${a} + ${b}`, answer: a + b },
    { text: `${a + b} − ${a}`, answer: b },
    { text: `${a} × ${b}`, answer: a * b },
    { text: `${a * b} ÷ ${a}`, answer: b },
  ][operation];
}

const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html'],
  ['/style.css', 'style.css', 'text/css'],
  ['/game.js', 'game.js', 'text/javascript'],
].map(async ([path, file, type]) => [
  path, { type, body: await readFile(new URL(`./public/${file}`, import.meta.url)) },
])));

export function makeServer({ countdown = 3000, duration = 120000, accountPath = ':memory:' } = {}) {
  const accounts = openAccounts(accountPath);
  const rooms = new Map();
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let nextRound = 0;

  function finishRace(room, now) {
    if (room.results || !room.end || now < room.end) return;
    const drivers = [...room.players.values()];
    const ranked = drivers.slice().sort((a, b) => b.score - a.score);
    const [winner, runnerUp] = ranked;
    if (!room.solo && winner?.accountId && runnerUp && winner.score > runnerUp.score) {
      accounts.reward(winner.accountId);
      room.rewardedDriver = winner.id;
    }
    room.results = drivers.map(({ id, name, slot, score }) => ({ id, name, slot, score }));
  }

  function state(room, player) {
    const now = Date.now();
    finishRace(room, now);
    const phase = room.results ? 'results' : !room.start ? 'lobby' : now < room.start ? 'countdown' : 'racing';
    return {
      code: room.code, host: room.host, you: player.id, solo: room.solo,
      phase, now, start: room.start, end: room.end, round: room.round,
      players: room.results ?? [...room.players.values()].map(({ id, name, slot, score }) => ({ id, name, slot, score })),
      earned: room.rewardedDriver === player.id ? 50 : 0,
      question: phase === 'racing' ? room.questions[player.score].text : null,
    };
  }

  function broadcast(room) {
    room.activity = Date.now();
    for (const player of room.players.values()) {
      const message = `data: ${JSON.stringify(state(room, player))}\n\n`;
      for (const stream of player.streams) {
        if (!stream.write(message)) stream.destroy();
      }
    }
  }

  function reply(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const asset = assets.get(url.pathname);
    if (req.method === 'GET' && asset) {
      res.writeHead(200, { 'Content-Type': asset.type + '; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      return res.end(asset.body);
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      const room = rooms.get(url.searchParams.get('code'));
      const player = room?.players.get(url.searchParams.get('id'));
      if (!player || player.token !== url.searchParams.get('token')) return reply(res, 404, { error: 'This lobby has expired.' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      player.streams.add(res);
      res.on('close', () => player.streams.delete(res));
      return broadcast(room);
    }

    const accountRoute = url.pathname === '/account';
    if (accountRoute && req.method === 'GET') return accounts.handle(req, res, reply);
    if (req.method !== 'POST' || (!accountRoute && url.pathname !== '/action')) return reply(res, 404, { error: 'Page unavailable.' });
    if (accountRoute && req.headers?.['content-type']?.split(';')[0] !== 'application/json') {
      return reply(res, 415, { error: 'Expected a JSON request.' });
    }
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 4096) return reply(res, 413, { error: 'Request is too large.' });
    }
    let data;
    try { data = JSON.parse(raw); } catch { return reply(res, 400, { error: 'Invalid request.' }); }
    if (!data || typeof data !== 'object') return reply(res, 400, { error: 'Invalid request.' });
    if (accountRoute) return accounts.handle(req, res, reply, data);

    let room = rooms.get(data.code);
    if (data.action === 'create' || data.action === 'join') {
      const name = typeof data.name === 'string' ? data.name.trim().slice(0, 20) : '';
      if (!name) return reply(res, 400, { error: 'Enter a driver name.' });
      const accountId = accounts.current(req)?.id;
      if (data.action === 'create') {
        let code;
        do {
          code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
        } while (rooms.has(code));
        room = { code, solo: data.solo === true, players: new Map(), activity: Date.now() };
        rooms.set(code, room);
      } else {
        if (!room || room.solo) return reply(res, 404, { error: 'Lobby code not found.' });
        if (room.start) return reply(res, 409, { error: 'The lobby is racing. Join when the host returns to the lobby.' });
        if (room.players.size >= 4) return reply(res, 409, { error: 'This lobby is full.' });
        if (accountId && [...room.players.values()].some(driver => driver.accountId === accountId)) {
          return reply(res, 409, { error: 'This account already has a driver in this lobby.' });
        }
      }
      const id = randomBytes(24).toString('hex');
      // Player IDs are public. Only the corresponding token can control a driver.
      const token = randomBytes(24).toString('hex');
      const slot = [0, 1, 2, 3].find(index => ![...room.players.values()].some(player => player.slot === index));
      const player = { id, token, name, slot, score: 0, accountId, streams: new Set() };
      room.players.set(id, player);
      room.host ??= id;
      broadcast(room);
      return reply(res, 200, { token, state: state(room, player) });
    }

    const player = room?.players.get(data.id);
    if (!player || player.token !== data.token) return reply(res, 404, { error: 'Your lobby session is unavailable.' });
    if (data.action === 'sync') return reply(res, 200, { state: state(room, player) });
    const phase = state(room, player).phase;
    if (data.action === 'leave') {
      for (const stream of player.streams) stream.end();
      room.players.delete(player.id);
      if (room.host === player.id) room.host = room.players.keys().next().value;
      if (!room.players.size) {
        clearTimeout(room.beginTimer);
        clearTimeout(room.endTimer);
        rooms.delete(room.code);
      } else broadcast(room);
      return reply(res, 200, {});
    }

    if (data.action === 'answer') {
      if (phase === 'racing' && data.round === room.round && data.index === player.score &&
          typeof data.value === 'string' && /^\d{1,4}$/.test(data.value) &&
          Number(data.value) === room.questions[player.score].answer) {
        player.score++;
        if (player.score === room.questions.length) room.questions.push(question());
        broadcast(room);
      }
      return reply(res, 200, {});
    }

    if (player.id !== room.host || !['lobby', 'results'].includes(phase)) {
      return reply(res, 409, { error: 'Only the host can start or reset between races.' });
    }
    if (data.action !== 'reset' && data.action !== 'start') return reply(res, 400, { error: 'Unknown action.' });
    clearTimeout(room.beginTimer);
    clearTimeout(room.endTimer);
    room.results = null;
    room.rewardedDriver = null;
    if (data.action === 'reset') {
      room.start = null;
      room.end = null;
    } else if (data.action === 'start') {
      room.start = Date.now() + countdown;
      room.end = room.start + duration;
      room.round = ++nextRound;
      room.questions = [question()];
      room.beginTimer = setTimeout(() => broadcast(room), countdown);
      const endRace = () => {
        const remaining = room.end - Date.now();
        if (remaining > 0) room.endTimer = setTimeout(endRace, remaining);
        else broadcast(room);
      };
      room.endTimer = setTimeout(endRace, countdown + duration);
    }
    for (const driver of room.players.values()) driver.score = 0;
    broadcast(room);
    reply(res, 200, {});
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) reply(res, 500, { error: 'Something went wrong. Try again.' });
      else res.end();
    });
  });
  const cleanup = setInterval(() => {
    for (const [code, room] of rooms) {
      if (Date.now() - room.activity > 3600000) {
        for (const player of room.players.values()) {
          for (const stream of player.streams) stream.end();
        }
        rooms.delete(code);
      } else {
        for (const player of room.players.values()) {
          for (const stream of player.streams) {
            if (!stream.write(': heartbeat\n\n')) stream.destroy();
          }
        }
      }
    }
  }, 25000).unref();
  server.on('close', () => {
    accounts.close();
    clearInterval(cleanup);
    for (const room of rooms.values()) {
      clearTimeout(room.beginTimer);
      clearTimeout(room.endTimer);
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  const accountPath = process.env.ZETA_ACCOUNT_DB ?? 'data/accounts.sqlite';
  mkdirSync(dirname(accountPath), { recursive: true });
  makeServer({ accountPath }).listen(port, '0.0.0.0', () => console.log(`ZetaRacer listening on port ${port}`));
}
