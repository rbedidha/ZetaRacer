const byId = id => document.getElementById(id);
const answer = byId('answer');
const notice = byId('notice');
const colors = ['#ff6741', '#61d5e5', '#ffce5b', '#af9af7'];
const labels = ['lobby', 'countdown', 'racing', 'results'];
let session;
let events;
let current;
let clockOffset = 0;
let account;
let accountMode = 'login';
let accountRequest = 0;
let accountBusy = false;

const accountDialog = byId('account-dialog');
const accountForm = byId('account-form');
const accountNotice = byId('account-notice');

function renderAccount() {
  byId('account-button').textContent = account ? `${account.balance.toLocaleString()} Z-bucks` : 'Sign up / Log in';
  byId('account-form').hidden = !!account;
  byId('account-profile').hidden = !account;
  byId('account-title').textContent = account?.username ?? (accountMode === 'signup' ? 'Sign up' : 'Log in');
  byId('account-balance').textContent = account ? `Balance: ${account.balance.toLocaleString()} Z-bucks` : '';
  byId('account-submit').textContent = accountMode === 'signup' ? 'Sign up' : 'Log in';
  byId('account-switch').textContent = accountMode === 'signup' ? 'Already have an account? Log in' : 'Create an account';
  byId('account-password').autocomplete = accountMode === 'signup' ? 'new-password' : 'current-password';
}

async function updateAccount(action, credentials = {}) {
  if (accountBusy) return;
  const requestId = ++accountRequest;
  if (action) {
    accountBusy = true;
    accountNotice.textContent = '';
    for (const id of ['account-submit', 'account-switch', 'account-logout']) byId(id).disabled = true;
  }
  try {
    const response = await fetch('/account', action ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...credentials, action }),
    } : undefined);
    const body = await response.json();
    if (requestId !== accountRequest) return;
    if (!response.ok) throw new Error(body.error);
    account = body.account;
    if (action) {
      accountForm.reset();
      accountMode = 'login';
      if (account && !byId('name').value) byId('name').value = account.username;
    }
    renderAccount();
    if (action && account) byId('account-close').focus();
    if (action === 'logout' && accountDialog.open) byId('account-user').focus();
  } catch (error) {
    if (requestId === accountRequest && accountDialog.open) accountNotice.textContent = error.message;
  } finally {
    if (action) {
      accountBusy = false;
      for (const id of ['account-submit', 'account-switch', 'account-logout']) byId(id).disabled = false;
      // A race can finish while an account action is in flight.
      void updateAccount();
    }
  }
}

byId('account-button').addEventListener('click', () => {
  accountNotice.textContent = '';
  renderAccount();
  accountDialog.showModal();
  if (!account) byId('account-user').focus();
  void updateAccount();
});
byId('account-close').addEventListener('click', () => accountDialog.close());
accountDialog.addEventListener('close', () => {
  byId('account-password').value = '';
});
byId('account-switch').addEventListener('click', () => {
  accountMode = accountMode === 'login' ? 'signup' : 'login';
  accountNotice.textContent = '';
  byId('account-password').value = '';
  renderAccount();
  byId('account-user').focus();
});
accountForm.addEventListener('submit', event => {
  event.preventDefault();
  void updateAccount(accountMode, Object.fromEntries(new FormData(accountForm)));
});
byId('account-logout').addEventListener('click', () => void updateAccount('logout'));

const drivers = colors.map((color, slot) => {
  const lane = document.createElement('div');
  lane.className = 'lane';
  const number = document.createElement('span');
  number.className = 'lane-number';
  number.textContent = `0${slot + 1}`;
  const runway = document.createElement('div');
  runway.className = 'runway';
  const driver = document.createElement('div');
  driver.className = 'driver';
  driver.style.setProperty('--car', color);
  const name = document.createElement('span');
  name.className = 'driver-name';
  const car = document.createElement('span');
  car.className = 'car';
  const score = document.createElement('span');
  score.className = 'driver-score';
  driver.append(name, car, score);
  runway.append(driver);
  lane.append(number, runway);
  byId('track').append(lane);
  return { driver, name, score };
});

function row(name, info, tag = 'div') {
  const item = document.createElement(tag);
  item.className = 'roster-item';
  const label = document.createElement('strong');
  label.textContent = name;
  const detail = document.createElement('small');
  detail.textContent = info;
  item.append(label, detail);
  return item;
}

async function request(action, values = {}) {
  const response = await fetch('/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...session, ...values, action }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

function updateClock() {
  if (!current) {
    byId('timer').textContent = '2:00';
    return;
  }
  const now = Date.now() + clockOffset;
  const { phase, start, end } = current;
  const seconds = phase === 'lobby' ? 120 : Math.max(0, Math.ceil((end - Math.max(now, start)) / 1000));
  byId('timer').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  if (phase === 'countdown') {
    byId('equation').textContent = Math.max(1, Math.ceil((start - now) / 1000));
  }
}

function render(state) {
  const previous = current;
  current = state;
  const phase = state?.phase;
  const me = state?.players.find(player => player.id === state.you);
  const host = state?.host === state?.you;

  byId('setup').hidden = !!state;
  byId('lobby').hidden = phase !== 'lobby';
  byId('race').hidden = !['countdown', 'racing'].includes(phase);
  byId('results').hidden = phase !== 'results';
  byId('track-status').textContent = ['STARTING GRID', 'COUNTDOWN', 'RACE IN PROGRESS', 'CHECKERED FLAG'][labels.indexOf(phase)] ?? 'STARTING GRID';
  byId('track-caption').textContent = state && !state.solo ? `LOBBY ${state.code}` : 'CORRECT ANSWERS POWER YOUR CAR';

  drivers.forEach(({ driver, name, score }, slot) => {
    const player = state?.players.find(candidate => candidate.slot === slot);
    driver.hidden = !!state && !player;
    name.textContent = player?.name ?? '';
    score.textContent = phase === 'racing' || phase === 'results' ? player?.score ?? '' : '';
    const distance = player?.score ?? 0;
    driver.style.setProperty('--progress', `${100 * (1 - Math.exp(-distance / 30))}%`);
  });

  if (phase === 'lobby') {
    byId('lobby-kind').textContent = state.solo ? 'SOLO PRACTICE' : `PRIVATE LOBBY · ${state.code}`;
    byId('invite').hidden = state.solo;
    byId('copy').textContent = 'Copy invite link';
    byId('start').hidden = !host;
    byId('waiting').hidden = host;
    byId('roster').replaceChildren(...state.players.map(player => row(player.name, [
      player.id === state.you && 'You',
      player.id === state.host && 'Host',
    ].filter(Boolean).join(' · ') || 'Ready')));
    if (!state.solo) byId('roster').append(row(`${state.players.length} / 4 drivers`, ''));
  }

  if (phase === 'racing' || phase === 'countdown') {
    const changedQuestion = phase !== previous?.phase || state.round !== previous?.round ||
      me.score !== previous?.players.find(player => player.id === state.you)?.score;
    answer.disabled = phase === 'countdown';
    if (changedQuestion) {
      answer.value = '';
      if (phase === 'racing') {
        byId('equation').textContent = `${state.question} =`;
        if (previous?.phase !== 'racing') answer.focus();
      }
    }
  }

  if (phase === 'results') {
    byId('race-reward').hidden = !state.earned;
    if (state.earned && (previous?.phase !== 'results' || previous.round !== state.round)) void updateAccount();
    const ranked = [...state.players].sort((a, b) => b.score - a.score || a.slot - b.slot);
    const tied = ranked.filter(player => player.score === ranked[0].score);
    byId('result-title').textContent = state.solo ? `${me.score} solved` : tied.length > 1 ? 'Tie for first' : `${ranked[0].name} wins`;
    byId('standings').replaceChildren(...ranked.map(player => {
      const rank = ranked.findIndex(candidate => candidate.score === player.score) + 1;
      return row(`${rank}. ${player.name}`, `${player.score} solved`, 'li');
    }));
    byId('rematch').hidden = !host;
    byId('reset').hidden = !host || state.solo;
  }
  updateClock();
}

function accept(state) {
  clockOffset = state.now - Date.now();
  render(state);
}

function connect(state) {
  events?.close();
  accept(state);
  const stream = new EventSource(`/events?${new URLSearchParams(session)}`);
  events = stream;
  stream.onmessage = event => {
    if (events !== stream) return;
    notice.textContent = '';
    accept(JSON.parse(event.data));
  };
  stream.onerror = async () => {
    if (events !== stream) return;
    notice.textContent = 'Connection interrupted. Reconnecting…';
    try {
      await request('sync');
    } catch (error) {
      if (events === stream && error.message === 'Your lobby session is unavailable.') {
        clearSession();
        notice.textContent = error.message;
      }
    }
  };
}

function clearSession() {
  events?.close();
  events = null;
  session = null;
  sessionStorage.removeItem('zeta-session');
  render(null);
}

byId('setup-form').addEventListener('submit', async event => {
  event.preventDefault();
  const clicked = event.submitter;
  const choice = clicked?.value ?? 'create';
  const form = event.currentTarget;
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach(button => { button.disabled = true; });
  notice.textContent = '';
  try {
    const name = byId('name').value.trim();
    const code = byId('code').value.trim().toUpperCase();
    const { state, token } = await request(choice === 'join' ? 'join' : 'create', { code, name, solo: choice === 'solo' });
    session = { code: state.code, id: state.you, token };
    sessionStorage.setItem('zeta-session', JSON.stringify(session));
    localStorage.setItem('zeta-name', name);
    if (choice !== 'join') history.replaceState(null, '', location.pathname);
    connect(state);
    if (choice === 'solo') await request('start');
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
});

answer.addEventListener('input', () => {
  answer.value = answer.value.replace(/\D/g, '');
  if (!answer.value || current?.phase !== 'racing') return;
  const index = current.players.find(player => player.id === current.you).score;
  request('answer', { value: answer.value, index, round: current.round }).catch(error => {
    notice.textContent = error.message;
  });
});

for (const [id, action] of [['start', 'start'], ['rematch', 'start'], ['reset', 'reset']]) {
  byId(id).addEventListener('click', async () => {
    byId(id).disabled = true;
    try { await request(action); }
    catch (error) { notice.textContent = error.message; }
    finally { byId(id).disabled = false; }
  });
}

document.querySelectorAll('.leave').forEach(button => button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    await request('leave');
    clearSession();
    notice.textContent = '';
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}));

byId('copy').addEventListener('click', async () => {
  const invite = new URL(location.pathname, location.origin);
  invite.searchParams.set('join', session.code);
  try {
    await navigator.clipboard.writeText(invite.href);
    byId('copy').textContent = 'Invite copied';
  } catch {
    notice.textContent = invite.href;
  }
});

setInterval(updateClock, 100);
byId('name').value = localStorage.getItem('zeta-name') ?? '';
void updateAccount();
const inviteCode = new URLSearchParams(location.search).get('join')?.slice(0, 6).toUpperCase();
if (inviteCode) {
  byId('code').value = inviteCode;
  const join = document.querySelector('[value="join"]');
  byId('setup-form').prepend(join.closest('.join-row').previousElementSibling, join.closest('.join-row'));
}
render(null);
const saved = JSON.parse(sessionStorage.getItem('zeta-session') ?? 'null');
if (saved && (!inviteCode || saved.code === inviteCode)) {
  session = saved;
  try { connect((await request('sync')).state); }
  catch (error) {
    clearSession();
    notice.textContent = error.message;
  }
}
