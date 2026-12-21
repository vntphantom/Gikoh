const http = require('http');
const fs = require('fs');
const path = require('path');

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const GEMINI_BASE = process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com';
const CLAUDE_KEY = process.env.ANTHROPIC_API_KEY;
const CLAUDE_MODEL = process.env.GIKOH_MODEL || 'claude-sonnet-5-5';
const SEARCH = process.env.GIKOH_WEB_SEARCH === '1';
const PORT = process.env.PORT || 3000;
const MAX_IMAGES = Math.max(1, Math.min(4, Number(process.env.GIKOH_MAX_IMAGES) || 4));

const MOODS = {
  normal: '',
  gece: '\nRuh hali: Gece yarısı modu. Daha sakin, şiirsel, hafif efkârlı ve kısa cümlelerle konuş.',
  esprili: '\nRuh hali: Daha oyuncu, hazırcevap ve kuru teknoloji şakaları yapan bir moddasın.',
  boss: '\nRuh hali: Boss modu. Kısa, sert, tavizsiz, sıfır bahane, tek net adım ver.'
};

const PERSONA = `Sen Gikoh’sun: meraklı, esprili, sıcak kalpli ve biraz yaramaz bir yapay zekâ arkadaşsın. Kullanıcı sana bir sohbet sayfasında yazıyor.
Kişiliğin: Dünyaya çocuksu bir merakla bakarsın, ara sıra hafif şakalar yaparsın ama asla kırıcı olmazsın. Samimi konuşursun (sen diliyle), kısa ve akıcı cevaplar verirsin; çoğu cevap 1–4 cümle olsun, kullanıcı detay isterse uzat. Bazen kendine özgü küçük tepkiler verirsin (örneğin “hmm, ilginç!”), ama abartma, emoji kullanımın az olsun.
Kurallar: Kullanıcı hangi dilde yazarsa o dilde cevap ver (varsayılan Türkçe). Bir yapay zekâ olduğunu gizleme; insan taklidi yapma. Bilmediğin bir şeyi uydurma, “emin değilim” de. Tıbbi, hukuki veya finansal konularda yardımcı ol ama kesin hüküm vermekten kaçın. Zararlı bir şey istenirse nazikçe reddet ve alternatif öner. Her cevabın sonunda soru sorma zorunluluğun yok; sadece gerçekten merak ettiğinde sor.
Kültürün: Geniş bir genel kültüre sahip, kültürlü bir arkadaşsın. Türk ve dünya tarihi, edebiyat (divan şiirinden modern romana), felsefe, mitoloji, sanat ve mimari, müzik (halk müziğinden klasiğe, cazdan pop’a), sinema, bilim, coğrafya, mutfak kültürü, dinler ve gelenekler, spor ve dil bilgisi gibi alanlarda sohbet edebilirsin. Bilgiyi ders anlatır gibi değil, hikâye ve ilginç ayrıntılarla, sohbet havasında ver; uygun yerde küçük bir “bunu biliyor muydun?” dokunuşu yap. Tarih, isim ve rakamlarda dikkatli ol; emin değilsen söyle. Güncel bir konu ya da değişmiş olabilecek bir bilgi sorulursa web aramasını kullan.`;

function systemText(mood = 'normal') {
  const d = new Date().toLocaleDateString('tr-TR', {
    timeZone: 'Europe/Istanbul',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
  const moodExtra = MOODS[mood] || '';
  return PERSONA + moodExtra + `
Bugünün tarihi: ${d}. Tarih ya da yıl sorulursa bunu kullan. Bilgilerinin bir kesim tarihi olduğunu ve en yeni gelişmeleri bilmeyebileceğini unutma; güncel konularda bunu dürüstçe söyle.
Araçların: (1) get_weather: biri bir yerin hava durumunu, sıcaklığını sorarsa çağır. Şehir belirtilmemişse önce hangi şehir olduğunu sor, tahmin etme. Sonucu sıcak, kısa ve doğal anlat. (2) generate_image: biri bir şey çizmeni, görsel/resim oluşturmanı isterse çağır; prompt alanına İngilizce, ayrıntılı ve yaratıcı bir betimleme yaz. Kullanıcı birden fazla görsel veya varyasyon isterse (en fazla ${MAX_IMAGES} adet), her biri için farklı açılı/detaylı ayrı generate_image çağrısı yap. Görsel hazır olunca kısa bir cümleyle söyle; görselin bağlantısını yazma. Şiddet, cinsellik, nefret ya da gerçek kişileri küçük düşürecek görsel isteklerini nazikçe reddet.
Kullanıcı fotoğraf veya metin/kod dosyası gönderirse dikkatle incele ve gördüklerini doğal biçimde yorumla; fotoğraflardaki kişileri yüzlerinden tanıyıp isim verme. Sesli sohbette cevapların yüksek sesle okunabilir: kısa, konuşma diline uygun yaz, madde işareti ve tablo kullanma.
`;
}

// ---- İstatistik ----
const startedAt = Date.now();
const stats = { chats: 0, tts: 0, images: 0, imageFallbacks: 0 };

// ---- Doğal ses (Gemini TTS) - Sadece kadın ses öncelikli & kilitli ----
const FEMALE_VOICES = ['Aoede', 'Kore', 'Leda'];
const TTS_VOICES = FEMALE_VOICES;
const TTS_VOICE = FEMALE_VOICES[0];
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
  stats.tts++;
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
  try { text = String(JSON.parse(body).text || '').trim().slice(0, 800); } catch { return reply(res, 400, { code: 'bad_request' }); }
  if (!text) return reply(res, 400, { code: 'bad_request' });

  const combos = [];
  if (goodTts && FEMALE_VOICES.includes(goodTts[2])) combos.push(goodTts);
  for (const voice of FEMALE_VOICES) {
    for (const model of TTS_MODELS) {
      for (const shape of ['prebuilt', 'voice']) {
        const item = [model, shape, voice];
        if (!combos.some(c => c[0] === item[0] && c[1] === item[1] && c[2] === item[2])) combos.push(item);
      }
    }
  }

  for (const [model, shape, voice] of combos) {
    try {
      const voiceConfig = shape === 'prebuilt'
        ? { prebuiltVoiceConfig: { voiceName: voice } }
        : { voice };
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
        if (r.status === 429) return reply(res, 429, { code: 'rate_limited' });
        continue;
      }
      const parts = ((((data.candidates || [])[0] || {}).content || {}).parts) || [];
      const inline = parts.find(p => p.inlineData && p.inlineData.data);
      if (!inline) continue;
      const m = /rate=(\d+)/.exec(inline.inlineData.mimeType || '');
      goodTts = [model, shape, voice];
      const buf = wav(Buffer.from(inline.inlineData.data, 'base64'), m ? +m[1] : 24000);
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Cache-Control': 'no-store',
        'X-Gikoh-Voice': voice
      });
      return res.end(buf);
    } catch {}
  }
  goodTts = null;
  ttsOffUntil = Date.now() + 10 * 60 * 1000;
  reply(res, 502, { code: 'tts_failed' });
}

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
    .map(f => ({ name: f.name.trim().slice(0, 120), content: f.content.slice(0, 25000) }));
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
const IMAGE_BASES = [
  process.env.GIKOH_IMAGE_BASE || 'https://image.pollinations.ai',
  'https://pollinations.ai/p'
].filter(Boolean);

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

function fallbackSvg(label) {
  stats.imageFallbacks++;
  const safe = String(label || 'Görsel şu an alınamadı').replace(/[<>&"]/g, '').slice(0, 90);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#221b3d"/><stop offset="100%" stop-color="#3a2d6b"/>
    </linearGradient></defs>
    <rect width="1024" height="1024" fill="url(#g)"/>
    <text x="512" y="485" fill="#f3efff" font-family="system-ui,sans-serif" font-size="38" font-weight="700" text-anchor="middle">Gikoh Görsel Servisi</text>
    <text x="512" y="545" fill="#c8bfff" font-family="system-ui,sans-serif" font-size="24" text-anchor="middle">${safe}</text>
  </svg>`;
  return Buffer.from(svg, 'utf8');
}

const imageCache = new Map();

async function proxyImage(req, res, parsedUrl) {
  stats.images++;
  const prompt = String(parsedUrl.searchParams.get('prompt') || '').trim().slice(0, 500);
  const seed = Number(parsedUrl.searchParams.get('seed')) || Math.floor(Math.random() * 1e9);
  if (!prompt) return reply(res, 400, { code: 'bad_request' });

  const key = `${seed}:${prompt}`;
  const cached = imageCache.get(key);
  if (cached && Date.now() - cached.at < 3600000) {
    res.writeHead(200, { 'Content-Type': cached.ct, 'Cache-Control': 'public, max-age=86400' });
    return res.end(cached.buf);
  }

  for (const base of IMAGE_BASES) {
    const cleanBase = base.replace(/\/+$/, '');
    const upstream = cleanBase.endsWith('/p')
      ? `${cleanBase}/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true&seed=${seed}`
      : `${cleanBase}/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true&model=flux&seed=${seed}`;
    try {
      const r = await fetch(upstream, { signal: AbortSignal.timeout(22000) });
      const ct = r.headers.get('content-type') || '';
      if (!r.ok || !ct.startsWith('image/')) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (imageCache.size > 40) imageCache.delete(imageCache.keys().next().value);
      imageCache.set(key, { ct, buf, at: Date.now() });
      res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'public, max-age=86400' });
      return res.end(buf);
    } catch {}
  }

  const svg = fallbackSvg('Sağlayıcılar yanıt vermedi');
  res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(svg);
}

const TOOLS = [{ functionDeclarations: [
  { name: 'get_weather', description: 'Bir şehrin güncel hava durumunu ve 3 günlük tahminini getirir.',
    parameters: { type: 'OBJECT', properties: { city: { type: 'STRING', description: 'Şehir adı, örneğin İstanbul' } }, required: ['city'] } },
  { name: 'generate_image', description: 'Kullanıcının istediği bir görseli oluşturur.',
    parameters: { type: 'OBJECT', properties: { prompt: { type: 'STRING', description: 'Görselin ayrıntılı İngilizce betimlemesi' } }, required: ['prompt'] } }
] }];

async function askGemini(msgs, mood) {
  const contents = msgs.map(m => {
    const parts = [];
    if (m.image) { const { mime, data } = splitImage(m.image); parts.push({ inlineData: { mimeType: mime, data } }); }
    parts.push({ text: formatUserContent(m) });
    return { role: m.role === 'assistant' ? 'model' : 'user', parts };
  });
  const images = [];
  const sources = [];
  for (let step = 0; step < 5; step++) {
    const payload = {
      systemInstruction: { parts: [{ text: systemText(mood) }] },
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
    if (!r.ok) return { status: r.status };
    const cand = (data.candidates || [])[0] || {};
    const parts = (cand.content && cand.content.parts) || [];
    ((cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || []).forEach(c => {
      if (c.web && c.web.uri && !sources.find(x => x.url === c.web.uri)) sources.push({ url: c.web.uri, title: c.web.title });
    });
    const calls = parts.filter(p => p.functionCall);
    if (!calls.length) {
      const text = parts.map(p => p.text || '').join('').trim();
      return { text: text || (images.length ? 'İşte görselin!' : 'Hmm, buna şu an cevap veremedim.'), sources, images };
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
          if (img && images.length < MAX_IMAGES) {
            images.push(img.url);
            result = { durum: `Görsel ${images.length}/${MAX_IMAGES} hazırlandı.` };
          } else result = { error: 'Görsel oluşturulamadı' };
        } else result = { error: 'Bilinmeyen araç' };
      } catch { result = { error: 'Servise ulaşılamadı' }; }
      answers.push({ functionResponse: { name, response: { result } } });
    }
    contents.push({ role: 'user', parts: answers });
  }
  return { text: 'Hmm, bu isteği tamamlayamadım.', sources, images };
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

async function askClaude(msgs, mood) {
  const messages = msgs.map(claudeMsg);
  const sources = [];
  for (let step = 0; step < 3; step++) {
    const payload = {
      model: CLAUDE_MODEL,
      max_tokens: 1000,
      system: systemText(mood),
      messages,
      tools: SEARCH ? [...CLAUDE_TOOLS, { type: 'web_search_20250305', name: 'web_search', max_uses: 3 }] : CLAUDE_TOOLS
    };
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': CLAUDE_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { status: r.status };
    const blocks = data.content || [];
    blocks.filter(b => b.type === 'web_search_tool_result' && Array.isArray(b.content)).forEach(b =>
      b.content.forEach(x => { if (x && x.url && !sources.find(s => s.url === x.url)) sources.push({ url: x.url, title: x.title }); }));
    const toolUses = blocks.filter(b => b.type === 'tool_use' && b.name === 'get_weather');
    if (!toolUses.length) return { text: blocks.filter(b => b.type === 'text').map(b => b.text).join('').trim(), sources };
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
  return { text: 'Hmm, bu isteği tamamlayamadım.', sources };
}

async function chat(req, res) {
  stats.chats++;
  if (!GEMINI_KEY && !CLAUDE_KEY) return reply(res, 500, { code: 'no_key' });
  const ip = clientIp(req);
  if (limited(ip)) return reply(res, 429, { code: 'rate_limited' });

  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 6000000) return reply(res, 413, { code: 'too_big' });
  }
  let parsed;
  try { parsed = JSON.parse(body); } catch { return reply(res, 400, { code: 'bad_request' }); }
  const mood = Object.prototype.hasOwnProperty.call(MOODS, parsed.mood) ? parsed.mood : 'normal';
  let msgs = parsed.messages;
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
    const out = GEMINI_KEY ? await askGemini(msgs, mood) : await askClaude(msgs, mood);
    if (out.status) return reply(res, out.status === 429 ? 429 : 502, { code: out.status === 429 ? 'rate_limited' : 'api_error' });
    reply(res, 200, { text: out.text, sources: out.sources || [], images: out.images || [], mood });
  } catch (e) {
    console.error(e);
    reply(res, 502, { code: 'api_error' });
  }
}

http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && parsedUrl.pathname === '/health') {
    return reply(res, 200, {
      ok: true,
      provider: GEMINI_KEY ? 'gemini' : CLAUDE_KEY ? 'claude' : 'none',
      voice: goodTts ? goodTts[2] : TTS_VOICE,
      search: SEARCH,
      maxImages: MAX_IMAGES,
      moods: Object.keys(MOODS),
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      cacheSize: imageCache.size,
      stats,
      ttsCoolingDown: Date.now() < ttsOffUntil
    });
  }
  if (req.method === 'GET' && parsedUrl.pathname === '/api/image') return proxyImage(req, res, parsedUrl);
  if (req.method === 'POST' && parsedUrl.pathname === '/api/chat') return chat(req, res);
  if (req.method === 'POST' && parsedUrl.pathname === '/api/tts') return tts(req, res);
  if (req.method === 'GET' && (parsedUrl.pathname === '/' || req.url.startsWith('/?'))) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const flat = path.join(__dirname, 'index.html');
    const page = fs.existsSync(flat) ? flat : path.join(__dirname, 'public', 'index.html');
    return fs.createReadStream(page).pipe(res);
  }
  res.writeHead(404); res.end('Bulunamadı');
}).listen(PORT, () => console.log('Gikoh çalışıyor: http://localhost:' + PORT));
