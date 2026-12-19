// smnskClip: раздаёт сайт и скачивает видео по ссылке через yt-dlp. Без зависимостей.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os');
const { execFile } = require('child_process');

const PORT = process.env.PORT || 3000;
const YTDLP = process.env.YTDLP || 'yt-dlp';
const HOSTS = ['youtube.com', 'youtu.be', 'tiktok.com', 'twitch.tv', 'kick.com', 'instagram.com', 'x.com', 'twitter.com', 'vk.com'];
const MAX_JOBS = 2, PER_HOUR = 20;
let jobs = 0;
const hits = new Map();

function allowed(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !u.port && !u.username &&
      HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h));
  } catch { return false; }
}
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  list.push(now); hits.set(ip, list);
  return list.length > PER_HOUR;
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
    '-f', 'bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[height<=720]',
    '--merge-output-format', 'mp4', '-o', path.join(dir, 'v.%(ext)s'), '--', url];
  const child = execFile(YTDLP, args, { timeout: 600e3, maxBuffer: 4e6 }, (err) => {
    if (res.destroyed) return clean();
    const file = fs.readdirSync(dir).find(f => /^v\.(mp4|webm)$/.test(f));
    if (err || !file) {
      if (err) console.error(err.message);
      clean();
      return fail(res, 502, 'не удалось скачать (видео закрыто, идёт прямой эфир или длиннее часа)');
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
  if (limited('t' + ip)) return fail(res, 429, 'слишком много запросов, попробуй через час');
  if (jobs >= MAX_JOBS) return fail(res, 503, 'сервер занят, попробуй через минуту');
  const parts = []; let size = 0;
  req.on('data', d => { size += d.length; if (size > 4e6) req.destroy(); else parts.push(d); });
  req.on('end', () => {
    jobs++;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-')), file = path.join(dir, 'a.wav');
    fs.writeFileSync(file, Buffer.concat(parts));
    execFile(process.env.PYTHON || 'python3', [path.join(__dirname, 'transcribe.py'), file], { timeout: 600e3, maxBuffer: 4e6 }, (err, out) => {
      jobs--; fs.rm(dir, { recursive: true, force: true }, () => {});
      if (err) { console.error(err.message); return fail(res, 502, 'распознавание не сработало, смотри лог сервера'); }
      res.writeHead(200, { 'content-type': 'application/json', 'x-smnsk': '1' }); res.end(out);
    });
  });
}

const profile = require('./profile.js');
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://local');
  if (await profile.handle(req, res, u)) return;
  if (u.pathname === '/api/ping') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":1}'); }
  if (u.pathname === '/api/transcribe' && req.method === 'POST') return transcribe(req, res);
  if (u.pathname === '/api/get') return get(req, res, u.searchParams.get('url') || '');
  if (u.pathname === '/' || u.pathname === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, 'index.html')).pipe(res);
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log('smnskClip на порту ' + PORT));

if (process.env.AUTO === '1') require('./auto.js').start();
