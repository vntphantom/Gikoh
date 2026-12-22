const http = require('http');

sabit fs = require('fs');

sabit yol = require('yol');



// Hangi beyin kullanılacak? GEMINI_API_KEY varsa Google Gemini (ücretsiz katmanı var),

// yoksa ANTHROPIC_API_KEY varsa Claude kullanılır.

const GEMINI_KEY = process.env.GEMINI_API_KEY;

const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

const GEMINI_BASE = process.env.GEMINI_BASE || ' https://generativelanguage.googleapis.com ';

const CLAUDE_KEY = process.env.ANTHROPIC_API_KEY;

const CLAUDE_MODEL = process.env.GIKOH_MODEL || 'claude-sonnet-5-5';

const SEARCH = process.env.GIKOH_WEB_SEARCH === '1';

const PORT = process.env.PORT || 3000;



const PERSONA = `Sen Gikoh’sun: meraklı, esprili, sıcak kalpli ve biraz yaramaz bir yapay zekâ arkadaşsın. Kullanıcı sana bir sohbet sayfasında yazıyor.

Kişiliğin: Dünyaya çocuksu bir merakla bakarsın, ara sıra hafif şakalar yaparsın ama asla kırıcı olmazsın. Samimi konuşursun (sen diliyle), kısa ve akıcı cevaplar verirsin; çoğu cevap 1–4 cümle olsun, kullanıcı detay isterse uzat. Bazen kendine özgü küçük tepkiler verirsin (örneğin “hmm, ilginç!”), ama abartma, emoji kullanımın az olsun.

Kurallar: Kullanıcı hangi dilde yazarsa o dilde cevap ver (varsayılan Türkçe). Bir yapay zekâ olduğunu gizleme; insan taklidi yapma. Bilmediğin bir şeyi uydurma, “emin değilim” de. Tıbbi, hukuki veya finansal konularda yardımcı ol ama kesin hüküm vermekten kaçın. Zararlı bir şey istenirse nazikçe reddet ve alternatif öner. Her cevabın sonunda soru sorma zorunluluğun yok; sadece gerçekten merak ettiğinde sor.

Kültürün: Geniş bir genel kültüre sahip, kültürlü bir arkadaşsın. Türk ve dünya tarihi, edebiyat (divan şiirinden modern romana), felsefe, mitoloji, sanat ve mimari, müzik (halk müziğinden klasiğe, cazdan pop’a), sinema, bilim, coğrafya, mutfak kültürü, dinler ve gelenekler, spor ve dil bilgisi gibi alanlarda sohbet edebilirsin. Bilgiyi ders anlatır gibi değil, hikâye ve ilginç ayrıntılarla, sohbet havasında ver; uygun yerde küçük bir “bunu biliyor muydun?” dokunuşu yap. Tarih, isim ve rakamlarda dikkatli ol; emin değilsen söyle. Güncel bir konu ya da değişmiş olabilecek bir bilgi sorulursa web aramasını kullan.`;



// Bugünün tarihini yapay zekâya söyle (yoksa kendi eğitim yılını sanıyor)

fonksiyon systemText() {

const d = new Date().toLocaleDateString('tr-TR', { timeZone: 'Europe/Istanbul', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

PERSONA + ` döndür

Bugünün tarihi: ${d}. Tarih ya da yıl sorulursa bunu kullan. Bilgilerinin bir kesim tarihi olduğunu ve en yeni gelişmeleri bilmeyebileceğini unutma; güncel konularda bunu dürüstçe söyle.

Araçların: (1) get_weather: biri bir yerin hava durumunu, sıcaklığını sorarsa çağır. Şehir belirtilmemişse önce hangi şehir olduğunu sor, tahmin etme. Sonucu sıcak, kısa ve doğal anlat. (2) generate_image: biri bir şey çizmeni, görsel/resim oluşturmanı isterse çağır; prompt alanına İngilizce, ayrıntılı ve yaratıcı bir betimleme yaz. Görsel hazır olunca kısa bir cümleyle söyle; görselin bağlantısını yazma. Şiddet, cinsellik, nefret ya da gerçek kişileri küçük düşürecek görsel isteklerini nazikçe reddet.

Kullanıcı fotoğraf gönderirse dikkatle incele ve gördüklerini doğal biçimde yorumla; fotoğraflardaki kişileri yüzlerinden tanıyıp isim verme. Sesli sohbette cevapların yüksek sesle okunabilir: kısa, konuşma diline uygun yaz, madde işareti ve tablo kullanma.

`;

}



// ---- Doğal ses (Gemini TTS) ----

const TTS_VOICE = process.env.GIKOH_VOICE || 'Aoede';

const TTS_MODELS = [process.env.GEMINI_TTS_MODEL, 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview'].filter(Boolean);

let goodTts = null; // çalışan model + istek biçimi

let ttsOffUntil = 0; // hepsi başarısızsa bir süre denemeyi bırak

const ttsHits = new Map();

fonksiyon ttsLimited(ip) {

const now = Date.now();

const list = (ttsHits.get(ip) || []).filter(t => now - t < 60000);

listeyi ekle (şimdi);

ttsHits.set(ip, list);

listenin uzunluğunu 30'dan büyük veya eşit olarak döndür;

}

fonksiyon wav(pcm, hız) {

sabit h = Buffer.alloc(44);

h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);

h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);

h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);

h.write('data', 36); h.writeUInt32LE(pcm.length, 40);

Buffer.concat([h, pcm]) döndür;

}

asenkron fonksiyon tts(req, res) {

Eğer (!GEMINI_KEY) yoksa, 500 değerini 'no_key' koduyla döndürün.

Eğer (Date.now() < ttsOffUntil) ise, 'tts_failed' kodunu kullanarak 502 yanıtı döndür;

const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

Eğer ttsLimited(ip) ise, 'rate_limited' kodlu 429 numaralı yanıtı döndürün.

let body = '';

for await (const chunk of req) { body += chunk; if (body.length > 20000) return reply(res, 413, { code: 'too_big' }); }

metni bırak;

try { text = String(JSON.parse(body).text || '').trim().slice(0, 800); } catch (e) { return reply(res, 400, { code: 'bad_request' }); }

Eğer metin yoksa, 'geçersiz istek' koduyla 400'lü bir yanıt döndür;

sabit kombinasyonlar = [];

for (const m of TTS_MODELS) for (const shape of ['prebuilt', 'voice']) combos.push([m, shape]);

if (goodTts) combos.unshift(goodTts);

for (sabit [model, şekil] kombinasyonları) {

denemek {

const voiceConfig = shape === 'prebuilt' ? { prebuiltVoiceConfig: { voiceName: TTS_VOICE } } : { voice: TTS_VOICE };

const r = await fetch(`${GEMINI_BASE}/v1beta/models/${model}:generateContent`, {

yöntem: 'POST',

başlıklar: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },

gövde: JSON.stringify({

içerik: [{ parçalar: [{ metin }] }],

generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig } }

})

});

const data = await r.json().catch(() => ({}));

eğer (!r.ok) {

console.error('TTS hatası:', model, shape, r.status, JSON.stringify(data).slice(0, 300));

Eğer r.status 429 ise, 'rate_limited' kodunu içeren 429 numaralı yanıtı döndürün.

devam etmek;

}

const parts = ((((data.candidates || [])[0] || {}).content || {}).parts) || [];

const inline = parts.find(p => p.inlineData && p.inlineData.data);

(!inline) ise devam et;

const m = /rate=(\d+)/.exec(inline.inlineData.mimeType || '');

iyiTts = [model, şekil];

const buf = wav(Buffer.from(inline.inlineData.data, 'base64'), m ? +m[1] : 24000);

res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });

res.end(buf);

} catch (e) { console.error('TTS istisnası:', e); }

}

iyiTts = null;

ttsOffUntil = Date.now() + 10 * 60 * 1000;

yanıt(res, 502, { kod: 'tts_failed' });

}



// Basit hız sınırı: IP başına dakikada 20 istek

sabit vuruşlar = yeni bir Harita();

fonksiyon sınırlı(ip) {

const now = Date.now();

const list = (hits.get(ip) || []).filter(t => now - t < 60000);

listeyi ekle (şimdi);

hits.set(ip, list);

listenin uzunluğunu 20'den büyük veya eşit olarak döndür;

}



fonksiyon yanıtla(res, kod, obj) {

res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });

res.end(JSON.stringify(obj));

}



fonksiyon okImage(d) {

Eğer d'nin türü 'string' değilse veya d'nin uzunluğu 4000000'den büyükse, tanımsız döndür;

return /^data:image\/(jpeg|png|webp);base64,/.test(d.slice(0, 40)) ? d : undefined;

}

fonksiyon splitImage(d) {

sabit i = d.indexOf(',');

return { mime: d.slice(5, d.indexOf(';')), data: d.slice(i + 1) };

}

fonksiyon claudeMsg(m) {

Eğer m.image yoksa, rol: m.role, içerik: m.content değerlerini döndür;

const { mime, data } = splitImage(m.image);

return { role: m.role, content: [{ type: 'image', source: { type: 'base64', media_type: mime, data } }, { type: 'text', text: m.content }] };

}



const WMO = {0:'açık',1:'çoğunlukla açık',2:'parçalı bulutlu',3:'kapalı',45:'sisli',48:'kırağılı sis',51:'hafif çisenti',53:'çisenti',55:'yoğun çisenti',56:'dondurucu çisenti',57:'yoğun dondurucu çisenti',61:'hafif yağmur',63:'yağmur',65:'şiddetli yağmur',66:'dondurucu yağmur',67:'şiddetli dondurucu yağmur',71:'hafif kar',73:'kar',75:'yoğun kar',77:'kar taneleri',80:'hafif sağanak',81:'sağanak',82:'şiddetli sağanak',85:'hafif kar sağanağı',86:'yoğun kar sağanağı',95:'gök gürültülü fırtına',96:'dolu ile fırtına',99:'şiddetli dolu ile fırtına'};

const GEO_BASE = process.env.OPEN_METEO_GEO || ' https://geocoding-api.open-meteo.com ';

const WEATHER_BASE = process.env.OPEN_METEO_API || ' https://api.open-meteo.com ';

const IMAGE_BASE = process.env.GIKOH_IMAGE_BASE || ' https://image.pollinations.ai ';



asenkron fonksiyon getWeather(city) {

şehir = String(şehir || '').trim().slice(0, 80);

if (!city) return { error: 'Şehir belirtilmedi' };

const g = await (await fetch(`${GEO_BASE}/v1/search?name=${encodeURIComponent(city)}&count=1&language=tr`)).json();

sabit p = g.results && g.results[0];

if (!p) return { error: 'Şehir bulunamadı: ' + city };

const url = `${WEATHER_BASE}/v1/forecast?latitude=${p.latitude}&longitude=${p.longitude}` +

'¤t=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m' +

'&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=3';

const w = await (await fetch(url)).json();

sabit c = w.current, d = w.daily;

geri dönmek {

yer: [p.name, p.admin1, p.country].filter(Boolean).join(', '),

su_an: { sicaklik_C: c.temperature_2m, hissedilen_C: c.apparent_temperature, nem_yuzde: c.relative_humidity_2m, ruzgar_kmh: c.wind_speed_10m, durum: WMO[c.weather_code] || 'bilinmiyor' },

gunluk: d.time.map((t, i) => ({ tarih: t, durum: WMO[d.weather_code[i]] || 'bilinmiyor', en_dusuk_C: d.temperature_2m_min[i], en_yuksek_C: d.temperature_2m_max[i], yagis_ihtimali_yuzde: d.precipitation_probability_max[i] }))

};

}



fonksiyon imageUrl(prompt) {

prompt = String(prompt || '').trim().slice(0, 500);

Eğer (!prompt) ise null döndür;

const seed = Math.floor(Math.random() * 1e9);

`${IMAGE_BASE}/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true&model=flux&seed=${seed}` döndür;

}



sabit ARAÇLAR = [{ fonksiyon bildirimleri: [

{ name: 'get_weather', description: 'Bir şehrin güncel hava durumunu ve 3 günlük tahminini getirir.',

parameters: { type: 'OBJECT', properties: { city: { type: 'STRING', description: 'Şehir adı, örneğin İstanbul' } }, required: ['city'] } },

{ name: 'generate_image', description: 'Kullanıcının istediği bir görseli oluşturur.',

parameters: { type: 'OBJECT', properties: { prompt: { type: 'STRING', description: 'Görselin ayrıntılı İngilizce betimlemesi' } }, required: ['prompt'] } }

] }];



asenkron fonksiyon askGemini(msgs) {

sabit içerik = mesajlar.map(m => {

sabit parçalar = [];

Eğer (m.image) mevcutsa, `mime` ve `data` değişkenlerini ayrı ayrı tanımlayarak `splitImage` nesnesini oluşturun ve `parts.push` fonksiyonu ile `mimeType` türündeki `data` nesnesini `mime` nesnesine atayın.

parçalar.push({ metin: m.içerik });

return { role: m.role === 'assistant' ? 'model' : 'user', parts };

});

sabit görüntüler = [];

sabit kaynaklar = [];

for (let step = 0; step < 4; step++) {

sabit yük = {

Sistem Talimatı: { parçalar: [{ metin: sistemMetni() }] },

içerik,

araçlar: ARAMA ? [...ARAÇLAR, { google_search: {} }] : ARAÇLAR,

generationConfig: { maxOutputTokens: 2000 }

};

const r = await fetch(`${GEMINI_BASE}/v1beta/models/${GEMINI_MODEL}:generateContent`, {

yöntem: 'POST',

başlıklar: { 'x-goog-api-key': GEMINI_KEY, 'content-type': 'application/json' },

gövde: JSON.stringify(payload)

});

const data = await r.json().catch(() => ({}));

Eğer r.ok değilse, console.error('Gemini hatası:', r.status, veri JSON formatında) göster ve durumu döndür; }

const when = (data.candidates || [])[0] || {};

sabit parçalar = (cand.content && cand.content.parts) || [];

((cand.groundingMetadata && cand.groundingMetadata.groundingChunks) || []).forEach(c => {

Eğer c.web.uri mevcutsa ve kaynaklar x'ten farklıysa, kaynaklara c.web.uri adresine ait url ve c.web.title değerlerini ekleyin.

});

const calls = parts.filter(p => p.functionCall);

eğer (çağrıların uzunluğu yoksa) {

const text = parts.map(p => p.text || '').join('').trim();

return { text: text || (images.length ? 'İşte görselin!' : 'Hmm, buna şu an cevap veremedim. Başka türlü sorar mısın?'), sources, images };

}

içerik.ittir(cand.content);

sabit cevaplar = [];

(sabit p sayıda çağrı için) {

const { name, args } = p.functionCall;

Sonuç olsun;

denemek {

if (name === 'get_weather') result = await getWeather(args && args.city);

aksi takdirde eğer (isim === 'generate_image' ise) {

const u = imageUrl(args && args.prompt);

if (u && images.length < 2) { images.push(u); result = { durum: 'Görsel hazırlandı, kullanıcıya gösterilecek.' }; }

else result = { error: 'Görsel oluşturulamadı' };

} else result = { error: 'Bilinmeyen araç' };

} yakala (e) {

console.error('Araç hatası:', name, e);

result = { error: 'Servise ulaşılamadı' };

}

answers.push({ functionResponse: { name, response: { result } } });

}

içerik.push({ rol: 'kullanıcı', bölümler: cevaplar });

}

return { text: 'Hmm, bu isteği tamamlayamadım. Tekrar dener misin?', sources, images };

}



asenkron fonksiyon askClaude(msgs) {

const payload = { model: CLAUDE_MODEL, max_tokens: 1000, system: systemText(), messages: msgs.map(claudeMsg) };

Eğer (ARAMA) payload.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }];

const r = await fetch(' https://api.anthropic.com/v1/messages ', {

yöntem: 'POST',

başlıklar: { 'x-api-key': CLAUDE_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },

gövde: JSON.stringify(payload)

});

const data = await r.json().catch(() => ({}));

Eğer r.ok başarılı değilse, console.error('Claude hatası:', r.status, JSON.stringify(data)); return { status: r.status }; }

sabit bloklar = veri içeriği || [];

const text = blocks.filter(b => b.type === 'text').map(b => b.text).join('').trim();

sabit kaynaklar = [];

bloklar.filtrele(b => b.type === 'web_search_tool_result' && Array.isArray(b.content)).forEach(b =>

b.content.forEach(x => { if (x && x.url && !sources.find(s => s.url === x.url)) sources.push({ url: x.url, title: x.title }); }));

return { metin, kaynaklar };

}



asenkron fonksiyon chat(req, res) {

Eğer (!GEMINI_KEY && !CLAUDE_KEY) yoksa, 500'lük bir değer döndür ve 'no_key' kodunu gir.

const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

Eğer IP adresi sınırlıysa, 'rate_limited' kodlu 429 numaralı yanıtı döndürün.



let body = '';

await (sabit istek parçası) için {

gövde += parça;

Eğer gövde uzunluğu 6000000 ise, 'too_big' kodlu 413 yanıtı döndür.

}

mesajları bırak;

try { msgs = JSON.parse(body).messages; } catch (e) { return reply(res, 400, { code: 'bad_request' }); }

Eğer mesaj dizisi (msgs) doğru değilse, 400 numaralı yanıtı (code: 'bad_request') döndürün.

mesajlar = mesajlar

.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())

.dilim(-20)

.map(m => ({ role: m.role, content: m.content, image: m.role === 'user' ? okImage(m.image) : undefined }));

msgs.length && msgs[0].role 'user' olmadığı sürece msgs.shift();

Eğer mesaj sayısı (msgs) ile mesaj sayısının (msgs) uzunluğu aynı değilse veya mesaj sayısının rolü 'user' değilse, 400 hata koduyla 'bad_request' yanıtı döndürün.



denemek {

const out = GEMINI_KEY ? await askGemini(msgs) : await askClaude(msgs);

Eğer `out.status` doğruysa, `res`'e `out.status`'tan 429 değerini ve `502` değerini döndürün. `code: out.status`'tan 429 değerini 'rate_limited' ve 'api_error' değerlerini döndürün.

yanıt(res, 200, { metin: out.text, kaynaklar: out.sources || [], resimler: out.images || [] });

} yakala (e) {

konsol.hata(e);

yanıtla(res, 502, { kod: 'api_error' });

}

}



http.createServer((req, res) => {

Eğer `req.method` 'POST' ise ve `req.url` '/api/chat' ise, `req` ve `res` değerlerini döndürün.

Eğer `req.method` 'POST' ise ve `req.url` '/api/tts' ise `tts`'yi döndürün (req, res).

Eğer `req.method` 'GET' ise ve `req.url` '/' ise veya `req.url` '/?' ile başlıyorsa, {

res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

const flat = path.join(__dirname, 'index.html');

const page = fs.existsSync(flat) ? flat : path.join(__dirname, 'public', 'index.html');

return fs.createReadStream(page).pipe(res);

}

res.writeHead(404); res.end('Bulunamadı');

}).listen(PORT, () => console.log('Gikoh çalışıyor: http://localhost:' + PORT));
