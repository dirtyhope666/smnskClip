// smnskClip: раздаёт сайт и скачивает видео по ссылке через yt-dlp. Без зависимостей.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 3000;
const YTDLP = process.env.YTDLP || 'yt-dlp';
const HOSTS = ['youtube.com', 'youtu.be', 'tiktok.com', 'twitch.tv', 'kick.com', 'instagram.com', 'x.com', 'twitter.com', 'vk.com'];
const MAX_JOBS = 2, PER_HOUR = 20, PER_HOUR_TEXT = 200;
let jobs = 0;
const PYTHON = process.env.PYTHON || 'python3';

// cookies для сайтов, которые не отдают видео с адреса хостинга (YouTube, Instagram). Нужна переменная COOKIES_B64 или COOKIES.
const COOKIE_SRC = path.join(os.tmpdir(), 'smnsk-cookies.txt');
let hasCookies = false;
try {
  const raw = process.env.COOKIES_B64 ? Buffer.from(process.env.COOKIES_B64, 'base64').toString('utf8') : (process.env.COOKIES || '');
  if (raw.trim()) { fs.writeFileSync(COOKIE_SRC, raw.replace(/\\n/g, '\n')); hasCookies = true; }
} catch (e) { console.error('cookies:', e.message); }
const hits = new Map();

function allowed(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.port && !u.username &&
      HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
  } catch { return false; }
}
function limited(ip, max = PER_HOUR) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  list.push(now); hits.set(ip, list);
  return list.length > max;
}
// понятная причина вместо общей фразы: разбираем, что написал yt-dlp
function why(err, stderr) {
  const text = String(stderr || '');  // только вывод yt-dlp: в err.message лежит вся команда, в ней есть слово cookies
  const line = (String(stderr || '').split('\n').filter(l => /ERROR/i.test(l)).pop() || '').replace(/^.*?ERROR:\s*/i, '').replace(/https?:\/\/\S+/g, '').trim().slice(0, 160);
  const rules = [
    [err && err.code === 'ENOENT', 'на сервере не установлен yt-dlp (проверь Dockerfile)'],
    [err && err.killed, 'скачивание заняло слишком много времени'],
    [/confirm you.{0,3}re not a bot|Sign in to confirm/i, 'YouTube не отдаёт видео с адреса сервера. Нужны cookies или прокси (README, раздел про скачивание)'],
    [/Private video|members-only|Join this channel|video is private/i, 'видео закрыто или только для подписчиков'],
    [/login required|Requires login|requires authentication|rate-limit reached|empty media response/i, 'сайт требует вход в аккаунт. Нужны cookies (README, раздел про скачивание)'],
    [/HTTP Error 403|403: Forbidden|impersonat/i, 'сайт отказал серверу (403). Так часто блокируют адреса хостингов. Нужны cookies или прокси'],
    [/HTTP Error 429|Too Many Requests/i, 'сайт временно ограничил запросы, попробуй позже'],
    [/live event|is live|premiere/i, 'идёт прямой эфир или премьера, дождись конца'],
    [/does not pass filter|larger than max-filesize|File is larger/i, 'видео длиннее часа или больше 500 МБ'],
    [/Unsupported URL/i, 'эта ссылка не поддерживается'],
    [/Requested format is not available/i, 'у видео нет подходящего формата'],
    [/not available in your country|geo/i, 'видео недоступно в стране сервера'],
    [/Video unavailable|has been removed|does not exist|404/i, 'видео удалено или недоступно'],
  ];
  for (const [t, msg] of rules) if (t === true || (t instanceof RegExp && t.test(text))) return msg + (line ? '\n(' + line + ')' : '');
  return 'не удалось скачать' + (line ? ': ' + line : '');
}
function fail(res, code, text) {
  res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'x-smnsk': '1' });
  res.end(text);
}

function get(req, res, url) {
  if (!allowed(url)) return fail(res, 400, 'поддерживаются YouTube, TikTok, Twitch, Kick, Instagram, X и VK');
  // Render ставит настоящий адрес последним в x-forwarded-for
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
  if (limited(ip)) return fail(res, 429, 'слишком много загрузок, попробуй через час');
  if (jobs >= MAX_JOBS) return fail(res, 503, 'сервер занят, попробуй через минуту');
  jobs++;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
  let cleaned = false;
  const clean = () => { if (cleaned) return; cleaned = true; jobs--; fs.rm(dir, { recursive: true, force: true }, () => {}); };
  const args = ['--no-playlist', '--max-filesize', '500M', '--match-filter', '!is_live & duration<=?3600',
    '--socket-timeout', '30', '--retries', '3',
    '-f', 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[height<=720]/bv*[height<=720]+ba/b',
    '--merge-output-format', 'mp4', '-o', path.join(dir, 'v.%(ext)s')];
  // YouTube сейчас считает проверки на JavaScript: нужен node (он в образе есть)
  if (process.env.YTDLP_JS !== 'off') args.push('--js-runtimes', process.env.YTDLP_JS || 'node');
  if (hasCookies) { const c = path.join(dir, 'cookies.txt'); fs.copyFileSync(COOKIE_SRC, c); args.push('--cookies', c); }
  if (process.env.PROXY) args.push('--proxy', process.env.PROXY);
  if (process.env.YTDLP_ARGS) args.push(...process.env.YTDLP_ARGS.split(/\s+/).filter(Boolean));
  args.push('--', url);
  const child = execFile(YTDLP, args, { timeout: 600e3, maxBuffer: 8e6 }, (err, stdout, stderr) => {
    if (res.destroyed) return clean();
    const file = fs.readdirSync(dir).find(f => /^v\.(mp4|webm)$/.test(f));
    if (err || !file) {
      console.error('yt-dlp:', String(stderr || (err && err.message) || '').split('\n').slice(-8).join('\n'));
      clean();
      return fail(res, 502, why(err, stderr));
    }
    const full = path.join(dir, file);
    res.writeHead(200, { 'content-type': file.endsWith('mp4') ? 'video/mp4' : 'video/webm',
      'content-length': fs.statSync(full).size, 'x-smnsk': '1' });
    fs.createReadStream(full).pipe(res);
    res.on('close', clean);
  });
  res.on('close', () => { if (!res.writableFinished) child.kill(); });
}

function transcribe(req, res) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
  if (limited('t' + ip, PER_HOUR_TEXT)) return fail(res, 429, 'слишком много запросов на распознавание, попробуй через час');
  if (jobs >= MAX_JOBS) return fail(res, 503, 'сервер занят, попробуй через минуту');
  const parts = []; let size = 0, big = false;
  // 16 кГц, 16 бит: 32 КБ в секунду, 40 МБ хватает на 20 минут звука
  req.on('data', d => { size += d.length; if (size > 40e6) { big = true; parts.length = 0; } else if (!big) parts.push(d); });
  req.on('end', () => {
    if (big) return fail(res, 413, 'клип слишком длинный для распознавания (больше 20 минут)');
    jobs++;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-')), file = path.join(dir, 'a.wav');
    fs.writeFileSync(file, Buffer.concat(parts));
    execFile(PYTHON, [path.join(__dirname, 'transcribe.py'), file], { timeout: 900e3, maxBuffer: 16e6 }, (err, out, stderr) => {
      jobs--; fs.rm(dir, { recursive: true, force: true }, () => {});
      if (err) {
        console.error('whisper:', String(stderr || err.message).split('\n').slice(-8).join('\n'));
        const t = String(stderr || '') + String(err.message || '');
        const msg = err.signal === 'SIGKILL' ? 'не хватило памяти на сервере. Поставь WHISPER_MODEL=tiny или тариф Render от 2 ГБ'
          : /No module named|ModuleNotFound/i.test(t) ? 'на сервере не установлен faster-whisper (проверь Dockerfile)'
          : /huggingface|Max retries|ConnectionError|offline|Temporary failure/i.test(t) ? 'не удалось загрузить модель распознавания. Пересобери образ, модель скачивается при сборке'
          : err.killed ? 'распознавание заняло слишком много времени'
          : 'распознавание не сработало: ' + (String(stderr || '').split('\n').filter(Boolean).pop() || err.message).slice(0, 160);
        return fail(res, 502, msg);
      }
      res.writeHead(200, { 'content-type': 'application/json', 'x-smnsk': '1' }); res.end(out);
    });
  });
}

// /api/health: что стоит на сервере и сколько у него памяти, чтобы понять, почему не работает
function health(res) {
  const out = { ok: 1, cookies: hasCookies, proxy: !!process.env.PROXY, whisperModel: process.env.WHISPER_MODEL || 'base', ramMB: Math.round(os.totalmem() / 1048576) };
  for (const f of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try { const v = fs.readFileSync(f, 'utf8').trim(); if (/^\d+$/.test(v) && +v < 1e13) { out.limitMB = Math.round(+v / 1048576); break; } } catch {}
  }
  let left = 3;
  const done = () => { if (--left === 0) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out, null, 1)); } };
  execFile(YTDLP, ['--version'], { timeout: 20e3 }, (e, o) => { out.ytdlp = e ? 'не найден' : o.trim(); done(); });
  execFile('ffmpeg', ['-version'], { timeout: 20e3 }, (e, o) => { out.ffmpeg = e ? 'не найден' : o.split('\n')[0].slice(0, 40); done(); });
  execFile(PYTHON, ['-c', 'import faster_whisper as f;print(f.__version__)'], { timeout: 60e3 }, (e, o) => { out.whisper = e ? 'не найден' : o.trim(); done(); });
}

const profile = require('./profile.js');
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://local');
  if (await profile.handle(req, res, u)) return;
  if (u.pathname === '/api/ping') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":1}'); }
  if (u.pathname === '/api/health') return health(res);
  if (u.pathname === '/api/transcribe' && req.method === 'POST') return transcribe(req, res);
  if (u.pathname === '/api/get') return get(req, res, u.searchParams.get('url') || '');
  if (u.pathname === '/' || u.pathname === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log('smnskClip на порту ' + PORT));

if (process.env.AUTO === '1') require('./auto.js').start();
