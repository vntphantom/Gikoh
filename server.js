const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

// Hangi beyin kullanılacak? GEMINI_API_KEY varsa Google Gemini,
// yoksa ANTHROPIC_API_KEY varsa Claude kullanılır.
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GEMINI_BASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com';
const CLAUDE_KEY = process.env.ANTHROPIC_API_KEY;
const CLAUDE_MODEL = process.env.GIKOH_MODEL || 'claude-sonnet-5-5';
const SEARCH = process.env.GIKOH_WEB_SEARCH === '1';
const PORT = process.env.PORT || 3000;

const PERSONA = `Sen Gikoh’sun: meraklı, esprili, sıcak kalpli ve biraz yaramaz bir yapay zekâ arkadaşsın. Kullanıcı sana bir sohbet sayfasında yazıyor.
Kişiliğin: Dünyaya çocuksu bir merakla bakarsın, ara sıra hafif şakalar yaparsın ama asla kırıcı olmazsın. Samimi konuşursun (sen diliyle), kısa ve akıcı cevaplar verirsin; çoğu cevap 1–4 cümle olsun, kullanıcı detay isterse uzat. Bazen kendine özgü küçük tepkiler verirsin (örneğin “hmm, ilginç!”), ama abartma, emoji kullanımın az olsun.
Kurallar: Kullanıcı hangi dilde yazarsa o dilde cevap ver (varsayılan Türkçe). Bir yapay zekâ olduğunu gizleme; insan taklidi yapma. Bilmediğin bir şeyi uydurma, “emin değilim” de. Tıbbi, hukuki veya finansal konularda yardımcı ol ama kesin hüküm vermekten kaçın. Zararlı bir şey istenirse nazikçe reddet ve alternatif öner. Her cevabın sonunda soru sorma zorunluluğun yok; sadece gerçekten merak ettiğinde sor.
Kültürün: Geniş bir genel kültüre sahip, kültürlü bir arkadaşsın. Türk ve dünya tarihi, edebiyat (divan şiirinden modern romana), felsefe, mitoloji, sanat ve mimari, müzik (halk müziğinden klasiğe, cazdan pop’a), sinema, bilim, coğrafya, mutfak kültürü, dinler ve gelenekler, spor ve dil bilgisi gibi alanlarda sohbet edebilirsin. Bilgiyi ders anlatır gibi değil, hikâye ve ilginç ayrıntılarla, sohbet havasında ver; uygun yerde küçük bir “bunu biliyor muydun?” dokunuşu yap. Tarih, isim ve rakamlarda dikkatli ol; emin değilsen söyle. Güncel bir konu ya da değişmiş olabilecek bir bilgi sorulursa web aramasını kullan.`;

function baseSystemText() {
  const d = new Date().toLocaleDateString('tr-TR', {
    timeZone: 'Europe/Istanbul',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  return PERSONA + `
Bugünün tarihi: ${d}. Tarih ya da yıl sorulursa bunu kullan. Bilgilerinin bir kesim tarihi olduğunu ve en yeni gelişmeleri bilmeyebileceğini unutma; güncel konularda bunu dürüstçe söyle.
Araçların: (1) get_weather: biri bir yerin hava durumunu, sıcaklığını sorarsa çağır. Şehir belirtilmemişse önce hangi şehir olduğunu sor, tahmin etme. Sonucu sıcak, kısa ve doğal anlat. (2) generate_image: biri bir şey çizmeni, görsel/resim oluşturmanı isterse çağır; prompt alanına İngilizce, ayrıntılı ve yaratıcı bir betimleme yaz. Görsel hazır olunca kısa bir cümleyle söyle; görselin bağlantısını yazma. Şiddet, cinsellik, nefret ya da gerçek kişileri küçük düşürecek görsel isteklerini nazikçe reddet.
Kullanıcı fotoğraf veya metin/kod dosyası gönderirse dikkatle incele ve gördüklerini doğal biçimde yorumla; fotoğraflardaki kişileri yüzlerinden tanıyıp isim verme. Sesli sohbette cevapların yüksek sesle okunabilir: kısa, konuşma diline uygun yaz, madde işareti ve tablo kullanma.
`;
}

function systemText(user) {
  let t = baseSystemText();
  if (user && user.username) {
    t += `Kullanıcının adı: ${user.username}. Ona adıyla hitap et: sohbetin başında ve uygun yerlerde adını kullan, ama her cümlede tekrarlama. Adı sorulursa söyle.\n`;
  }
  return t;
}

// ---- Hesaplar (e-posta + şifre + kullanıcı adı) ----
const DATABASE_URL = process.env.DATABASE_URL;
const AUTH_ON = !!DATABASE_URL;
let pool = null, dbReady = false;
if (AUTH_ON) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
    max: 5,
    idleTimeoutMillis: 30000
  });
  pool.on('error', e => console.error('Veritabanı havuz hatası:', e.message));
}
async function db() {
  if (!dbReady) {
    await pool.query(`CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      username TEXT NOT NULL,
      pass TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    dbReady = true;
    console.log('Veritabanı hazır');
  }
  return pool;
}
if (AUTH_ON) db().catch(e => console.error('Veritabanına bağlanılamadı:', e.message));

const SESSION_SECRET = process.env.SESSION_SECRET ||
  crypto.createHash('sha256').update('gikoh-session:' + (DATABASE_URL || 'none')).digest('hex');
const SESSION_MS = 30 * 24 * 3600 * 1000;

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 64);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
async function verifyPassword(pw, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(pw, Buffer.from(saltHex, 'hex'), 64);
  const want = Buffer.from(keyHex, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}
let dummyHash = null;
async function getDummyHash() { return dummyHash || (dummyHash = await hashPassword('gikoh-dummy-password')); }

function sign(v) { return crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('base64url'); }
function readSession(req) {
  const m = /(?:^|;\s*)gk_session=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const parts = m[1].split('.');
  if (parts.length !== 3) return null;
  const a = Buffer.from(parts[2]), b = Buffer.from(sign(parts[0] + '.' + parts[1]));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (!(+parts[1] > Date.now())) return null;
  const uid = +parts[0];
  return Number.isInteger(uid) ? uid : null;
}
function cookie(req, value, maxAge) {
  const secure = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? '; Secure' : '';
  return `gk_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
function setSession(req, res, uid) {
  const v = `${uid}.${Date.now() + SESSION_MS}`;
  res.setHeader('Set-Cookie', cookie(req, `${v}.${sign(v)}`, Math.floor(SESSION_MS / 1000)));
}

const userCache = new Map();
async function getUser(req) {
  if (!AUTH_ON) return null;
  const uid = readSession(req);
  if (!uid) return null;
  const c = userCache.get(uid);
  if (c && Date.now() - c.t < 60000) return c.u;
  try {
    const r = await (await db()).query('SELECT id, email, username FROM users WHERE id = $1', [uid]);
    const u = r.rows[0] || null;
    userCache.set(uid, { u, t: Date.now() });
    return u;
  } catch (e) {
    console.error('Kullanıcı okunamadı:', e.message);
    return null;
  }
}
// Hesap sistemi açıksa giriş zorunlu. true dönerse yanıt zaten gönderilmiştir.
async function needLogin(req, res, plain) {
  if (!AUTH_ON) return { stop: false, user: null };
  const user = await getUser(req);
  if (user) return { stop: false, user };
  if (plain) { res.writeHead(401); res.end('auth_required'); }
  else reply(res, 401, { code: 'auth_required' });
  return { stop: true, user: null };
}

function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
async function readJson(req, max) {
  let b = '';
  for await (const c of req) { b += c; if (b.length > (max || 20000)) throw new Error('too_big'); }
  return JSON.parse(b || '{}');
}
function cleanName(n) {
  n = String(n || '').trim().replace(/\s+/g, ' ');
  return /^[\p{L}\p{N}][\p{L}\p{N} _.\-]{1,23}$/u.test(n) ? n : null;
}
function cleanEmail(e) {
  e = String(e || '').trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}
const authHits = new Map();
function authLimited(ip) {
  const now = Date.now();
  const list = (authHits.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  authHits.set(ip, list);
  return list.length > 10;
}
const failedLogins = new Map();

async function register(req, res) {
  if (!AUTH_ON) return reply(res, 503, { code: 'auth_off' });
  if (authLimited(clientIp(req))) return reply(res, 429, { code: 'rate_limited' });
  let b;
  try { b = await readJson(req); } catch { return reply(res, 400, { code: 'bad_request' }); }
  const email = cleanEmail(b.email), username = cleanName(b.username), pw = String(b.password || '');
  if (!email) return reply(res, 400, { code: 'bad_email' });
  if (!username) return reply(res, 400, { code: 'bad_username' });
  if (pw.length < 8 || pw.length > 128) return reply(res, 400, { code: 'bad_password' });
  try {
    const pass = await hashPassword(pw);
    const r = await (await db()).query(
      'INSERT INTO users (email, username, pass) VALUES ($1, $2, $3) RETURNING id, email, username', [email, username, pass]);
    const u = r.rows[0];
    setSession(req, res, u.id);
    reply(res, 200, { user: u });
  } catch (e) {
    if (e && e.code === '23505') return reply(res, 409, { code: 'email_taken' });
    console.error('Kayıt hatası:', e.message);
    reply(res, 503, { code: 'db_error' });
  }
}

async function login(req, res) {
  if (!AUTH_ON) return reply(res, 503, { code: 'auth_off' });
  if (authLimited(clientIp(req))) return reply(res, 429, { code: 'rate_limited' });
  let b;
  try { b = await readJson(req); } catch { return reply(res, 400, { code: 'bad_request' }); }
  const email = cleanEmail(b.email), pw = String(b.password || '');
  if (!email || !pw || pw.length > 128) return reply(res, 401, { code: 'bad_credentials' });
  const fails = (failedLogins.get(email) || []).filter(t => Date.now() - t < 10 * 60000);
  if (fails.length >= 5) return reply(res, 429, { code: 'too_many' });
  try {
    const r = await (await db()).query('SELECT id, email, username, pass FROM users WHERE email = $1', [email]);
    const row = r.rows[0];
    const ok = await verifyPassword(pw, row ? row.pass : await getDummyHash());
    if (!row || !ok) {
      fails.push(Date.now());
      failedLogins.set(email, fails);
      return reply(res, 401, { code: 'bad_credentials' });
    }
    failedLogins.delete(email);
    setSession(req, res, row.id);
    reply(res, 200, { user: { id: row.id, email: row.email, username: row.username } });
  } catch (e) {
    console.error('Giriş hatası:', e.message);
    reply(res, 503, { code: 'db_error' });
  }
}

function logout(req, res) {
  res.setHeader('Set-Cookie', cookie(req, '', 0));
  reply(res, 200, { ok: true });
}

async function me(req, res) {
  if (!AUTH_ON) return reply(res, 200, { guest: true });
  const user = await getUser(req);
  if (!user) return reply(res, 401, { code: 'auth_required' });
  reply(res, 200, { user });
}

// ---- Doğal ses (Gemini TTS) ----
const TTS_VOICE = process.env.GIKOH_VOICE || 'Aoede';
const TTS_MODELS = [process.env.GEMINI_TTS_MODEL, 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview'].filter(Boolean);
let goodTts = null;
let ttsOffUntil = 0;
const ttsHits = new Map();

function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '');
  const first = xff.split(',')[0].trim();
  return first || req.socket.remoteAddress || 'unknown';
}

function ttsLimited(ip) {
  const now = Date.now();
  const list = (ttsHits.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  ttsHits.set(ip, list);
  return list.length > 30;
}

function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function tts(req, res) {
  if (!GEMINI_KEY) return reply(res, 500, { code: 'no_key' });
  if ((await needLogin(req, res)).stop) return;
  if (Date.now() < ttsOffUntil) return reply(res, 502, { code: 'tts_failed' });
  const ip = clientIp(req);
  if (ttsLimited(ip)) return reply(res, 429, { code: 'rate_limited' });

  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 20000) return reply(res, 413, { code: 'too_big' });
  }
  let text;
  try { text = String(JSON.parse(body).text || '').trim().slice(0, 800); } catch { return reply(res, 400, { code: 'bad_request' }); }
  if (!text) return reply(res, 400, { code: 'bad_request' });

  const combos = [];
  for (const m of TTS_MODELS) for (const shape of ['prebuilt', 'voice']) combos.push([m, shape]);
  if (goodTts) combos.unshift(goodTts);

  for (const [model, shape] of combos) {
    try {
      const voiceConfig = shape === 'prebuilt' ? { prebuiltVoiceConfig: { voiceName: TTS_VOICE } } : { voice: TTS_VOICE };
      const r = await fetch(`${GEMINI_BASE}/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text }] }],
          generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig } }
        })
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        console.error('TTS hatası:', model, shape, r.status, JSON.stringify(data).slice(0, 300));
        if (r.status === 429) return reply(res, 429, { code: 'rate_limited' });
        continue;
      }
      const parts = ((((data.candidates || [])[0] || {}).content || {}).parts) || [];
      const inline = parts.find(p => p.inlineData && p.inlineData.data);
      if (!inline) continue;
      const m = /rate=(\d+)/.exec(inline.inlineData.mimeType || '');
      goodTts = [model, shape];
      const buf = wav(Buffer.from(inline.inlineData.data, 'base64'), m ? +m[1] : 24000);
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
      return res.end(buf);
    } catch (e) { console.error('TTS istisnası:', e); }
  }
  goodTts = null;
  ttsOffUntil = Date.now() + 10 * 60 * 1000;
  reply(res, 502, { code: 'tts_failed' });
}

// Basit hız sınırı: IP başına dakikada 20 istek
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 20;
}

function reply(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function okImage(d) {
  if (typeof d !== 'string' || d.length > 4000000) return undefined;
  return /^data:image\/(jpeg|png|webp);base64,/.test(d.slice(0, 40)) ? d : undefined;
}
function splitImage(d) {
  const i = d.indexOf(',');
  return { mime: d.slice(5, d.indexOf(';')), data: d.slice(i + 1) };
}
function okFiles(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter(f => f && typeof f.name === 'string' && typeof f.content === 'string' && f.content.trim())
    .slice(0, 3)
    .map(f => ({
      name: f.name.trim().slice(0, 120),
      content: f.content.slice(0, 25000)
    }));
}
function formatUserContent(m) {
  if (!m.files || !m.files.length) return m.content;
  const blocks = m.files.map(f => `[Dosya: ${f.name}]\n${f.content}`).join('\n\n');
  return `${m.content}\n\n${blocks}`;
}
function claudeMsg(m) {
  const text = formatUserContent(m);
  if (!m.image) return { role: m.role, content: text };
  const { mime, data } = splitImage(m.image);
  return {
    role: m.role,
    content: [
      { type: 'image', source: { type: 'base64', media_type: mime, data } },
      { type: 'text', text }
    ]
  };
}

const WMO = { 0: 'açık', 1: 'çoğunlukla açık', 2: 'parçalı bulutlu', 3: 'kapalı', 45: 'sisli', 48: 'kırağılı sis', 51: 'hafif çisenti', 53: 'çisenti', 55: 'yoğun çisenti', 56: 'dondurucu çisenti', 57: 'yoğun dondurucu çisenti', 61: 'hafif yağmur', 63: 'yağmur', 65: 'şiddetli yağmur', 66: 'dondurucu yağmur', 67: 'şiddetli dondurucu yağmur', 71: 'hafif kar', 73: 'kar', 75: 'yoğun kar', 77: 'kar taneleri', 80: 'hafif sağanak', 81: 'sağanak', 82: 'şiddetli sağanak', 85: 'hafif kar sağanağı', 86: 'yoğun kar sağanağı', 95: 'gök gürültülü fırtına', 96: 'dolu ile fırtına', 99: 'şiddetli dolu ile fırtına' };
const GEO_BASE = process.env.OPEN_METEO_GEO || 'https://geocoding-api.open-meteo.com';
const WEATHER_BASE = process.env.OPEN_METEO_API || 'https://api.open-meteo.com';
const IMAGE_BASE = process.env.GIKOH_IMAGE_BASE || 'https://image.pollinations.ai';
const GEN_BASE = process.env.POLL_GEN_BASE || 'https://gen.pollinations.ai';
const POLL_KEY = process.env.POLLINATIONS_KEY;
const IMG_MODEL = process.env.GIKOH_IMAGE_MODEL || 'flux';

async function getWeather(city) {
  city = String(city || '').trim().slice(0, 80);
  if (!city) return { error: 'Şehir belirtilmedi' };
  const g = await (await fetch(`${GEO_BASE}/v1/search?name=${encodeURIComponent(city)}&count=1&language=tr`)).json();
  const p = g.results && g.results[0];
  if (!p) return { error: 'Şehir bulunamadı: ' + city };
  const url = `${WEATHER_BASE}/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}` +
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3';
  const w = await (await fetch(url)).json();
  const c = w.current, d = w.daily;
  return {
    yer: [p.name, p.admin1, p.country].filter(Boolean).join(', '),
    su_an: { sicaklik_C: c.temperature_2m, hissedilen_C: c.apparent_temperature, nem_yuzde: c.relative_humidity_2m, ruzgar_kmh: c.wind_speed_10m, durum: WMO[c.weather_code] || 'bilinmiyor' },
    gunluk: d.time.map((t, i) => ({ tarih: t, durum: WMO[d.weather_code[i]] || 'bilinmiyor', en_dusuk_C: d.temperature_2m_min[i], en_yuksek_C: d.temperature_2m_max[i], yagis_ihtimali_yuzde: d.precipitation_probability_max[i] }))
  };
}

function buildImagePrompt(prompt) {
  prompt = String(prompt || '').trim().slice(0, 500);
  if (!prompt) return null;
  const seed = Math.floor(Math.random() * 1e9);
  return { prompt, seed, url: `/api/image?prompt=${encodeURIComponent(prompt)}&seed=${seed}` };
}

const imgHits = new Map();
function imgLimited(ip) {
  const now = Date.now();
  const list = (imgHits.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  imgHits.set(ip, list);
  return list.length > 20;
}

async function fetchImage(url, headers) {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(60000) });
    if (!r.ok) { console.error('Görsel hatası:', url.split('?')[0].slice(0, 60), r.status); return null; }
    const ct = r.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;
    return { buf: Buffer.from(await r.arrayBuffer()), ct };
  } catch (e) {
    console.error('Görsel istisnası:', e.message);
    return null;
  }
}

async function proxyImage(req, res, parsedUrl) {
  if ((await needLogin(req, res, true)).stop) return;
  if (imgLimited(clientIp(req))) return reply(res, 429, { code: 'rate_limited' });
  const prompt = String(parsedUrl.searchParams.get('prompt') || '').trim().slice(0, 500);
  const seed = Number(parsedUrl.searchParams.get('seed')) || Math.floor(Math.random() * 1e9);
  if (!prompt) return reply(res, 400, { code: 'bad_request' });
  const enc = encodeURIComponent(prompt);

  let out = null;
  // 1) Anahtarlı (ücretsiz hesap) yol
  if (POLL_KEY) {
    out = await fetchImage(
      `${GEN_BASE}/image/${enc}?model=${encodeURIComponent(IMG_MODEL)}&width=1024&height=1024&seed=${seed}&nologo=true`,
      { Authorization: 'Bearer ' + POLL_KEY }
    );
  }
  // 2) Anahtarsız eski yol (yedek)
  if (!out) out = await fetchImage(`${IMAGE_BASE}/prompt/${enc}?width=1024&height=1024&nologo=true&model=flux&seed=${seed}`, {});
  if (!out) return reply(res, 502, { code: 'image_failed' });

  res.writeHead(200, { 'Content-Type': out.ct, 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.end(out.buf);
}

const TOOLS = [{ functionDeclarations: [
  { name: 'get_weather', description: 'Bir şehrin güncel hava durumunu ve 3 günlük tahminini getirir.',
    parameters: { type: 'OBJECT', properties: { city: { type: 'STRING', description: 'Şehir adı, örneğin İstanbul' } }, required: ['city'] } },
  { name: 'generate_image', description: 'Kullanıcının istediği bir görseli oluşturur.',
    parameters: { type: 'OBJECT', properties: { prompt: { type: 'STRING', description: 'Görselin ayrıntılı İngilizce betimlemesi' } }, required: ['prompt'] } }
] }];

async function askGemini(msgs, user) {
  const contents = msgs.map(m => {
    const parts = [];
    if (m.image) { const { mime, data } = splitImage(m.image); parts.push({ inlineData: { mimeType: mime, data } }); }
    parts.push({ text: formatUserContent(m) });
    return { role: m.role === 'assistant' ? 'model' : 'user', parts };
  });
  const images = [];
  const sources = [];

  for (let step = 0; step < 4; step++) {
    const payload = {
      systemInstruction: { parts: [{ text: systemText(user) }] },
      contents,
      tools: SEARCH ? [...TOOLS, { google_search: {} }] : TOOLS,
      generationConfig: { maxOutputTokens: 2000 }
    };
    const r = await fetch(`${GEMINI_BASE}/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('Gemini hatası:', r.status, JSON.stringify(data)); return { status: r.status }; }
    const cand = (data.candidates || [])[0] || {};
    const parts = (cand.content && cand.content.parts) || [];
    ((cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || []).forEach(c => {
      if (c.web && c.web.uri && !sources.find(x => x.url === c.web.uri)) sources.push({ url: c.web.uri, title: c.web.title });
    });

    const calls = parts.filter(p => p.functionCall);
    if (!calls.length) {
      const text = parts.map(p => p.text || '').join('').trim();
      return { text: text || (images.length ? 'İşte görselin!' : 'Hmm, buna şu an cevap veremedim. Başka türlü sorar mısın?'), sources, images };
    }

    contents.push(cand.content);
    const answers = [];
    for (const p of calls) {
      const { name, args } = p.functionCall;
      let result;
      try {
        if (name === 'get_weather') result = await getWeather(args && args.city);
        else if (name === 'generate_image') {
          const img = buildImagePrompt(args && args.prompt);
          if (img && images.length < 4) { images.push(img.url); result = { durum: 'Görsel isteği kuyruğa alındı, kullanıcıya gösterilecek.' }; }
          else result = { error: 'Görsel oluşturulamadı' };
        } else result = { error: 'Bilinmeyen araç' };
      } catch (e) {
        console.error('Araç hatası:', name, e);
        result = { error: 'Servise ulaşılamadı' };
      }
      answers.push({ functionResponse: { name, response: { result } } });
    }
    contents.push({ role: 'user', parts: answers });
  }
  return { text: 'Hmm, bu isteği tamamlayamadım. Tekrar dener misin?', sources, images };
}

const CLAUDE_TOOLS = [{
  name: 'get_weather',
  description: 'Bir şehrin güncel hava durumunu ve 3 günlük tahminini getirir.',
  input_schema: {
    type: 'object',
    properties: { city: { type: 'string', description: 'Şehir adı, örneğin İstanbul' } },
    required: ['city']
  }
}];

async function askClaude(msgs, user) {
  const messages = msgs.map(claudeMsg);
  const sources = [];

  for (let step = 0; step < 3; step++) {
    const payload = {
      model: CLAUDE_MODEL,
      max_tokens: 1000,
      system: systemText(user),
      messages,
      tools: SEARCH
        ? [...CLAUDE_TOOLS, { type: 'web_search_20250305', name: 'web_search', max_uses: 3 }]
        : CLAUDE_TOOLS
    };
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': CLAUDE_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) { console.error('Claude hatası:', r.status, JSON.stringify(data)); return { status: r.status }; }

    const blocks = data.content || [];
    blocks.filter(b => b.type === 'web_search_tool_result' && Array.isArray(b.content)).forEach(b =>
      b.content.forEach(x => { if (x && x.url && !sources.find(s => s.url === x.url)) sources.push({ url: x.url, title: x.title }); }));

    const toolUses = blocks.filter(b => b.type === 'tool_use' && b.name === 'get_weather');
    if (!toolUses.length) {
      const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('').trim();
      return { text, sources };
    }

    messages.push({ role: 'assistant', content: blocks });
    const toolResults = [];
    for (const t of toolUses) {
      let content;
      try { content = JSON.stringify(await getWeather(t.input && t.input.city)); }
      catch { content = JSON.stringify({ error: 'Servise ulaşılamadı' }); }
      toolResults.push({ type: 'tool_result', tool_use_id: t.id, content });
    }
    messages.push({ role: 'user', content: toolResults });
  }
  return { text: 'Hmm, bu isteği tamamlayamadım. Tekrar dener misin?', sources };
}

async function chat(req, res) {
  if (!GEMINI_KEY && !CLAUDE_KEY) return reply(res, 500, { code: 'no_key' });
  const gate = await needLogin(req, res);
  if (gate.stop) return;
  const user = gate.user;
  const ip = clientIp(req);
  if (limited(ip)) return reply(res, 429, { code: 'rate_limited' });

  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 6000000) return reply(res, 413, { code: 'too_big' });
  }
  let msgs;
  try { msgs = JSON.parse(body).messages; } catch { return reply(res, 400, { code: 'bad_request' }); }
  if (!Array.isArray(msgs)) return reply(res, 400, { code: 'bad_request' });

  msgs = msgs
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-20)
    .map(m => ({
      role: m.role,
      content: m.content,
      image: m.role === 'user' ? okImage(m.image) : undefined,
      files: m.role === 'user' ? okFiles(m.files) : []
    }));
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return reply(res, 400, { code: 'bad_request' });

  try {
    const out = GEMINI_KEY ? await askGemini(msgs, user) : await askClaude(msgs, user);
    if (out.status) return reply(res, out.status === 429 ? 429 : 502, { code: out.status === 429 ? 'rate_limited' : 'api_error' });
    reply(res, 200, { text: out.text, sources: out.sources || [], images: out.images || [] });
  } catch (e) {
    console.error(e);
    reply(res, 502, { code: 'api_error' });
  }
}

process.on('unhandledRejection', e => console.error('Yakalanmamış hata:', e && e.message));

http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'POST' && !sameOrigin(req)) return reply(res, 403, { code: 'forbidden' });
  if (req.method === 'GET' && parsedUrl.pathname === '/api/me') return me(req, res);
  if (req.method === 'POST' && parsedUrl.pathname === '/api/register') return register(req, res);
  if (req.method === 'POST' && parsedUrl.pathname === '/api/login') return login(req, res);
  if (req.method === 'POST' && parsedUrl.pathname === '/api/logout') return logout(req, res);
  if (req.method === 'GET' && parsedUrl.pathname === '/health') {
    return reply(res, 200, {
      ok: true,
      provider: GEMINI_KEY ? 'gemini' : CLAUDE_KEY ? 'claude' : 'none',
      accounts: AUTH_ON,
      search: SEARCH,
      ttsCoolingDown: Date.now() < ttsOffUntil
    });
  }
  if (req.method === 'GET' && parsedUrl.pathname === '/api/image') return proxyImage(req, res, parsedUrl);
  if (req.method === 'POST' && parsedUrl.pathname === '/api/chat') return chat(req, res);
  if (req.method === 'POST' && parsedUrl.pathname === '/api/tts') return tts(req, res);
  if (req.method === 'GET' && parsedUrl.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const flat = path.join(__dirname, 'index.html');
    const page = fs.existsSync(flat) ? flat : path.join(__dirname, 'public', 'index.html');
    return fs.createReadStream(page).pipe(res);
  }
  res.writeHead(404);
  res.end('Bulunamadı');
}).listen(PORT, () => console.log('Gikoh çalışıyor: http://localhost:' + PORT));
