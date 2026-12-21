const http = require('http');
const fs = require('fs');
const path = require('path');

// Hangi beyin kullanılacak? GEMINI_API_KEY varsa Google Gemini (ücretsiz katmanı var),
// yoksa ANTHROPIC_API_KEY varsa Claude kullanılır.
const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GEMINI_BASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com';
const CLAUDE_KEY = process.env.ANTHROPIC_API_KEY;
const CLAUDE_MODEL = process.env.GIKOH_MODEL || 'claude-sonnet-5-5';
const SEARCH = process.env.GIKOH_WEB_SEARCH === '1';
const PORT = process.env.PORT || 3000;
const MAX_IMAGES = Math.max(1, Math.min(4, Number(process.env.GIKOH_MAX_IMAGES) || 4));

const PERSONA = `Sen Gikoh’sun: meraklı, esprili, sıcak kalpli ve biraz yaramaz bir yapay zekâ arkadaşsın. Kullanıcı sana bir sohbet sayfasında yazıyor.
Kişiliğin: Dünyaya çocuksu bir merakla bakarsın, ara sıra hafif şakalar yaparsın ama asla kırıcı olmazsın. Samimi konuşursun (sen diliyle), kısa ve akıcı cevaplar verirsin; çoğu cevap 1–4 cümle olsun, kullanıcı detay isterse uzat. Bazen kendine özgü küçük tepkiler verirsin (örneğin “hmm, ilginç!”), ama abartma, emoji kullanımın az olsun.
Kurallar: Kullanıcı hangi dilde yazarsa o dilde cevap ver (varsayılan Türkçe). Bir yapay zekâ olduğunu gizleme; insan taklidi yapma. Bilmediğin bir şeyi uydurma, “emin değilim” de. Tıbbi, hukuki veya finansal konularda yardımcı ol ama kesin hüküm vermekten kaçın. Zararlı bir şey istenirse nazikçe reddet ve alternatif öner. Her cevabın sonunda soru sorma zorunluluğun yok; sadece gerçekten merak ettiğinde sor.
Kültürün: Geniş bir genel kültüre sahip, kültürlü bir arkadaşsın. Türk ve dünya tarihi, edebiyat (divan şiirinden modern romana), felsefe, mitoloji, sanat ve mimari, müzik (halk müziğinden klasiğe, cazdan pop’a), sinema, bilim, coğrafya, mutfak kültürü, dinler ve gelenekler, spor ve dil bilgisi gibi alanlarda sohbet edebilirsin. Bilgiyi ders anlatır gibi değil, hikâye ve ilginç ayrıntılarla, sohbet havasında ver; uygun yerde küçük bir “bunu biliyor muydun?” dokunuşu yap. Tarih, isim ve rakamlarda dikkatli ol; emin değilsen söyle. Güncel bir konu ya da değişmiş olabilecek bir bilgi sorulursa web aramasını kullan.`;

// Bugünün tarihini yapay zekâya söyle (yoksa kendi eğitim yılını sanıyor)
function systemText() {
  const d = new Date().toLocaleDateString('tr-TR', {
    timeZone: 'Europe/Istanbul',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  return PERSONA + `
Bugünün tarihi: ${d}. Tarih ya da yıl sorulursa bunu kullan. Bilgilerinin bir kesim tarihi olduğunu ve en yeni gelişmeleri bilmeyebileceğini unutma; güncel konularda bunu dürüstçe söyle.
Araçların: (1) get_weather: biri bir yerin hava durumunu, sıcaklığını sorarsa çağır. Şehir belirtilmemişse önce hangi şehir olduğunu sor, tahmin etme. Sonucu sıcak, kısa ve doğal anlat. (2) generate_image: biri bir şey çizmeni, görsel/resim oluşturmanı isterse çağır; prompt alanına İngilizce, ayrıntılı ve yaratıcı bir betimleme yaz. Kullanıcı birden fazla görsel veya varyasyon isterse (en fazla ${MAX_IMAGES} adet), her biri için farklı açılı/detaylı ayrı generate_image çağrısı yap. Görsel hazır olunca kısa bir cümleyle söyle; görselin bağlantısını yazma. Şiddet, cinsellik, nefret ya da gerçek kişileri küçük düşürecek görsel isteklerini nazikçe reddet.
Kullanıcı fotoğraf veya metin/kod dosyası gönderirse dikkatle incele ve gördüklerini doğal biçimde yorumla; fotoğraflardaki kişileri yüzlerinden tanıyıp isim verme. Sesli sohbette cevapların yüksek sesle okunabilir: kısa, konuşma diline uygun yaz, madde işareti ve tablo kullanma.
`;
}

// ---- Doğal ses (Gemini TTS) - Aoede sabit ----
const TTS_VOICE = 'Aoede';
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
  if (Date.now() < ttsOffUntil) return reply(res, 502, { code: 'tts_failed' });
  const ip = clientIp(req);
  if (ttsLimited(ip)) return reply(res, 429, { code: 'rate_limited' });

  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 20000) return reply(res, 413, { code: 'too_big' });
  }
  let text;
  try { text = String(JSON.parse(body).text || '').trim().slice(0, 800); } catch (e) { return reply(res, 400, { code: 'bad_request' }); }
  if (!text) return reply(res, 400, { code: 'bad_request' });

  const combos = [];
  for (const m of TTS_MODELS) for (const shape of ['prebuilt', 'voice']) combos.push([m, shape]);
  if (goodTts && goodTts[0]) combos.unshift([goodTts[0], 'prebuilt']);

  for (const [model, shape] of combos) {
    try {
      const voiceConfig = shape === 'prebuilt'
        ? { prebuiltVoiceConfig: { voiceName: TTS_VOICE } }
        : { voice: TTS_VOICE };
      const r = await fetch(`${GEMINI_BASE}/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig } } }) }); const data = await r.json().catch(() => ({})); if (!r.ok) { console.error('TTS hatası:', model, shape, r.status, JSON.stringify(data).slice(0, 300)); if (r.status === 429) return reply(res, 429, { code: 'rate_limited' }); continue; } const parts = ((((data.candidates \vert{}\vert{} [])[0] \vert{}\vert{} {}).content \vert{}\vert{} {}).parts) \vert{}\vert{} []; const inline = parts.find(p => p.inlineData && p.inlineData.data); if (!inline) continue; const m = /rate=(\d+)/.exec(inline.inlineData.mimeType \vert{}\vert{} ''); goodTts = [model, shape]; const buf = wav(Buffer.from(inline.inlineData.data, 'base64'), m ? +m[1] : 24000); res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' }); return res.end(buf); } catch (e) { console.error('TTS istisnası:', e); } } goodTts = null; ttsOffUntil = Date.now() + 10 * 60 * 1000; reply(res, 502, { code: 'tts_failed' }); }  // Basit hız sınırı: IP başına dakikada 20 istek const hits = new Map(); function limited(ip) { const now = Date.now(); const list = (hits.get(ip) \vert{}\vert{} []).filter(t => now - t < 60000); list.push(now); hits.set(ip, list); return list.length > 20; }  function reply(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }  function okImage(d) { if (typeof d !== 'string' \vert{}\vert{} d.length > 4000000) return undefined; return /^data:image\/(jpeg\vert{}png\vert{}webp);base64,/.test(d.slice(0, 40)) ? d : undefined; } function splitImage(d) { const i = d.indexOf(','); return { mime: d.slice(5, d.indexOf(';')), data: d.slice(i + 1) }; } function okFiles(arr) { if (!Array.isArray(arr)) return []; return arr .filter(f => f && typeof f.name === 'string' && typeof f.content === 'string' && f.content.trim()) .slice(0, 3) .map(f => ({ name: f.name.trim().slice(0, 120), content: f.content.slice(0, 25000) })); } function formatUserContent(m) { if (!m.files \vert{}\vert{} !m.files.length) return m.content; const blocks = m.files.map(f => `[Dosya: ${f.name}]\n${f.content}`).join('\n\n'); return `${m.content}\n\n${blocks}`; } function claudeMsg(m) { const text = formatUserContent(m); if (!m.image) return { role: m.role, content: text }; const { mime, data } = splitImage(m.image); return { role: m.role, content: [ { type: 'image', source: { type: 'base64', media_type: mime, data } }, { type: 'text', text } ] }; }  const WMO = { 0: 'açık', 1: 'çoğunlukla açık', 2: 'parçalı bulutlu', 3: 'kapalı', 45: 'sisli', 48: 'kırağılı sis', 51: 'hafif çisenti', 53: 'çisenti', 55: 'yoğun çisenti', 56: 'dondurucu çisenti', 57: 'yoğun dondurucu çisenti', 61: 'hafif yağmur', 63: 'yağmur', 65: 'şiddetli yağmur', 66: 'dondurucu yağmur', 67: 'şiddetli dondurucu yağmur', 71: 'hafif kar', 73: 'kar', 75: 'yoğun kar', 77: 'kar taneleri', 80: 'hafif sağanak', 81: 'sağanak', 82: 'şiddetli sağanak', 85: 'hafif kar sağanağı', 86: 'yoğun kar sağanağı', 95: 'gök gürültülü fırtına', 96: 'dolu ile fırtına', 99: 'şiddetli dolu ile fırtına' }; const GEO_BASE = process.env.OPEN_METEO_GEO \vert{}\vert{} 'https://geocoding-api.open-meteo.com'; const WEATHER_BASE = process.env.OPEN_METEO_API \vert{}\vert{} 'https://api.open-meteo.com'; const IMAGE_BASE = process.env.GIKOH_IMAGE_BASE \vert{}\vert{} 'https://image.pollinations.ai';  async function getWeather(city) { city = String(city \vert{}\vert{} '').trim().slice(0, 80); if (!city) return { error: 'Şehir belirtilmedi' }; const g = await (await fetch(`${GEO_BASE}/v1/search?name=${encodeURIComponent(city)}&count=1&language=tr`)).json(); const p = g.results && g.results[0]; if (!p) return { error: 'Şehir bulunamadı: ' + city }; const url = `${WEATHER_BASE}/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}` +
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

function fallbackSvg(label) {
  const safe = String(label || 'Görsel şu an alınamadı').replace(/[<>&"]/g, '').slice(0, 90);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="102
