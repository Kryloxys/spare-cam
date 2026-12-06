/* Spare Cam prototype: iPhone camera workers + tablet hub, peer to peer over WebRTC. */
(() => {
'use strict';

const $ = (id) => document.getElementById(id);
const qs = new URLSearchParams(location.search);
const store = {
  get(k, d) { try { const v = localStorage.getItem('sparecam.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('sparecam.' + k, JSON.stringify(v)); } catch {} },
};

// Signalling server: PeerJS public cloud by default; overridable for local testing.
const peerOpts = { debug: 1, config: { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] } };
if (qs.get('peerhost')) {
  peerOpts.host = qs.get('peerhost');
  peerOpts.port = Number(qs.get('peerport') || 443);
  peerOpts.path = qs.get('peerpath') || '/';
  peerOpts.secure = qs.get('peersecure') !== '0';
}
const PREFIX = 'sparecam-v1-';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const randCode = (n = 6) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
const hubPeerId = (code) => PREFIX + code.toLowerCase();

const COCO = ['person','bicycle','car','motorcycle','airplane','bus','train','truck','boat','traffic light','fire hydrant','stop sign','parking meter','bench','bird','cat','dog','horse','sheep','cow','elephant','bear','zebra','giraffe','backpack','umbrella','handbag','tie','suitcase','frisbee','skis','snowboard','sports ball','kite','baseball bat','baseball glove','skateboard','surfboard','tennis racket','bottle','wine glass','cup','fork','knife','spoon','bowl','banana','apple','sandwich','orange','broccoli','carrot','hot dog','pizza','donut','cake','chair','couch','potted plant','bed','dining table','toilet','tv','laptop','mouse','remote','keyboard','cell phone','microwave','oven','toaster','sink','refrigerator','book','clock','vase','scissors','teddy bear','hair drier','toothbrush'];
const COLORS = { person: '#3ddc97', dog: '#ffb020', cat: '#ffb020', car: '#5aa9ff', truck: '#5aa9ff' };
const colorFor = (c) => COLORS[c] || '#c58aff';

function show(view) {
  for (const v of ['start', 'hub', 'cam']) $(v).hidden = v !== view;
}
function baseUrl() {
  const p = new URLSearchParams(location.search);
  p.delete('role'); p.delete('join');
  const s = p.toString();
  return location.origin + location.pathname + (s ? '?' + s + '&' : '?');
}

/* ------------------------------------------------------------------ HUB */
function startHub() {
  show('hub');
  history.replaceState(null, '', baseUrl() + 'role=hub');
  let code = store.get('hubCode', null) || randCode();
  let peer;
  const cams = new Map();          // camId -> record
  const ruleState = new Map();     // ruleId|camId -> {since, lastFire}
  let rules = store.get('rules', null) || [{ id: 'r1', obj: 'person', count: 1, secs: 2, cam: '*', zone: null }];
  let drawingRule = null;
  let audio = null;
  const COOLDOWN = 20000;

  // Rule form
  const sorted = ['person', 'dog', 'cat', 'car', 'truck', 'bicycle', 'bird', 'cell phone', 'cup', 'bottle', 'backpack', 'suitcase', 'chair', 'couch', 'laptop', 'book'];
  const all = sorted.concat(COCO.filter((c) => !sorted.includes(c)).sort());
  $('rObj').innerHTML = all.map((c) => `<option>${c}</option>`).join('');
  $('ruleForm').addEventListener('submit', (e) => {
    e.preventDefault();
    rules.push({ id: 'r' + Date.now(), obj: $('rObj').value, count: Math.max(1, +$('rCount').value || 1), secs: Math.max(0, +$('rSecs').value || 0), cam: $('rCam').value, zone: null });
    saveRules();
  });
  function saveRules() { store.set('rules', rules); renderRules(); redrawAll(); }
  function camName(id) { return id === '*' ? 'any camera' : (cams.get(id)?.name || 'saved camera'); }
  function renderRules() {
    const box = $('rules');
    box.textContent = '';
    if (!rules.length) { box.innerHTML = '<p class="empty">No rules. Add one below.</p>'; return; }
    for (const r of rules) {
      const row = document.createElement('div');
      row.className = 'rule' + (drawingRule === r.id ? ' drawing' : '');
      const txt = document.createElement('div'); txt.className = 'txt';
      txt.textContent = `${r.count > 1 ? r.count + '+ ' : ''}${r.obj} for ${r.secs}s`;
      const sub = document.createElement('span'); sub.className = 'sub';
      sub.textContent = `${camName(r.cam)} · ${r.zone ? 'in zone' : 'whole view'}${drawingRule === r.id ? ' · drag on a camera tile now' : ''}`;
      txt.appendChild(sub);
      const zoneBtn = document.createElement('button'); zoneBtn.className = 'btn ghost small';
      zoneBtn.textContent = drawingRule === r.id ? 'Cancel' : (r.zone ? 'Clear zone' : 'Draw zone');
      zoneBtn.onclick = () => {
        if (drawingRule === r.id) drawingRule = null;
        else if (r.zone) { r.zone = null; }
        else drawingRule = r.id;
        saveRules();
      };
      const del = document.createElement('button'); del.className = 'btn ghost small'; del.textContent = 'Delete';
      del.onclick = () => { rules = rules.filter((x) => x !== r); if (drawingRule === r.id) drawingRule = null; saveRules(); };
      row.append(txt, zoneBtn, del);
      box.appendChild(row);
    }
  }
  function renderCamOptions() {
    const sel = $('rCam'); const cur = sel.value;
    sel.innerHTML = '<option value="*">any camera</option>';
    for (const c of cams.values()) { const o = document.createElement('option'); o.value = c.id; o.textContent = c.name; sel.appendChild(o); }
    sel.value = [...sel.options].some((o) => o.value === cur) ? cur : '*';
  }

  // Sound
  $('soundBtn').onclick = () => {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      audio.resume();
      beep();
      $('soundBtn').textContent = 'Alert sound on';
    } catch { $('soundBtn').textContent = 'Sound unavailable'; }
  };
  function beep() {
    if (!audio) return;
    const t = audio.currentTime;
    [880, 660, 880].forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = f; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0.0001, t + i * 0.18);
      g.gain.exponentialRampToValueAtTime(0.4, t + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16);
      o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.17);
    });
  }
  $('testAlert').onclick = () => alertNow('Test alert', null);

  // Events
  let bannerTimer;
  function alertNow(text, cam) {
    const evs = $('events');
    if (evs.querySelector('.empty')) evs.textContent = '';
    const li = document.createElement('li'); li.className = 'ev';
    const img = document.createElement('img'); img.alt = '';
    if (cam && cam.canvas.width) {
      const s = document.createElement('canvas'); s.width = 224; s.height = Math.round(224 * cam.canvas.height / cam.canvas.width);
      s.getContext('2d').drawImage(cam.canvas, 0, 0, s.width, s.height);
      img.src = s.toDataURL('image/jpeg', 0.7);
    } else { img.style.display = 'none'; li.style.gridTemplateColumns = '1fr'; }
    const body = document.createElement('div');
    const t = document.createElement('div'); t.textContent = text; t.style.fontWeight = '600';
    const w = document.createElement('div'); w.className = 'when'; w.textContent = new Date().toLocaleTimeString();
    body.append(t, w); li.append(img, body); evs.prepend(li);
    while (evs.children.length > 100) evs.lastChild.remove();
    const b = $('banner'); b.textContent = text; b.hidden = false;
    clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { b.hidden = true; }, 6000);
    beep();
  }

  // Camera tiles
  function ensureTile(cam) {
    if (cam.tile) return;
    const grid = $('grid');
    if (grid.querySelector('.empty')) grid.textContent = '';
    const tile = document.createElement('div'); tile.className = 'tile';
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
    const info = document.createElement('div'); info.className = 'tileInfo';
    const name = document.createElement('b');
    const stat = document.createElement('span');
    info.append(name, stat);
    const seen = document.createElement('div'); seen.className = 'tileSeen';
    tile.append(canvas, info, seen); grid.appendChild(tile);
    Object.assign(cam, { tile, canvas, ctx: canvas.getContext('2d'), nameEl: name, statEl: stat, seenEl: seen });
    // zone drawing
    let start = null, cur = null;
    const pt = (e) => { const r = canvas.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
    canvas.addEventListener('pointerdown', (e) => { if (!drawingRule) return; start = pt(e); cur = start; canvas.setPointerCapture(e.pointerId); });
    canvas.addEventListener('pointermove', (e) => { if (!start) return; cur = pt(e); cam.tempZone = rect(start, cur); draw(cam); });
    canvas.addEventListener('pointerup', () => {
      if (!start) return;
      const z = rect(start, cur); start = null; cam.tempZone = null;
      const r = rules.find((x) => x.id === drawingRule);
      if (r && z.w > 0.02 && z.h > 0.02) { r.zone = z; r.cam = cam.id; }
      drawingRule = null; saveRules();
    });
  }
  const rect = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
  function draw(cam) {
    if (!cam.ctx) return;
    const { ctx, canvas } = cam;
    if (cam.img && cam.img.width) {
      const want = Math.round(640 * cam.img.height / cam.img.width);
      if (canvas.height !== want) { canvas.height = want; canvas.style.aspectRatio = `640 / ${want}`; }
      ctx.drawImage(cam.img, 0, 0, canvas.width, canvas.height);
    } else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    const W = canvas.width, H = canvas.height;
    for (const r of rules) {
      if (!r.zone || (r.cam !== '*' && r.cam !== cam.id)) continue;
      ctx.setLineDash([8, 6]); ctx.strokeStyle = '#ffb020'; ctx.lineWidth = 3;
      ctx.strokeRect(r.zone.x * W, r.zone.y * H, r.zone.w * W, r.zone.h * H); ctx.setLineDash([]);
    }
    if (cam.tempZone) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; const z = cam.tempZone; ctx.strokeRect(z.x * W, z.y * H, z.w * W, z.h * H); }
    ctx.font = '600 20px -apple-system, sans-serif'; ctx.lineWidth = 3;
    for (const d of cam.dets) {
      const col = colorFor(d.c);
      ctx.strokeStyle = col; ctx.strokeRect(d.x * W, d.y * H, d.w * W, d.h * H);
      const label = `${d.c} ${Math.round(d.s * 100)}%`;
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = col; ctx.fillRect(d.x * W, Math.max(0, d.y * H - 26), tw, 26);
      ctx.fillStyle = '#000'; ctx.fillText(label, d.x * W + 5, Math.max(20, d.y * H - 6));
    }
    if (cam.offline) { ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#ff5d5d'; ctx.fillText('Offline', 16, 32); }
  }
  function redrawAll() { for (const c of cams.values()) draw(c); }
  function updateInfo(cam) {
    cam.nameEl.textContent = cam.name;
    cam.statEl.textContent = cam.offline ? 'offline' : `${cam.fps ?? '–'} fps · ${cam.ms ?? '–'} ms`;
    const counts = {};
    for (const d of cam.dets) counts[d.c] = (counts[d.c] || 0) + 1;
    const s = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ');
    cam.seenEl.textContent = s ? 'Seeing: ' + s : 'Nothing detected';
  }

  // Rule evaluation
  function evaluate(cam) {
    const now = Date.now();
    let alerting = false;
    for (const r of rules) {
      if (r.cam !== '*' && r.cam !== cam.id) continue;
      const n = cam.dets.filter((d) => {
        if (d.c !== r.obj || d.s < 0.5) return false;
        if (!r.zone) return true;
        const cx = d.x + d.w / 2, cy = d.y + d.h / 2;
        return cx >= r.zone.x && cx <= r.zone.x + r.zone.w && cy >= r.zone.y && cy <= r.zone.y + r.zone.h;
      }).length;
      const key = r.id + '|' + cam.id;
      const st = ruleState.get(key) || { since: null, lastFire: 0 };
      if (n >= r.count) {
        st.since = st.since ?? now;
        alerting = true;
        if (now - st.since >= r.secs * 1000 && now - st.lastFire > COOLDOWN) {
          st.lastFire = now;
          alertNow(`${n} ${r.obj}${n > 1 ? 's' : ''} on ${cam.name}${r.zone ? ' (in zone)' : ''}`, cam);
        }
      } else st.since = null;
      ruleState.set(key, st);
    }
    cam.tile.classList.toggle('alerting', alerting);
  }

  // Connections
  function onConn(conn) {
    let cam = null;
    conn.on('data', (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.type === 'hello') {
        const id = String(m.camId || conn.peer).slice(0, 40);
        cam = cams.get(id) || { id, dets: [] };
        cam.name = String(m.name || 'Camera').slice(0, 24);
        if (cam.conn && cam.conn !== conn) try { cam.conn.close(); } catch {}
        cam.conn = conn; cam.lastSeen = Date.now();
        const wasOffline = cam.offline; cam.offline = false;
        cams.set(id, cam); ensureTile(cam); cam.tile.classList.remove('offline');
        renderCamOptions(); renderRules(); updateInfo(cam); draw(cam);
        $('hubStatus').textContent = `${[...cams.values()].filter((c) => !c.offline).length} camera(s) connected`;
        if (wasOffline) alertNow(`${cam.name} is back online`, null);
        return;
      }
      if (!cam) return;
      cam.lastSeen = Date.now();
      if (m.type === 'det' && Array.isArray(m.dets)) {
        cam.dets = m.dets.slice(0, 50).map((d) => ({ c: String(d[0]), s: +d[1], x: +d[2], y: +d[3], w: +d[4], h: +d[5] }));
        cam.fps = m.fps; cam.ms = m.ms;
        evaluate(cam); draw(cam); updateInfo(cam);
      } else if (m.type === 'frame' && typeof m.img === 'string' && m.img.startsWith('data:image/jpeg')) {
        const img = new Image();
        img.onload = () => { cam.img = img; draw(cam); };
        img.src = m.img;
      }
    });
    conn.on('close', () => { if (cam && cam.conn === conn) cam.lastSeen = 0; });
  }
  setInterval(() => {
    const now = Date.now();
    for (const cam of cams.values()) {
      if (!cam.offline && now - cam.lastSeen > 6000) {
        cam.offline = true; cam.dets = [];
        cam.tile.classList.add('offline'); cam.tile.classList.remove('alerting');
        updateInfo(cam); draw(cam);
        alertNow(`${cam.name} went offline`, null);
        $('hubStatus').textContent = `${[...cams.values()].filter((c) => !c.offline).length} camera(s) connected`;
      }
    }
  }, 1000);

  function openPeer() {
    $('hubCode').textContent = code;
    const url = baseUrl() + 'join=' + code;
    QRCode.toDataURL(url, { width: 240, margin: 1 }).then((src) => {
      const qr = $('hubQr'); qr.textContent = ''; const img = new Image(); img.src = src; img.alt = 'Scan to open camera mode'; qr.appendChild(img);
    }).catch(() => {});
    peer = new Peer(hubPeerId(code), peerOpts);
    peer.on('open', () => { store.set('hubCode', code); $('hubStatus').textContent = cams.size ? $('hubStatus').textContent : 'Ready. Waiting for cameras.'; });
    peer.on('connection', onConn);
    peer.on('disconnected', () => { $('hubStatus').textContent = 'Signal lost, reconnecting…'; setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 2000); });
    peer.on('error', (e) => {
      if (e.type === 'unavailable-id') { peer.destroy(); code = randCode(); openPeer(); return; }
      $('hubStatus').textContent = 'Connection problem: ' + e.type;
    });
  }
  renderRules();
  openPeer();
}

/* --------------------------------------------------------------- CAMERA */
function startCamera() {
  show('cam');
  history.replaceState(null, '', baseUrl() + 'role=cam');
  const camId = store.get('camId', null) || ('cam-' + randCode(10)); store.set('camId', camId);
  $('joinCode').value = (qs.get('join') || store.get('joinCode', '')).toUpperCase();
  $('camName').value = store.get('camName', 'iPhone');
  $('camFps').value = String(store.get('camFps', 5));
  let stream, model, peer, conn, running = false, wakeLock = null, reconnectTimer, frameTimer;
  let fps = +$('camFps').value, fpsOut = 0, msOut = 0, frames = 0, fpsT = performance.now();
  const video = $('video'), overlay = $('overlay'), octx = overlay.getContext('2d');
  const msg = (t) => { $('camMsg').textContent = t; };
  const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });

  async function openCamera() {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } } });
    video.srcObject = stream;
    await video.play().catch(() => {});
    await new Promise((r) => { if (video.videoWidth) r(); else video.onloadedmetadata = () => r(); });
  }

  $('startCam').onclick = async () => {
    const code = $('joinCode').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) { msg('Enter the 6-character code shown on the hub.'); return; }
    store.set('joinCode', code); store.set('camName', $('camName').value.trim() || 'iPhone'); store.set('camFps', +$('camFps').value);
    fps = +$('camFps').value;
    $('startCam').disabled = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the camera here. Open the page in Safari over https.');
      msg('Starting camera…');
      await openCamera();
      if (!window.cocoSsd) {
        msg('Loading recognition model (about 18 MB, first time only)…');
        await loadScript('lib/tf.min.js');
        await loadScript('lib/coco-ssd.min.js');
      }
      try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
      await tf.ready();
      model = model || await cocoSsd.load({ base: 'lite_mobilenet_v2', modelUrl: 'model/model.json' });
      msg('');
      $('camSetup').hidden = true; $('camLive').hidden = false;
      running = true;
      keepAwake();
      connect(code);
      loop();
      frameTimer = setInterval(sendFrame, 1000);
    } catch (e) {
      msg((e && e.name === 'NotAllowedError') ? 'Camera permission was refused. Allow camera access for this site in Settings > Safari > Camera.' : String(e.message || e));
      stop();
    } finally { $('startCam').disabled = false; }
  };

  function setConn(text, cls) { const p = $('camConn'); p.textContent = text; p.className = 'pill ' + (cls || ''); }
  function connect(code) {
    clearTimeout(reconnectTimer);
    if (!peer || peer.destroyed) {
      peer = new Peer(undefined, peerOpts);
      peer.on('open', () => dial(code));
      peer.on('disconnected', () => setTimeout(() => { if (running && !peer.destroyed) peer.reconnect(); }, 2000));
      peer.on('error', (e) => {
        setConn(e.type === 'peer-unavailable' ? 'Hub not found, retrying…' : 'Retrying (' + e.type + ')…', 'bad');
        retry(code);
      });
    } else if (peer.open) dial(code);
  }
  function dial(code) {
    setConn('Connecting to hub…');
    const c = peer.connect(hubPeerId(code), { serialization: 'binary', reliable: true });
    c.on('open', () => {
      conn = c; setConn('Connected to hub', 'ok');
      c.send({ type: 'hello', camId, name: store.get('camName', 'iPhone'), w: video.videoWidth, h: video.videoHeight });
      sendFrame();
    });
    c.on('close', () => { if (conn === c) conn = null; setConn('Hub disconnected, retrying…', 'bad'); retry(code); });
    c.on('error', () => { if (conn === c) conn = null; retry(code); });
  }
  function retry(code) { if (!running) return; clearTimeout(reconnectTimer); reconnectTimer = setTimeout(() => connect(code), 3000); }

  async function loop() {
    if (!running) return;
    const t0 = performance.now();
    try {
      if (video.readyState >= 2 && video.videoWidth) {
        const preds = await model.detect(video, 20, 0.4);
        msOut = Math.round(performance.now() - t0);
        const W = video.videoWidth, H = video.videoHeight;
        drawOverlay(preds, W, H);
        if (conn && conn.open) {
          conn.send({ type: 'det', t: Date.now(), fps: fpsOut, ms: msOut,
            dets: preds.map((p) => [p.class, +p.score.toFixed(3), +(p.bbox[0] / W).toFixed(4), +(p.bbox[1] / H).toFixed(4), +(p.bbox[2] / W).toFixed(4), +(p.bbox[3] / H).toFixed(4)]) });
        }
        frames++;
        const now = performance.now();
        if (now - fpsT >= 2000) { fpsOut = Math.round(frames * 10000 / (now - fpsT)) / 10; frames = 0; fpsT = now; }
        $('camFpsOut').textContent = fpsOut + ' fps'; $('camMs').textContent = msOut + ' ms';
        const counts = {}; for (const p of preds) counts[p.class] = (counts[p.class] || 0) + 1;
        $('camSeen').textContent = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing seen';
      }
    } catch (e) { console.warn(e); }
    const wait = Math.max(0, 1000 / fps - (performance.now() - t0));
    setTimeout(loop, wait);
  }
  function drawOverlay(preds, W, H) {
    if (overlay.width !== W) { overlay.width = W; overlay.height = H; }
    octx.clearRect(0, 0, W, H);
    octx.lineWidth = Math.max(2, W / 200); octx.font = `600 ${Math.round(W / 28)}px -apple-system, sans-serif`;
    for (const p of preds) {
      const [x, y, w, h] = p.bbox, col = colorFor(p.class);
      octx.strokeStyle = col; octx.strokeRect(x, y, w, h);
      octx.fillStyle = col; octx.fillText(`${p.class} ${Math.round(p.score * 100)}%`, x + 4, Math.max(W / 28, y - 6));
    }
  }
  const snap = document.createElement('canvas');
  function sendFrame() {
    if (!conn || !conn.open || !video.videoWidth) return;
    snap.width = 320; snap.height = Math.round(320 * video.videoHeight / video.videoWidth);
    snap.getContext('2d').drawImage(video, 0, 0, snap.width, snap.height);
    conn.send({ type: 'frame', img: snap.toDataURL('image/jpeg', 0.6) });
  }
  async function keepAwake() {
    try { if ('wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); } } catch {}
  }
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || !running) return;
    keepAwake();
    const track = stream && stream.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') { try { await openCamera(); } catch (e) { setConn('Camera stopped: ' + e.message, 'bad'); } }
  });
  function stop() {
    running = false; clearInterval(frameTimer); clearTimeout(reconnectTimer);
    try { stream && stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { conn && conn.close(); } catch {}
    try { peer && peer.destroy(); } catch {}
    peer = null; conn = null;
    try { wakeLock && wakeLock.release(); } catch {}
    $('camLive').hidden = true; $('camSetup').hidden = false;
  }
  $('stopCam').onclick = stop;
  $('dimBtn').onclick = () => { $('dim').hidden = false; };
  $('dim').onclick = () => { $('dim').hidden = true; };
}

/* ---------------------------------------------------------------- START */
$('pickHub').onclick = startHub;
$('pickCam').onclick = startCamera;
if (qs.get('join') || qs.get('role') === 'cam') startCamera();
else if (qs.get('role') === 'hub') startHub();
})();
