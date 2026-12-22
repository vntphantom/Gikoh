<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Gikoh</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { height: 100%; font-family: system-ui, -apple-system, sans-serif; color: #f8fafc; background: #090714; overflow: hidden; }
    .app { height: 100%; max-width: 880px; margin: 0 auto; display: flex; flex-direction: column; padding: 16px; gap: 12px; }
    .top { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; border-radius: 16px; background: rgba(18, 14, 34, 0.88); border: 1px solid rgba(255,255,255,0.14); }
    .brand { font-weight: 700; font-size: 16px; }
    button { border-radius: 10px; border: 1px solid rgba(255,255,255,0.18); background: #1e1738; color: #f8fafc; padding: 7px 11px; font-size: 12px; cursor: pointer; }
    button.primary { background: #5b21b6; border-color: #7c3aed; }
    #log { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 18px; background: rgba(13, 10, 26, 0.78); border: 1px solid rgba(255,255,255,0.1); }
    .msg { max-width: 82%; padding: 11px 14px; border-radius: 14px; line-height: 1.5; font-size: 14px; white-space: pre-wrap; }
    .msg.user { align-self: flex-end; background: #4c1d95; }
    .msg.assistant { align-self: flex-start; background: rgba(30, 27, 56, 0.92); border: 1px solid rgba(255,255,255,0.12); }
    .composer { display: flex; gap: 8px; padding: 10px; border-radius: 16px; background: rgba(18, 14, 34, 0.92); border: 1px solid rgba(255,255,255,0.14); }
    #input { flex: 1; background: transparent; border: 0; color: #fff; font-size: 14px; outline: none; padding: 6px; }
  </style>
</head>
<body>
  <div class="app">
    <div class="top">
      <div class="brand">Gikoh</div>
      <button id="clearBtn" type="button">Temizle</button>
    </div>

    <div id="log"></div>

    <form id="form" class="composer">
      <input id="input" type="text" placeholder="Yaz..." autocomplete="off" />
      <button type="submit" class="primary">Gönder</button>
    </form>
  </div>

  <script>
    const log = document.getElementById('log');
    const form = document.getElementById('form');
    const input = document.getElementById('input');
    const messages = [];

    function appendBubble(role, text) {
      const div = document.createElement('div');
      div.className = `msg ${role}`;
      div.dataset.role = role;
      div.textContent = text;
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
    }

    async function playTts(text) {
      if (!text) return;
      try {
        const r = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, voice: 'Aoede' })
        });
        if (!r.ok) return;
        const blob = await r.blob();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audio.onended = () => URL.revokeObjectURL(url);
        await audio.play().catch(() => {});
      } catch {}
    }

    document.getElementById('clearBtn').addEventListener('click', () => {
      messages.length = 0;
      log.innerHTML = '';
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = '';

      messages.push({ role: 'user', content: text });
      appendBubble('user', text);

      try {
        const r = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: messages.slice(-20) })
        });
        const data = await r.json();
        const replyText = (data && data.text) || 'Yanıt alınamadı.';
        messages.push({ role: 'assistant', content: replyText });
        appendBubble('assistant', replyText);

        if (data && Array.isArray(data.images) && data.images.length) {
          const wrap = document.createElement('div');
          wrap.style.cssText = 'display:grid;gap:10px;margin-top:4px;width:min(84%,520px);grid-template-columns:' +
            (data.images.length > 1 ? 'repeat(2,minmax(0,1fr))' : '1fr');
          data.images.forEach((src) => {
            const img = document.createElement('img');
            img.alt = 'Gikoh görseli';
            img.style.cssText = 'width:100%;border-radius:12px;display:block;';
            img.src = src;
            wrap.appendChild(img);
          });
          log.appendChild(wrap);
          log.scrollTop = log.scrollHeight;
        }

        playTts(replyText);
      } catch {
        appendBubble('assistant', 'Sunucuya ulaşılamadı.');
      }
    });
  </script>

  <script>
  (function () {
    if (window.__gikohVoiceLock) return;
    window.__gikohVoiceLock = true;

    if (window.speechSynthesis) {
      try {
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak = function () {};
      } catch {}
    }

    const origFetch = window.fetch.bind(window);
    window.fetch = async function (input, init) {
      const url = typeof input === 'string' ? input : (input && input.url) || '';
      let nextInit = init;

      if (url.includes('/api/tts') && init && typeof init.body === 'string') {
        try {
          const body = JSON.parse(init.body);
          body.voice = 'Aoede';
          nextInit = Object.assign({}, init, { body: JSON.stringify(body) });
        } catch {}
      }

      const res = await origFetch(input, nextInit);
      if (url.includes('/api/tts')) {
        const usedVoice = res.headers.get('X-Gikoh-Voice');
        if (usedVoice) console.log('[Gikoh TTS]', res.status, usedVoice);
        if (!res.ok) console.warn('[Gikoh TTS] /api/tts yanıt vermedi:', res.status);
      }
      return res;
    };
  })();
  </script>
</body>
</html>
