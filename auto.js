// Автопилот smnskClip: новые записи стримов -> лучшие моменты -> вертикальные клипы -> публикация.
const fs = require('fs'), path = require('path'), os = require('os');
const { execFile } = require('child_process');
const run = (cmd, args, opts = {}) => new Promise((ok, no) =>
  execFile(cmd, args, { maxBuffer: 64e6, timeout: 3600e3, ...opts }, (e, out) => e ? no(e) : ok(out)));

const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const YTDLP = process.env.YTDLP || 'yt-dlp';
const TG_API = process.env.TG_API || 'https://api.telegram.org';
const AD = /промокод|спонсор|реклам|по ссылке|в описании|букмекер|казино|ставк[аиу]|скидк/i;

function config() {
  const file = process.env.CONFIG || path.join(__dirname, 'config.json');
  return { channels: [], everyMinutes: 30, clips: 3, length: 30, subtitles: true, banner: '', publish: ['telegram'],
    youtubePrivacy: 'private', title: '{title} #shorts', ...JSON.parse(fs.readFileSync(file, 'utf8')) };
}
const stateFile = () => path.join(DATA, 'state.json');
const state = () => { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return { done: [], sent: [] }; } };
const save = s => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(s)); };

async function latest(url) {
  const j = JSON.parse(await run(YTDLP, ['--flat-playlist', '--playlist-end', '1', '-J', '--', url]));
  const e = (j.entries || [j])[0];
  return e && { id: String(e.id), url: e.webpage_url || e.url, title: e.title || 'Стрим' };
}

async function loudness(file) {
  const out = await run('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-af',
    'aresample=8000,asetnsamples=8000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-', '-f', 'null', '-']);
  return [...out.matchAll(/RMS_level=(-?[\d.]+|-inf)/g)].map(m => m[1] === '-inf' ? -90 : Math.max(-90, +m[1]));
}

// всплески относительно «нормы» за соседние пять минут
function moments(db, len, count) {
  const spike = db.map((v, i) => {
    const near = db.slice(Math.max(0, i - 150), i + 150).sort((a, b) => a - b);
    return Math.max(0, v - near[Math.floor(near.length / 2)] - 3);
  });
  const all = [];
  for (let i = 0; i + len <= db.length; i += 3) {
    all.push({ start: i, score: spike.slice(i, i + len).reduce((a, b) => a + b, 0) });
  }
  const picked = [];
  for (const c of all.sort((a, b) => b.score - a.score)) {
    if (picked.length >= count) break;
    if (picked.every(p => Math.abs(p.start - c.start) >= len)) picked.push(c);
  }
  return picked;
}

const stamp = t => { const c = Math.round(t * 100); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };
function ass(words) {
  const head = `[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV\nStyle: S,DejaVu Sans,82,&H00FFFFFF,&H00000000,-1,1,6,0,2,60,60,420\n\n[Events]\nFormat: Layer, Start, End, Style, Text\n`;
  const lines = [];
  for (let k = 0; k < words.length; k += 3) {
    const g = words.slice(k, k + 3);
    lines.push(`Dialogue: 0,${stamp(g[0].s)},${stamp(g.at(-1).e)},S,${g.map(w => w.w.replace(/[{}\\]/g, '')).join(' ')}`);
  }
  return head + lines.join('\n') + '\n';
}

async function speech(src, start, len, dir) {
  const wav = path.join(dir, 'a.wav');
  await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(start), '-t', String(len), '-i', src, '-vn', '-ac', '1', '-ar', '16000', wav]);
  return JSON.parse(await run(process.env.PYTHON || 'python3', [path.join(__dirname, 'transcribe.py'), wav]));
}

async function cut(src, start, len, dir, name, words, banner) {
  const out = path.join(dir, name);
  let graph = '[0:v]split[a][b];[a]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=8,scale=1080:1920[bg];' +
    '[b]scale=1080:1920:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2';
  if (words.length) { fs.writeFileSync(path.join(dir, 's.ass'), ass(words)); graph += ',ass=s.ass'; }
  const inputs = ['-ss', String(start), '-t', String(len), '-i', path.resolve(src)];
  if (banner) { inputs.push('-i', path.resolve(__dirname, banner)); graph += '[m];[1:v]scale=900:-1[bn];[m][bn]overlay=(W-w)/2:H-h-120'; }
  await run('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', graph + '[v]', '-map', '[v]', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '8M', '-bufsize', '16M', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', path.resolve(out)], { cwd: dir });
  if (fs.statSync(out).size < 10000) throw new Error('получился пустой клип');
  return out;
}

async function telegram(file, caption) {
  const token = process.env.TG_TOKEN, chat = process.env.TG_CHAT;
  if (!token || !chat) throw new Error('не заданы TG_TOKEN и TG_CHAT');
  if (fs.statSync(file).size > 50e6) throw new Error('клип больше 50 МБ, Telegram его не примет');
  const form = new FormData();
  form.set('chat_id', chat); form.set('caption', caption.slice(0, 1000)); form.set('supports_streaming', 'true');
  form.set('video', new Blob([fs.readFileSync(file)], { type: 'video/mp4' }), path.basename(file));
  const r = await fetch(`${TG_API}/bot${token}/sendVideo`, { method: 'POST', body: form });
  if (!r.ok) throw new Error('Telegram: ' + (await r.text()).slice(0, 200));
}

async function youtube(file, title, privacy) {
  const { YT_CLIENT_ID: id, YT_CLIENT_SECRET: secret, YT_REFRESH_TOKEN: refresh } = process.env;
  if (!id || !secret || !refresh) throw new Error('не заданы ключи YouTube');
  const t = await (await fetch('https://oauth2.googleapis.com/token', { method: 'POST',
    body: new URLSearchParams({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }) })).json();
  if (!t.access_token) throw new Error('YouTube не выдал доступ: ' + t.error);
  const body = fs.readFileSync(file);
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST', headers: { authorization: 'Bearer ' + t.access_token, 'content-type': 'application/json', 'x-upload-content-type': 'video/mp4' },
    body: JSON.stringify({ snippet: { title: title.slice(0, 100), categoryId: '20' }, status: { privacyStatus: privacy, selfDeclaredMadeForKids: false } }) });
  if (!init.ok) throw new Error('YouTube: ' + (await init.text()).slice(0, 200));
  const up = await fetch(init.headers.get('location'), { method: 'PUT', headers: { 'content-type': 'video/mp4' }, body });
  if (!up.ok) throw new Error('YouTube: ' + (await up.text()).slice(0, 200));
}

async function channel(cfg, ch) {
  const s = state(), video = await latest(ch.url);
  if (!video || s.done.includes(video.id)) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-'));
  try {
    console.log(`[${ch.name}] новая запись: ${video.title}`);
    await run(YTDLP, ['--no-playlist', '--match-filter', '!is_live', '--max-filesize', '4G', '-f', 'b[height<=720]/bv*[height<=720]+ba/b',
      '--merge-output-format', 'mp4', '-o', path.join(dir, 'src.%(ext)s'), '--', video.url], { timeout: 3 * 3600e3 });
    const found = fs.readdirSync(dir).find(f => f.startsWith('src.'));
    if (!found) return console.log(`[${ch.name}] эфир ещё идёт или файл слишком большой, попробую позже`);
    const src = path.join(dir, found);
    // берём с запасом: часть кандидатов отсеется из-за рекламы
    let made = 0;
    for (const m of moments(await loudness(src), cfg.length, cfg.clips * 2)) {
      if (made >= cfg.clips) break;
      let words = [];
      if (cfg.subtitles) words = await speech(src, m.start, cfg.length, dir).catch(e => { console.error('без субтитров:', e.message); return []; });
      if (AD.test(words.map(w => w.w).join(' '))) continue;
      const clip = await cut(src, m.start, cfg.length, dir, `${made + 1}.mp4`, words, cfg.banner);
      const title = cfg.title.replace('{title}', video.title).replace('{channel}', ch.name);
      for (const target of cfg.publish) {
        const key = `${video.id}:${m.start}:${target}`;
        if (s.sent.includes(key)) continue;
        try {
          if (target === 'telegram') await telegram(clip, title);
          else if (target === 'youtube') await youtube(clip, title, cfg.youtubePrivacy);
          else continue;
          s.sent.push(key); save(s);
          console.log(`[${ch.name}] клип ${made + 1} -> ${target}`);
        } catch (e) { console.error(`[${ch.name}] ${e.message}`); s.failed = true; }
      }
      made++;
    }
    // если что-то не отправилось, запись не помечается и будет обработана снова
    if (!s.failed) s.done.push(video.id);
    delete s.failed;
    s.done = s.done.slice(-500); s.sent = s.sent.slice(-2000); save(s);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

let busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const cfg = config();
    for (const ch of cfg.channels) await channel(cfg, ch).catch(e => console.error(`[${ch.name}] ${e.message}`));
  } catch (e) { console.error('настройки:', e.message); }
  busy = false;
}
function start() { tick(); setInterval(tick, Math.max(5, (() => { try { return config().everyMinutes; } catch { return 30; } })()) * 60e3); }
module.exports = { start, tick, moments };
if (require.main === module) process.argv.includes('--once') ? tick() : start();
