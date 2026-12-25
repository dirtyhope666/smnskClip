// Профиль smnskClip: вход через Telegram-бота без пароля и хранение пресетов на сервере. Без зависимостей.
// Нужны переменные: BOT_TOKEN (токен бота из @BotFather) и BOT_NAME (имя бота без @). DATA_DIR задаёт папку для данных.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const TG_API = process.env.TG_API || 'https://api.telegram.org';
const TOKEN = process.env.BOT_TOKEN || '', BOT = (process.env.BOT_NAME || '').replace(/^@/, '');
const ENABLED = !!(TOKEN && BOT);
const MAX_BODY = 1024 * 1024, MAX_PRESETS = 100;
const pending = new Map();      // код входа -> { at, user, token }
const hits = new Map();
fs.mkdirSync(path.join(DATA, 'profiles'), { recursive: true });

const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const wr = (f, v) => { const t = f + '.' + process.pid + '.tmp'; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, f); };
const F = { users: path.join(DATA, 'users.json'), sessions: path.join(DATA, 'sessions.json') };
const profileFile = id => path.join(DATA, 'profiles', String(id).replace(/\D/g, '') + '.json');

function limited(ip, n) {
  const now = Date.now(), list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  list.push(now); hits.set(ip, list); return list.length > n;
}
function send(res, code, obj) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); }
function body(req) {
  return new Promise((ok, no) => {
    let n = 0; const parts = [];
    req.on('data', c => { n += c.length; if (n > MAX_BODY) { no(new Error('big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(parts).toString() || '{}')); } catch (e) { no(e); } });
    req.on('error', no);
  });
}
function who(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!t) return null;
  const s = rd(F.sessions, {})[sha(t)];
  return s ? String(s.id) : null;
}
// кто открыл Mini App: Telegram подписывает initData токеном бота, подделать подпись без токена нельзя
function miniUser(initData) {
  const p = new URLSearchParams(String(initData || '')), hash = p.get('hash') || '';
  p.delete('hash');
  const check = [...p].map(([k, v]) => k + '=' + v).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  const good = crypto.createHmac('sha256', secret).update(check).digest('hex');
  if (hash.length !== good.length || !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(good))) return { error: 'Подпись не сошлась: BOT_TOKEN на сервере должен быть от того же бота, в котором открыт Mini App' };
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 86400) return { error: 'Вход устарел, закрой и открой Mini App заново' };
  let user; try { user = JSON.parse(p.get('user')); } catch {}
  return user && user.id ? { user } : { error: 'Telegram не передал пользователя' };
}
function openSession(from) {
  const users = rd(F.users, {}), id = String(from.id);
  users[id] = { id, name: [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 60) || 'Без имени', username: from.username || '', created: (users[id] && users[id].created) || Date.now() };
  wr(F.users, users);
  const token = crypto.randomBytes(32).toString('hex'), sessions = rd(F.sessions, {});
  sessions[sha(token)] = { id, at: Date.now() };
  for (const [k, v] of Object.entries(sessions)) if (Date.now() - v.at > 90 * 864e5) delete sessions[k];
  wr(F.sessions, sessions);
  return { token, user: users[id] };
}

// приводим присланные данные к безопасному виду: только объекты с короткими именами, не больше MAX_PRESETS на вид
function clean(d) {
  const out = { presets: { gen: {}, clip: {} }, fav: {} };
  for (const kind of ['gen', 'clip']) {
    const src = d && d.presets && d.presets[kind];
    if (!src || typeof src !== 'object') continue;
    for (const [name, v] of Object.entries(src).slice(0, MAX_PRESETS))
      if (name.length <= 40 && v && typeof v === 'object') out.presets[kind][name] = v;
  }
  if (d && d.fav && typeof d.fav === 'object')
    for (const k of Object.keys(d.fav).slice(0, 2 * MAX_PRESETS)) if (k.length <= 50) out.fav[k] = 1;
  if (d && Array.isArray(d.hist)) out.hist = d.hist.filter(h => h && typeof h === 'object' && JSON.stringify(h).length < 4000).slice(0, 8);
  const p = d && d.profile;
  if (p && typeof p === 'object' && typeof p.nick === 'string' && p.nick.trim()) {
    const photo = typeof p.photo === 'string' && p.photo.length < 60000 && /^(data:image\/(jpeg|png|webp);base64,|https:\/\/)/.test(p.photo) ? p.photo : '';
    out.profile = { nick: p.nick.slice(0, 32), user: String(p.user || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 32), photo, t: +p.t || 0 };
  }
  return out;
}

async function tg(method, data) {
  const r = await fetch(TG_API + '/bot' + TOKEN + '/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  return r.json();
}
async function onMessage(m) {
  const text = (m.text || '').trim(), chat = m.chat && m.chat.id, from = m.from;
  if (!chat || !from || m.chat.type !== 'private') return;
  const code = (text.match(/^\/start\s+([A-Za-z0-9]{6,32})$/) || [])[1];
  if (!code) return tg('sendMessage', { chat_id: chat, text: 'Это бот для входа на smnskClip. Открой сайт, нажми «Войти через Telegram» и вернись сюда по кнопке.' });
  const p = pending.get(code);
  if (!p || Date.now() - p.at > 600e3) return tg('sendMessage', { chat_id: chat, text: 'Эта ссылка устарела. Нажми «Войти через Telegram» на сайте ещё раз.' });
  const users = rd(F.users, {}), id = String(from.id);
  users[id] = { id, name: [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 60) || 'Без имени', username: from.username || '', created: (users[id] && users[id].created) || Date.now() };
  wr(F.users, users);
  const token = crypto.randomBytes(32).toString('hex'), sessions = rd(F.sessions, {});
  sessions[sha(token)] = { id, at: Date.now() };
  // чистим сессии старше 90 дней
  for (const [k, v] of Object.entries(sessions)) if (Date.now() - v.at > 90 * 864e5) delete sessions[k];
  wr(F.sessions, sessions);
  p.user = users[id]; p.token = token;
  return tg('sendMessage', { chat_id: chat, text: 'Готово, ты вошёл на сайте. Можно возвращаться на smnskClip.' });
}
async function poll() {
  let offset = 0;
  for (;;) {
    try {
      const r = await tg('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
      if (!r.ok) await new Promise(ok => setTimeout(ok, 30000)); // например, у бота уже есть вебхук
      for (const u of r.result || []) { offset = u.update_id + 1; if (u.message) await onMessage(u.message).catch(() => {}); }
    } catch { await new Promise(r => setTimeout(r, 5000)); }
  }
}
if (ENABLED) poll();
setInterval(() => { for (const [k, v] of pending) if (Date.now() - v.at > 900e3) pending.delete(k); }, 60e3).unref();

// возвращает true, если запрос обработан
async function handle(req, res, u) {
  if (!u.pathname.startsWith('/api/auth') && !u.pathname.startsWith('/api/me') && u.pathname !== '/api/logout') return false;
  const ip = req.socket.remoteAddress || '';
  // Mini App может быть открыт с другого адреса, поэтому разрешаем запросы оттуда; доступ всё равно по токену
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type,authorization');
  res.setHeader('access-control-allow-methods', 'GET,POST,PUT,OPTIONS');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-max-age': '600' }); res.end(); return true; }
  try {
    if (u.pathname === '/api/auth/config') return send(res, 200, { enabled: ENABLED, bot: ENABLED ? BOT : '' }), true;
    if (u.pathname === '/api/auth/mini' && req.method === 'POST') {
      if (!TOKEN) return send(res, 503, { error: 'На сервере не задан BOT_TOKEN' }), true;
      if (limited('m' + ip, 120)) return send(res, 429, { error: 'Слишком много попыток, подожди немного' }), true;
      const m = miniUser((await body(req)).initData);
      if (m.error) return send(res, 401, { error: m.error }), true;
      const s = openSession(m.user);
      return send(res, 200, { token: s.token, user: { name: s.user.name, username: s.user.username } }), true;
    }
    if (!ENABLED && !TOKEN) return send(res, 503, { error: 'Вход не настроен: задай BOT_TOKEN и BOT_NAME' }), true;
    if (u.pathname === '/api/auth/start' && req.method === 'POST') {
      if (limited('s' + ip, 30)) return send(res, 429, { error: 'Слишком много попыток, подожди немного' }), true;
      const code = crypto.randomBytes(9).toString('base64url').replace(/[-_]/g, 'x').slice(0, 12);
      pending.set(code, { at: Date.now(), user: null, token: null });
      return send(res, 200, { code, link: 'https://t.me/' + BOT + '?start=' + code }), true;
    }
    if (u.pathname === '/api/auth/check') {
      const code = u.searchParams.get('code') || '', p = pending.get(code);
      if (!p || Date.now() - p.at > 600e3) return send(res, 200, { state: 'expired' }), true;
      if (!p.token) return send(res, 200, { state: 'wait' }), true;
      pending.delete(code);
      return send(res, 200, { state: 'ok', token: p.token, user: { name: p.user.name, username: p.user.username } }), true;
    }
    const id = who(req);
    if (!id) return send(res, 401, { error: 'Нужно войти' }), true;
    if (u.pathname === '/api/logout' && req.method === 'POST') {
      const t = (req.headers.authorization || '').replace(/^Bearer /, ''), s = rd(F.sessions, {});
      delete s[sha(t)]; wr(F.sessions, s); return send(res, 200, { ok: 1 }), true;
    }
    if (u.pathname === '/api/me' && req.method === 'GET') {
      const user = rd(F.users, {})[id];
      if (!user) return send(res, 401, { error: 'Нужно войти' }), true;
      return send(res, 200, { user: { name: user.name, username: user.username }, data: clean(rd(profileFile(id), {})) }), true;
    }
    if (u.pathname === '/api/me' && req.method === 'PUT') {
      if (limited('w' + id, 600)) return send(res, 429, { error: 'Слишком часто' }), true;
      wr(profileFile(id), clean(await body(req)));
      return send(res, 200, { ok: 1 }), true;
    }
    send(res, 404, { error: 'Нет такого адреса' });
  } catch (e) {
    send(res, e.message === 'big' ? 413 : 400, { error: e.message === 'big' ? 'Слишком большие данные' : 'Неверный запрос' });
  }
  return true;
}
// отправить готовый ролик пользователю Mini App прямо в чат с ботом
async function sendToChat(initData, buf, name, type) {
  if (!TOKEN) return { code: 503, error: 'на сервере не задан BOT_TOKEN' };
  const m = miniUser(initData);
  if (m.error) return { code: 401, error: m.error };
  const video = type === 'video/mp4', form = new FormData();
  form.append('chat_id', String(m.user.id));
  form.append(video ? 'video' : 'document', new Blob([buf], { type }), name);
  if (video) form.append('supports_streaming', 'true');
  const r = await (await fetch(TG_API + '/bot' + TOKEN + '/' + (video ? 'sendVideo' : 'sendDocument'), { method: 'POST', body: form })).json();
  if (r.ok) return { code: 200 };
  return { code: 502, error: /blocked|chat not found|initiate/i.test(r.description || '') ? 'открой бота, нажми «Старт» и попробуй ещё раз' : 'Telegram не принял файл: ' + String(r.description || '').slice(0, 120) };
}

module.exports = { handle, ENABLED, sendToChat };
