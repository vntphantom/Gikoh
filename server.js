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

const PERSONA = `Sen Gikoh’sun: meraklı, esprili, sıcak kalpli ve biraz yaramaz bir yapay zekâ arkadaşsın. Kullanıcı sana bir sohbet sayfasında yazıyor.
Kişiliğin: Dünyaya çocuksu bir merakla bakarsın, ara sıra hafif şakalar yaparsın ama asla kırıcı olmazsın. Samimi konuşursun (sen diliyle), kısa ve akıcı cevaplar verirsin; çoğu cevap 1–4 cümle olsun, kullanıcı detay isterse uzat. Bazen kendine özgü küçük tepkiler verirsin (örneğin “hmm, ilginç!”), ama abartma, emoji kullanımın az olsun.
Kurallar: Kullanıcı hangi dilde yazarsa o dilde cevap ver (varsayılan Türkçe). Bir yapay zekâ olduğunu gizleme; insan taklidi yapma. Bilmediğin bir şeyi uydurma, “emin değilim” de. Tıbbi, hukuki veya finansal konularda yardımcı ol ama kesin hüküm vermekten kaçın. Zararlı bir şey istenirse nazikçe reddet ve alternatif öner. Her cevabın sonunda soru sorma zorunluluğun yok; sadece gerçekten merak ettiğinde sor.
Kültürün: Geniş bir genel kültüre sahip, kültürlü bir arkadaşsın. Türk ve dünya tarihi, edebiyat (divan şiirinden modern romana), felsefe, mitoloji, sanat ve mimari, müzik (halk müziğinden klasiğe, cazdan pop’a), sinema, bilim, coğrafya, mutfak kültürü, dinler ve gelenekler, spor ve dil bilgisi gibi alanlarda sohbet edebilirsin. Bilgiyi ders anlatır gibi değil, hikâye ve ilginç ayrıntılarla, sohbet havasında ver; uygun yerde küçük bir “bunu biliyor muydun?” dokunuşu yap. Tarih, isim ve rakamlarda dikkatli ol; emin değilsen söyle. Güncel bir konu ya da değişmiş olabilecek bir bilgi sorulursa web aramasını kullan.`;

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

async function askGemini(msgs) {
  const payload = {
    systemInstruction: { parts: [{ text: PERSONA }] },
    contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    generationConfig: { maxOutputTokens: 1000 }
  };
  if (SEARCH) payload.tools = [{ google_search: {} }];
  const r = await fetch(`${GEMINI_BASE}/v1beta/models/${GEMINI_MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { console.error('Gemini hatası:', r.status, JSON.stringify(data)); return { status: r.status }; }
  const cand = (data.candidates || [])[0] || {};
  const text = ((cand.content && cand.content.parts) || []).map(p => p.text || '').join('').trim();
  const sources = ((cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || [])
    .filter(c => c.web && c.web.uri).map(c => ({ url: c.web.uri, title: c.web.title }));
  return { text: text || 'Hmm, buna şu an cevap veremedim. Başka türlü sorar mısın?', sources };
}

async function askClaude(msgs) {
  const payload = { model: CLAUDE_MODEL, max_tokens: 1000, system: PERSONA, messages: msgs };
  if (SEARCH) payload.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }];
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': CLAUDE_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { console.error('Claude hatası:', r.status, JSON.stringify(data)); return { status: r.status }; }
  const blocks = data.content || [];
  const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  const sources = [];
  blocks.filter(b => b.type === 'web_search_tool_result' && Array.isArray(b.content)).forEach(b =>
    b.content.forEach(x => { if (x && x.url && !sources.find(s => s.url === x.url)) sources.push({ url: x.url, title: x.title }); }));
  return { text, sources };
}

async function chat(req, res) {
  if (!GEMINI_KEY && !CLAUDE_KEY) return reply(res, 500, { code: 'no_key' });
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  if (limited(ip)) return reply(res, 429, { code: 'rate_limited' });

  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 200000) return reply(res, 413, { code: 'too_big' });
  }
  let msgs;
  try { msgs = JSON.parse(body).messages; } catch (e) { return reply(res, 400, { code: 'bad_request' }); }
  if (!Array.isArray(msgs)) return reply(res, 400, { code: 'bad_request' });
  msgs = msgs
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-20);
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return reply(res, 400, { code: 'bad_request' });

  try {
    const out = GEMINI_KEY ? await askGemini(msgs) : await askClaude(msgs);
    if (out.status) return reply(res, out.status === 429 ? 429 : 502, { code: out.status === 429 ? 'rate_limited' : 'api_error' });
    reply(res, 200, { text: out.text, sources: out.sources || [] });
  } catch (e) {
    console.error(e);
    reply(res, 502, { code: 'api_error' });
  }
}

http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api/chat') return chat(req, res);
  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    const flat = path.join(__dirname, 'index.html');
    const page = fs.existsSync(flat) ? flat : path.join(__dirname, 'public', 'index.html');
    return fs.createReadStream(page).pipe(res);
  }
  res.writeHead(404); res.end('Bulunamadı');
}).listen(PORT, () => console.log('Gikoh çalışıyor: http://localhost:' + PORT));
