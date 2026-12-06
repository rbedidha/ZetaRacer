import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const deriveKey = promisify(scrypt);
const sessionAge = 30 * 24 * 60 * 60;
const digest = token => createHash('sha256').update(token).digest('hex');
const sessionToken = req => /(?:^|;\s*)zeta_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers?.cookie ?? '')?.[1];

export function openAccounts(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      balance INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      account_id INTEGER NOT NULL REFERENCES accounts(id),
      expires_at INTEGER NOT NULL
    );
  `);
  const find = db.prepare('SELECT * FROM accounts WHERE username = ?');
  const insert = db.prepare('INSERT INTO accounts (username, salt, password_hash) VALUES (?, ?, ?) ON CONFLICT(username) DO NOTHING');
  const addSession = db.prepare('INSERT INTO sessions VALUES (?, ?, ?)');
  const pruneSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const lookup = db.prepare(`
    SELECT accounts.id, username, balance FROM sessions JOIN accounts ON accounts.id = sessions.account_id
    WHERE token_hash = ? AND expires_at > ?
  `);
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const reward = db.prepare('UPDATE accounts SET balance = balance + 50 WHERE id = ?');
  let pending = 0;

  function cookie(req, res, token, maxAge) {
    const secure = req.socket?.encrypted || process.env.RENDER === 'true' || req.headers?.['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', `zeta_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
  }

  function current(req) {
    const token = sessionToken(req);
    return token ? lookup.get(digest(token), Date.now()) : null;
  }

  async function handle(req, res, reply, data) {
    const action = data?.action;
    if (req.method === 'GET') {
      const account = current(req);
      return reply(res, 200, { account: account ? { username: account.username, balance: account.balance } : null });
    }
    if (action === 'logout') {
      const token = sessionToken(req);
      if (token) deleteSession.run(digest(token));
      cookie(req, res, '', 0);
      return reply(res, 200, { account: null });
    }
    if (action !== 'signup' && action !== 'login') return reply(res, 400, { error: 'Choose sign up or log in.' });

    const username = typeof data.username === 'string' ? data.username.trim() : '';
    const password = data.password;
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username) || typeof password !== 'string' || password.length < 8 || password.length > 128) {
      return reply(res, 400, { error: 'Enter a 3–20 character username using letters, numbers, or underscores, and an 8–128 character password.' });
    }
    if (pending >= 4) return reply(res, 429, { error: 'Account service is busy. Try again shortly.' });

    let account = find.get(username);
    const salt = account?.salt ?? randomBytes(16).toString('hex');
    pending++;
    let key;
    try {
      key = await deriveKey(password, salt, 64);
    } finally {
      pending--;
    }

    if (action === 'signup') {
      if (!insert.run(username, salt, key.toString('hex')).changes) {
        return reply(res, 409, { error: 'That username is already taken.' });
      }
      account = find.get(username);
    } else if (!account || !timingSafeEqual(key, Buffer.from(account.password_hash, 'hex'))) {
      return reply(res, 401, { error: 'Incorrect username or password.' });
    }

    const previous = sessionToken(req);
    if (previous) deleteSession.run(digest(previous));
    const token = randomBytes(32).toString('hex');
    pruneSessions.run(Date.now());
    addSession.run(digest(token), account.id, Date.now() + sessionAge * 1000);
    cookie(req, res, token, sessionAge);
    return reply(res, 200, { account: { username: account.username, balance: account.balance } });
  }

  return { current, handle, reward: id => reward.run(id), close: () => db.close() };
}
