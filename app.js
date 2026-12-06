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
const APP_VERSION = '2026.12.06-3';   // keep in step with version.json and the ?v= in index.html
const PREFIX = 'sparecam-v1-';
// The browser does not always notice when the pairing service drops (half-open connections after Wi-Fi changes etc.),
// so check it answers every 10 s. When it comes back after an outage, register again under the same id.
function watchSignal(getPeer, onDown, onBack) {
  let down = false;
  const base = peerOpts.host ? `${peerOpts.secure ? 'https' : 'http'}://${peerOpts.host}:${peerOpts.port}${(peerOpts.path || '/').replace(/\/$/, '')}` : 'https://0.peerjs.com';
  ticker.every(async () => {
    const p = getPeer(); if (!p || p.destroyed) return;
    let ok = false;
    try {
      const ac = new AbortController(), t = setTimeout(() => ac.abort(), 5000);
      const r = await fetch(base + '/peerjs/id?ts=' + Date.now(), { cache: 'no-store', signal: ac.signal });
      clearTimeout(t); ok = r.ok;
    } catch {}
    if (!ok) { if (!down) { down = true; onDown(); } return; }
    if (down) { down = false; onBack(); }
  }, 10000);
}
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const randCode = (n = 6) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
const hubPeerId = (code) => PREFIX + code.toLowerCase();

const COCO = ['person','bicycle','car','motorcycle','airplane','bus','train','truck','boat','traffic light','fire hydrant','stop sign','parking meter','bench','bird','cat','dog','horse','sheep','cow','elephant','bear','zebra','giraffe','backpack','umbrella','handbag','tie','suitcase','frisbee','skis','snowboard','sports ball','kite','baseball bat','baseball glove','skateboard','surfboard','tennis racket','bottle','wine glass','cup','fork','knife','spoon','bowl','banana','apple','sandwich','orange','broccoli','carrot','hot dog','pizza','donut','cake','chair','couch','potted plant','bed','dining table','toilet','tv','laptop','mouse','remote','keyboard','cell phone','microwave','oven','toaster','sink','refrigerator','book','clock','vase','scissors','teddy bear','hair drier','toothbrush'];
const COLORS = { person: '#3ddc97', dog: '#ffb020', cat: '#ffb020', car: '#5aa9ff', truck: '#5aa9ff' };
const colorFor = (c) => COLORS[c] || '#c58aff';

// Timers that keep running when the page is in the background (browsers slow down normal timers there)
const ticker = (() => {
  try {
    const w = new Worker(URL.createObjectURL(new Blob(['const t={};onmessage=e=>{const m=e.data;if(m.cmd==="start"){t[m.id]=setInterval(()=>postMessage(m.id),m.ms)}else if(m.cmd==="stop"){clearInterval(t[m.id]);delete t[m.id]}}'], { type: 'text/javascript' })));
    const cbs = {}; let n = 0;
    w.onmessage = (e) => { const f = cbs[e.data]; if (f) f(); };
    return { every(fn, ms) { const id = ++n; cbs[id] = fn; w.postMessage({ cmd: 'start', id, ms }); return id; }, clear(id) { delete cbs[id]; w.postMessage({ cmd: 'stop', id }); } };
  } catch { return { every: (fn, ms) => setInterval(fn, ms), clear: (id) => clearInterval(id) }; }
})();
const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
function deviceLabel() {
  const u = navigator.userAgent;
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Macintosh/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : /Linux/.test(u) ? 'Linux' : 'Unknown device';
  const br = /EdgA?\//.test(u) ? 'Edge' : /Firefox|FxiOS/.test(u) ? 'Firefox' : /Chrome|CriOS/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : '';
  return br ? `${os} · ${br}` : os;
}
function show(view) {
  for (const v of ['start', 'hub', 'cam']) $(v).hidden = v !== view;
}
function baseUrl() {
  const p = new URLSearchParams(location.search);
  p.delete('role'); p.delete('join'); p.delete('auto'); p.delete('v');
  const s = p.toString();
  return location.origin + location.pathname + (s ? '?' + s + '&' : '?');
}

/* ------------------------------------------------------------------ HUB */
function startHub() {
  show('hub');
  history.replaceState(null, '', baseUrl() + 'role=hub');
  updateParams = () => ({ role: 'hub' });
  let code = store.get('hubCode', null) || randCode();
  let peer;
  const cams = new Map();          // camId -> record
  const ruleState = new Map();     // ruleId|camId -> {since, lastFire}
  let rules = store.get('rules', null) || [{ id: 'r1', obj: 'person', count: 1, secs: 2, cam: '*', zone: null }];
  let drawingRule = null;
  const camNames = store.get('camNames', {});
  const known = store.get('known', {});
  const camSettings = store.get('camSettings', {});
  const hubStarted = Date.now();
  const remember = (cam) => { known[cam.id] = { name: cam.name, dev: cam.dev || '', t: cam.lastSeen || Date.now() }; store.set('known', known); };
  let events = store.get('events', []);
  const allRule = Object.assign({ on: true, alert: false }, store.get('allRule', {}));
  const saveAll = () => { store.set('allRule', allRule); renderRules(); };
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
    {
      const row = document.createElement('div'); row.className = 'rule builtin' + (allRule.on ? '' : ' disabled');
      const txt = document.createElement('div'); txt.className = 'txt'; txt.textContent = 'All detections (built in)';
      const sub = document.createElement('span'); sub.className = 'sub';
      sub.textContent = allRule.on ? `Logs every object each camera sees, with a photo and clip. ${allRule.alert ? 'Also sounds the alert and notifies your phone.' : 'Quiet: no sound or phone notification.'}` : 'Off. Only your own rules below create events.';
      txt.appendChild(sub);
      const btns = document.createElement('div'); btns.className = 'btns';
      const onB = document.createElement('button'); onB.type = 'button'; onB.className = 'btn small' + (allRule.on ? ' on' : ' ghost'); onB.textContent = allRule.on ? 'On' : 'Off';
      onB.setAttribute('aria-pressed', String(allRule.on)); onB.onclick = () => { allRule.on = !allRule.on; saveAll(); };
      const alB = document.createElement('button'); alB.type = 'button'; alB.className = 'btn small ' + (allRule.alert ? 'on' : 'ghost'); alB.textContent = allRule.alert ? 'Alert: on' : 'Alert: off';
      alB.setAttribute('aria-pressed', String(allRule.alert)); alB.disabled = !allRule.on; alB.onclick = () => { allRule.alert = !allRule.alert; saveAll(); };
      btns.append(onB, alB); row.append(txt, btns); box.appendChild(row);
    }
    if (!rules.length) { const e = document.createElement('p'); e.className = 'empty'; e.textContent = 'No custom rules. Add one below.'; box.appendChild(e); return; }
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

  // Events (kept between visits; photos kept for the newest 20)
  let bannerTimer, viewing = null;
  const idb = new Promise((res) => { try { const r = indexedDB.open('sparecam', 1); r.onupgradeneeded = () => r.result.createObjectStore('clips'); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch { res(null); } });
  const idbDo = async (mode, fn) => { const db = await idb; if (!db) return undefined; return new Promise((res) => { try { const t = db.transaction('clips', mode); const rq = fn(t.objectStore('clips')); t.oncomplete = () => res(rq && rq.result); t.onerror = t.onabort = () => res(undefined); } catch { res(undefined); } }); };
  const clipPut = (k, v) => idbDo('readwrite', (s) => s.put(v, k));
  const clipGet = (k) => idbDo('readonly', (s) => s.get(k));
  const clipDel = (k) => idbDo('readwrite', (s) => s.delete(k));
  function saveEvents() {
    while (events.length > 40) { const e = events.pop(); if (e.clip) clipDel(e.t); }
    events.forEach((e, i) => { if (i >= 20) { if (e.clip) clipDel(e.t); e.clip = false; e.img = null; } });
    store.set('events', events.map((e) => ({ t: e.t, text: e.text, img: e.img, clip: !!e.clip, hub: e.hub || null })));
  }
  // 5 second clips: 2 s before + 3 s after the alert, from frames the camera streams
  const loadImg = (src) => new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = src; });
  async function buildClip(frames, camId) {
    const t0 = frames[0].t, out = [], c = document.createElement('canvas'), x = c.getContext('2d');
    for (const f of frames) {
      const im = await loadImg(f.src); if (!im) continue;
      c.width = im.width; c.height = im.height; x.drawImage(im, 0, 0);
      const W = c.width, H = c.height; x.lineWidth = 2;
      for (const r of rules) { if (!r.zone || (r.cam !== '*' && r.cam !== camId)) continue; x.setLineDash([6, 4]); x.strokeStyle = '#ffb020'; x.strokeRect(r.zone.x * W, r.zone.y * H, r.zone.w * W, r.zone.h * H); x.setLineDash([]); }
      x.font = '600 13px -apple-system, sans-serif';
      for (const d of f.dets) {
        const col = colorFor(d.c), l = `${d.c}${d.id ? ' #' + d.id : ''} ${Math.round(d.s * 100)}%`;
        x.strokeStyle = col; x.strokeRect(d.x * W, d.y * H, d.w * W, d.h * H);
        x.fillStyle = col; x.fillRect(d.x * W, Math.max(0, d.y * H - 15), x.measureText(l).width + 6, 15);
        x.fillStyle = '#000'; x.fillText(l, d.x * W + 3, Math.max(12, d.y * H - 3));
      }
      out.push({ dt: f.t - t0, img: c.toDataURL('image/jpeg', 0.6) });
    }
    return out;
  }
  function startClip(ev, cam) {
    if (cam.rec || !cam.hist || !cam.hist.length) return;
    const now = Date.now();
    cam.rec = { ev, frames: cam.hist.filter((f) => now - f.t <= 2000) };
    ev.recording = true;
    setTimeout(() => finishClip(cam), 3200);
  }
  async function finishClip(cam) {
    const r = cam.rec; cam.rec = null; if (!r) return;
    const ev = r.ev; ev.recording = false;
    if (r.frames.length >= 2) {
      const clip = await buildClip(r.frames, cam.id);
      if (clip.length >= 2 && events.includes(ev)) { await clipPut(ev.t, clip); ev.clip = true; saveEvents(); if (viewing === ev && $('viewer').open) loadClip(ev); }
    }
    renderEvents();
  }
  let playTimer, viewClip = null;
  function playClip() {
    clearTimeout(playTimer);
    if (!viewClip) return;
    let i = 0; $('viewPlay').hidden = true;
    const step = () => {
      $('viewImg').src = viewClip[i].img; i++;
      if (i < viewClip.length) playTimer = setTimeout(step, Math.max(30, viewClip[i].dt - viewClip[i - 1].dt));
      else $('viewPlay').hidden = false;
    };
    step();
  }
  async function loadClip(ev) {
    const c = await clipGet(ev.t);
    if (viewing === ev && $('viewer').open && c && c.length) { viewClip = c; playClip(); }
  }
  $('viewPlay').onclick = playClip;
  function renderEvents() {
    const evs = $('events'); evs.textContent = '';
    if (!events.length) { evs.innerHTML = '<li class="empty">No alerts yet.</li>'; return; }
    for (const e of events) {
      const li = document.createElement('li'); li.className = 'ev';
      if (e.img) { li.tabIndex = 0; li.setAttribute('role', 'button'); li.onclick = () => openViewer(e); li.onkeydown = (k) => { if (k.key === 'Enter') openViewer(e); }; }
      const body = document.createElement('div');
      const t = document.createElement('div'); t.textContent = e.text; t.style.fontWeight = '600';
      const w = document.createElement('div'); w.className = 'when'; w.textContent = new Date(e.t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) + (e.clip ? ' · ▶ 5 s clip' : e.recording ? ' · recording clip…' : '') + (e.hub ? ' · via ' + e.hub : '');
      body.append(t, w);
      if (e.img) { const img = document.createElement('img'); img.alt = ''; img.src = e.img; li.append(img, body); }
      else { li.style.gridTemplateColumns = '1fr'; li.append(body); }
      evs.appendChild(li);
    }
  }
  function openViewer(e) {
    viewing = e; viewClip = null; clearTimeout(playTimer); $('viewPlay').hidden = true;
    $('viewImg').src = e.img;
    $('viewCap').textContent = `${e.text} · ${new Date(e.t).toLocaleString()}`;
    $('viewSave').href = e.img; $('viewSave').download = 'alert-' + new Date(e.t).toISOString().replace(/[:.]/g, '-') + '.jpg';
    $('viewer').showModal();
    if (e.clip) loadClip(e);
  }
  $('viewer').addEventListener('close', () => { clearTimeout(playTimer); viewClip = null; });
  $('viewClose').onclick = () => $('viewer').close();
  $('viewer').addEventListener('click', (e) => { if (e.target === $('viewer')) $('viewer').close(); });
  $('viewDel').onclick = () => { if (viewing && viewing.clip) clipDel(viewing.t); events = events.filter((x) => x !== viewing); saveEvents(); renderEvents(); $('viewer').close(); };
  $('evClear').onclick = () => { if (events.length && confirm('Clear all alerts and photos?')) { events.forEach((e) => { if (e.clip) clipDel(e.t); }); events = []; saveEvents(); renderEvents(); } };
  function alertNow(text, cam, quiet) {
    let img = null;
    if (cam && cam.canvas && cam.canvas.width && cam.img) {
      const s = document.createElement('canvas'); s.width = 480; s.height = Math.round(480 * cam.canvas.height / cam.canvas.width);
      s.getContext('2d').drawImage(cam.canvas, 0, 0, s.width, s.height);
      img = s.toDataURL('image/jpeg', 0.7);
    }
    const ev = { t: Date.now(), text, img };
    events.unshift(ev);
    if (img && cam) startClip(ev, cam);
    saveEvents(); renderEvents();
    forwardEvent(ev, !!quiet);
    if (!quiet) raise(text);
  }
  function raise(text) {
    const b = $('banner'); b.textContent = text; b.hidden = false;
    clearTimeout(bannerTimer); bannerTimer = setTimeout(() => { b.hidden = true; }, 6000);
    beep();
    notify(text);
  }

  // Phone notifications through ntfy.sh (opt-in, text only)
  const notif = Object.assign({ on: false, topic: null }, store.get('notif', {}));
  let lastNotify = 0;
  const saveNotif = () => store.set('notif', notif);
  async function pushNtfy(text) {
    try {
      const r = await fetch('https://ntfy.sh/' + notif.topic, { method: 'POST', body: text, headers: { Title: 'Spare Cam', Priority: 'high', Tags: 'rotating_light' } });
      return r.ok;
    } catch { return false; }
  }
  function notify(text) {
    if (!notif.on || !notif.topic || Date.now() - lastNotify < 2000) return;
    lastNotify = Date.now();
    pushNtfy(text).then((ok) => { $('notifMsg').textContent = ok ? '' : 'Could not reach ntfy.sh, so that alert was not sent to your phone.'; });
  }
  function renderNotif() {
    $('notifState').textContent = notif.on ? 'on' : 'off';
    $('notifState').className = 'pill' + (notif.on ? ' ok' : '');
    $('notifOffBox').hidden = notif.on; $('notifOnBox').hidden = !notif.on;
    if (!notif.on) return;
    $('notifTopic').textContent = notif.topic;
    QRCode.toDataURL('https://ntfy.sh/' + notif.topic, { width: 240, margin: 1 }).then((src) => {
      const qr = $('notifQr'); qr.textContent = ''; const img = new Image(); img.src = src; img.alt = 'Scan to open the notification topic'; qr.appendChild(img);
    }).catch(() => {});
  }
  const newTopic = () => 'sparecam-' + randCode(16).toLowerCase();
  $('notifOn').onclick = () => { notif.on = true; notif.topic = notif.topic || newTopic(); saveNotif(); renderNotif(); };
  $('notifOff').onclick = () => { notif.on = false; saveNotif(); renderNotif(); };
  $('notifNew').onclick = () => { if (confirm('Make a new topic? You will need to subscribe to it again on your phone.')) { notif.topic = newTopic(); saveNotif(); renderNotif(); } };
  $('notifTest').onclick = async () => {
    $('notifMsg').textContent = 'Sending…';
    const ok = await pushNtfy('Test from Spare Cam. If you can read this, notifications work.');
    $('notifMsg').textContent = ok ? 'Sent. It should arrive on your phone in a few seconds.' : 'Could not reach ntfy.sh. Check this device is online.';
  };

  // Hub linking: other hubs report to this one (main), and this hub can report to a main hub
  const myHubId = store.get('hubId', null) || ('hub-' + randCode(10)); store.set('hubId', myHubId);
  const linked = store.get('linkedHubs', {});            // hubs linked to this one: id -> {id, name, dev, approved, t}
  for (const h of Object.values(linked)) { h.cams = []; h.conn = null; h.lastSeen = h.t || 0; h.cfg = { all: { on: true, alert: false }, rules: [] }; }
  const saveLinked = () => store.set('linkedHubs', Object.fromEntries(Object.entries(linked).filter(([, h]) => h.approved).map(([k, h]) => [k, { id: h.id, name: h.name, dev: h.dev, approved: true, t: h.lastSeen || 0 }])));
  const hubOnline = (h) => !!(h.approved && h.conn && h.conn.open && Date.now() - (h.lastSeen || 0) < 8000);
  const hubName = () => ($('hubName').value.trim() || deviceLabel()).slice(0, 24);
  $('hubName').value = store.get('hubName', ''); $('hubName').onchange = () => store.set('hubName', $('hubName').value.trim());
  const okImg = (s, max) => typeof s === 'string' && s.startsWith('data:image/jpeg') && s.length < max;
  function handleHubMsg(conn, m) {
    if (m.type === 'hubhello') {
      const id = String(m.hubId || '').slice(0, 40); if (!id) return;
      if (id === myHubId) { try { conn.send({ type: 'link', ok: false, msg: 'That is this same hub. Enter the main hub\'s code.' }); } catch {} return; }
      const h = linked[id] = Object.assign(linked[id] || { id, approved: false, cams: [], cfg: { all: { on: true, alert: false }, rules: [] } }, { name: String(m.name || 'Hub').slice(0, 24), dev: String(m.dev || '').slice(0, 40), conn, lastSeen: Date.now() });
      conn.hubId = id;
      try { conn.send(h.approved ? { type: 'link', ok: true } : { type: 'link', ok: false, pending: true }); } catch {}
      if (h.approved) { saveLinked(); flushQueue(h); }
      renderLinked(); return;
    }
    const h = conn.hubId && linked[conn.hubId];
    if (!h || !h.approved || h.conn !== conn) return;
    h.lastSeen = Date.now();
    if (m.type === 'hubstate') {
      if (m.name) h.name = String(m.name).slice(0, 24);
      h.cams = (Array.isArray(m.cams) ? m.cams : []).slice(0, 20).map((c) => ({
        id: String(c.id || '').slice(0, 40), name: String(c.name || 'Camera').slice(0, 24), off: !!c.off, dev: String(c.dev || '').slice(0, 40),
        facing: c.facing === 'user' || c.facing === 'environment' ? c.facing : '', cps: +c.cps || 0, fps: +c.fps || 0, ms: +c.ms || 0,
        bat: Number.isFinite(c.bat) ? Math.round(c.bat) : null, chg: !!c.chg,
        seen: c.seen && typeof c.seen === 'object' ? Object.entries(c.seen).slice(0, 10).map(([k, v]) => [String(k).slice(0, 30), +v || 0]) : [],
        thumb: okImg(c.thumb, 60000) ? c.thumb : (h.cams.find((o) => o.id === String(c.id))?.thumb || null),
      }));
      const cf = m.cfg && typeof m.cfg === 'object' ? m.cfg : {};
      h.tracks = (Array.isArray(m.tracks) ? m.tracks : []).slice(0, 12).map((o) => ({
        id: Math.max(0, Math.floor(+o.id || 0)), cls: String(o.cls || 'object').slice(0, 30), here: (Array.isArray(o.here) ? o.here : []).slice(0, 10).map((x) => String(x).slice(0, 24)),
        lastCam: String(o.lastCam || '').slice(0, 24), ago: Math.max(0, +o.ago || 0), first: Math.max(0, +o.first || 0),
        path: (Array.isArray(o.path) ? o.path : []).slice(0, 8).map((x) => String(x).slice(0, 24)), thumb: okImg(o.thumb, 20000) ? o.thumb : null }));
      h.cfg = { track: { on: !!(cf.track && cf.track.on), known: !!cf.track }, all: { on: !!(cf.all && cf.all.on), alert: !!(cf.all && cf.all.alert) },
        rules: (Array.isArray(cf.rules) ? cf.rules : []).slice(0, 30).map((r) => ({ id: String(r.id || '').slice(0, 40), obj: String(r.obj || '').slice(0, 30), count: +r.count || 1, secs: +r.secs || 0, cam: String(r.cam || '*').slice(0, 40), zone: !!r.zone })) };
      renderLinked();
    } else if (m.type === 'hubevent') {
      const ev = { t: +m.t || Date.now(), text: String(m.text || '').slice(0, 120), img: okImg(m.img, 200000) ? m.img : null, hub: h.name };
      events.unshift(ev); saveEvents(); renderEvents();
      if (!m.q) raise(`${ev.text} (${h.name})`);
    }
  }
  function allowHub(h) { h.approved = true; saveLinked(); try { h.conn && h.conn.send({ type: 'link', ok: true }); } catch {} flushQueue(h); renderLinked(); }
  function forgetHub(h, msg) { try { h.conn && h.conn.send({ type: 'link', ok: false, msg: msg || 'The main hub removed this link.' }); setTimeout(() => { try { h.conn.close(); } catch {} }, 300); } catch {} delete linked[h.id]; delete hubQueue[h.id]; saveQ(); saveLinked(); renderLinked(); }
  const hubQueue = store.get('hubQueue', {});            // changes waiting for a hub that is away: hubId -> [cmd]
  const saveQ = () => store.set('hubQueue', hubQueue);
  function enqueue(h, c) {
    const q = hubQueue[h.id] = hubQueue[h.id] || [];
    const same = (x) => x.op === c.op && (x.camId || '') === (c.camId || '');
    if (c.op === 'camopt' || c.op === 'allrule' || c.op === 'track') { const e = q.find(same); if (e) { Object.assign(e, c); saveQ(); return; } }
    else if (c.op === 'camrename' || c.op === 'hubname') { const i = q.findIndex(same); if (i >= 0) q.splice(i, 1); }
    q.push(c); if (q.length > 50) q.shift(); saveQ();
  }
  function sendCmd(h, payload) {
    if (hubOnline(h)) { try { h.conn.send(Object.assign({ type: 'hubcmd' }, payload)); return; } catch {} }
    enqueue(h, payload); renderLinked();
  }
  function flushQueue(h) {
    const q = hubQueue[h.id]; if (!q || !q.length || !h.conn || !h.conn.open) return;
    delete hubQueue[h.id]; saveQ();
    for (const c of q) { try { h.conn.send(Object.assign({ type: 'hubcmd' }, c)); } catch {} }
    renderLinked();
  }
  function watchLinked() {
    for (const h of Object.values(linked)) {
      if (!h.approved) continue;
      const on = hubOnline(h);
      if (h.wasOn === undefined) { h.wasOn = on; continue; }
      if (on !== h.wasOn) { h.wasOn = on; if (Date.now() - hubStarted > 20000) alertNow(on ? `${h.name} is back online` : `${h.name} went offline`, null); }
    }
  }
  function renderLinked() {
    const sec = $('linkedSec'), hubs = Object.values(linked);
    sec.hidden = !hubs.length; if (!hubs.length) { $('linked').textContent = ''; return; }
    const fa = document.activeElement;
    if (fa && sec.contains(fa) && (fa.tagName === 'SELECT' || fa.tagName === 'INPUT')) return;   // don't disturb someone who is editing
    const frag = document.createDocumentFragment();
    const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
    const btn = (label, fn, cls, dis) => { const b = el('button', 'btn small' + (cls ? ' ' + cls : ''), label); b.type = 'button'; b.disabled = !!dis; b.onclick = fn; return b; };
    const sel = (opts, val, fn, dis) => { const s2 = el('select'); for (const [v, t] of opts) { const o = el('option', '', t); o.value = v; s2.appendChild(o); } s2.value = val; s2.disabled = !!dis; s2.onchange = () => { fn(s2.value); s2.blur(); }; return s2; };
    for (const h of hubs) {
      const on = hubOnline(h), box = el('div', 'lhub' + (h.approved && !on ? ' off' : ''));
      const top = el('div', 'top'), left = el('div');
      left.append(el('div', 'drole', 'Linked hub'), el('b', '', h.name), el('div', 'sub', h.dev + (h.approved && !on && h.lastSeen ? ' · last seen ' + ago(Date.now() - h.lastSeen) + ' ago' : '')));
      top.append(left, el('span', 'pill ' + (!h.approved ? '' : on ? 'ok' : 'bad'), !h.approved ? 'wants to link' : on ? 'online' : 'offline'));
      box.appendChild(top);
      const waiting = (hubQueue[h.id] || []).length;
      if (waiting) box.appendChild(el('div', 'sub', `⏳ ${waiting} change${waiting > 1 ? 's' : ''} will be sent when this hub is back online`));
      if (!h.approved) {
        const row = el('div', 'row');
        row.append(btn('Allow', () => allowHub(h)), btn('Deny', () => forgetHub(h, 'The main hub did not allow this link.'), 'ghost'));
        box.appendChild(row); frag.appendChild(box); continue;
      }
      // Hub settings
      const cfg = h.cfg, hs = el('div', 'ctl');
      hs.appendChild(el('h3', '', 'Hub settings'));
      hs.append(
        btn('Rename hub', () => { const n = prompt('Hub name', h.name); if (n !== null && n.trim()) sendCmd(h, { op: 'hubname', name: n.trim() }); }, 'ghost', false),
        btn(cfg.all.on ? 'All detections: on' : 'All detections: off', () => sendCmd(h, { op: 'allrule', on: !cfg.all.on }), cfg.all.on ? 'on' : 'ghost', false),
        btn(cfg.all.alert ? 'Alert: on' : 'Alert: off', () => sendCmd(h, { op: 'allrule', alert: !cfg.all.alert }), cfg.all.alert ? 'on' : 'ghost', !cfg.all.on));
      box.appendChild(hs);
      // Rules
      const rs = el('div', 'ctl'); rs.appendChild(el('h3', '', 'Rules on this hub'));
      const camLabel = (id) => id === '*' ? 'any camera' : ((h.cams.find((c) => c.id === id) || {}).name || 'saved camera');
      if (!cfg.rules.length) rs.appendChild(el('span', 'sub', 'No custom rules.'));
      for (const r of cfg.rules) {
        const line = el('div', 'rl'); line.appendChild(el('span', '', `${r.count > 1 ? r.count + '+ ' : ''}${r.obj} for ${r.secs}s · ${camLabel(r.cam)}${r.zone ? ' · zone' : ''}`));
        line.appendChild(btn('Delete', () => sendCmd(h, { op: 'ruledel', id: r.id }), 'ghost', false)); rs.appendChild(line);
      }
      const fo = sel(all.map((c) => [c, c]), 'person', () => {}, false), fc = el('input'), fs = el('input'), fcam = sel([['*', 'any camera']].concat(h.cams.map((c) => [c.id, c.name])), '*', () => {}, false);
      fc.type = 'number'; fc.min = 1; fc.max = 20; fc.value = 1; fc.title = 'count at least'; fs.type = 'number'; fs.min = 0; fs.max = 600; fs.step = 0.5; fs.value = 2; fs.title = 'seconds'; fc.disabled = fs.disabled = false;
      fo.onchange = null; fcam.onchange = null;
      rs.append(el('span', 'sub', 'Alert when'), fo, el('span', 'sub', 'count ≥'), fc, el('span', 'sub', 'for'), fs, el('span', 'sub', 's on'), fcam,
        btn('Add rule', () => sendCmd(h, { op: 'ruleadd', obj: fo.value, count: +fc.value || 1, secs: +fs.value || 0, cam: fcam.value }), '', false));
      box.appendChild(rs);
      // Tracked objects on that hub (its own group of cameras)
      if (cfg.track && cfg.track.known) {
        const ts = el('div', 'ctl'); ts.appendChild(el('h3', '', 'Tracked on this hub'));
        ts.appendChild(btn(cfg.track.on ? 'Tracking: on' : 'Tracking: off', () => sendCmd(h, { op: 'track', on: !cfg.track.on }), cfg.track.on ? 'on' : 'ghost', false));
        const tl = el('div', 'tracks');
        if (!(h.tracks || []).length) tl.appendChild(el('span', 'sub', cfg.track.on ? 'Nothing tracked right now.' : 'Tracking is off on this hub.'));
        for (const o of h.tracks || []) tl.appendChild(trackCard(on ? o : Object.assign({}, o, { here: [] }), el));
        ts.appendChild(tl); box.appendChild(ts);
      }
      // Cameras
      const row = el('div', 'row');
      if (!h.cams.length) row.appendChild(el('span', 'sub', 'No cameras reported yet.'));
      for (const c of h.cams) {
        const m = el('div', 'mini' + (c.off || !on ? ' off' : ''));
        if (c.thumb) { const i = new Image(); i.src = c.thumb; i.alt = ''; m.appendChild(i); } else m.appendChild(el('div', 'ph', 'no picture'));
        const mt = el('div', 'mt'); mt.append(el('b', '', c.name));
        const seen = c.seen.map(([k, v]) => `${v} ${k}`).join(', ');
        mt.append(el('div', 'sub', c.off ? 'offline' : (seen ? 'Seeing: ' + seen : 'Nothing detected')), el('div', 'sub', [c.bat != null ? `🔋${c.bat}%${c.chg ? '⚡' : ''}` : '', c.fps ? `${c.fps} fps` : ''].filter(Boolean).join(' · ')));
        m.appendChild(mt);
        const mc = el('div', 'mc'), dis = false;
        mc.append(
          sel([['environment', 'Back'], ['user', 'Front']], c.facing || 'environment', (v) => sendCmd(h, { op: 'camopt', camId: c.id, facing: v }), dis),
          sel([['2', '2/s'], ['5', '5/s'], ['10', '10/s']], String(c.cps || 5), (v) => sendCmd(h, { op: 'camopt', camId: c.id, fps: +v }), dis),
          btn('Rename', () => { const n = prompt('Camera name', c.name); if (n !== null && n.trim()) sendCmd(h, { op: 'camrename', camId: c.id, name: n.trim() }); }, 'ghost', false),
          btn('Remove', () => { if (confirm(`Remove ${c.name} from ${h.name}? It will stop sending and disconnect.`)) sendCmd(h, { op: 'camremove', camId: c.id }); }, 'ghost', false));
        m.appendChild(mc); row.appendChild(m);
      }
      box.appendChild(row);
      const f = btn('Unlink this hub', () => { if (confirm(`Unlink ${h.name}? It will have to be approved again.`)) forgetHub(h); }, 'ghost'); f.style.marginTop = '10px'; box.appendChild(f);
      frag.appendChild(box);
    }
    sec.querySelector('#linked').replaceChildren(frag);
  }
  // Commands from the main hub (only accepted over the link this hub opened to its main hub)
  function runCmd(m) {
    const cam = m.camId ? cams.get(String(m.camId)) : null;
    switch (m.op) {
      case 'camopt': {
        const p = {}; if ([2, 5, 10].includes(+m.fps)) p.fps = +m.fps; if (m.facing === 'user' || m.facing === 'environment') p.facing = m.facing;
        if (cam) setCamOpt(cam, p);
        else if (m.camId) { const id = String(m.camId).slice(0, 40); camSettings[id] = Object.assign({ fps: 5, facing: 'environment' }, camSettings[id], p); store.set('camSettings', camSettings); }   // applied when that camera reconnects
        break;
      }
      case 'camrename': if (String(m.name || '').trim()) { if (cam) setCamName(cam, m.name); else if (m.camId) { const id = String(m.camId).slice(0, 40); camNames[id] = String(m.name).trim().slice(0, 24); store.set('camNames', camNames); if (known[id]) { known[id].name = camNames[id]; store.set('known', known); } } } break;
      case 'camremove': if (cam) removeCamNow(cam); else if (m.camId) { const id = String(m.camId).slice(0, 40); delete known[id]; delete camSettings[id]; store.set('known', known); store.set('camSettings', camSettings); } break;
      case 'hubname': { const n = String(m.name || '').trim().slice(0, 24); if (n) { $('hubName').value = n; store.set('hubName', n); } break; }
      case 'track': if (typeof m.on === 'boolean') { track.on = m.on; saveTrack(); } break;
      case 'allrule': if (typeof m.on === 'boolean') allRule.on = m.on; if (typeof m.alert === 'boolean') allRule.alert = m.alert; saveAll(); break;
      case 'ruleadd': {
        const obj = String(m.obj || ''), count = Math.min(20, Math.max(1, +m.count || 1)), secs = Math.min(600, Math.max(0, +m.secs || 0)), camId = m.cam === '*' || cams.has(String(m.cam)) ? String(m.cam) : '*';
        if (COCO.includes(obj)) { rules.push({ id: 'r' + Date.now(), obj, count, secs, cam: camId, zone: null }); saveRules(); }
        break;
      }
      case 'ruledel': rules = rules.filter((r) => r.id !== String(m.id)); if (drawingRule === String(m.id)) drawingRule = null; saveRules(); break;
    }
    sendState();
  }
  // This hub as a linked (worker) hub, reporting to a main hub
  let lastMain = 0, mainConn = null, linkOk = false, linkTimer, denied = false, mainCode = store.get('mainCode', '');
  $('mainCode').value = mainCode;
  const setLink = (t, cls) => { $('linkState').textContent = t; $('linkState').className = 'pill ' + (cls || ''); };
  function connectMain() {
    clearTimeout(linkTimer);
    if (!mainCode) { setLink('standalone'); return; }
    if (denied || !peer || !peer.open || (mainConn && mainConn.open)) return;
    setLink('linking…');
    const c = peer.connect(hubPeerId(mainCode), { serialization: 'binary', reliable: true });
    mainConn = c; linkOk = false;
    c.on('open', () => c.send({ type: 'hubhello', hubId: myHubId, name: hubName(), dev: deviceLabel() }));
    c.on('data', (m) => {
      lastMain = Date.now();
      if (m && m.type === 'ping') { c.pinged = true; if (m.v && m.v !== APP_VERSION) checkUpdate(); return; }
      if (m && m.type === 'hubcmd') { if (linkOk && c === mainConn) runCmd(m); return; }
      if (!m || m.type !== 'link') return;
      if (m.ok) { linkOk = true; setLink('linked to ' + mainCode, 'ok'); $('linkMsg').textContent = 'Linked. This hub now reports its cameras and alerts to the main hub.'; sendState(); }
      else if (m.pending) { setLink('waiting for approval'); $('linkMsg').textContent = 'Waiting for the main hub to approve this hub. Open the main hub and tap Allow.'; }
      else { denied = true; linkOk = false; setLink('not allowed', 'bad'); $('linkMsg').textContent = m.msg || 'The main hub did not allow this link.'; }
    });
    c.on('close', () => {
      if (mainConn && mainConn !== c) return;                 // an older attempt closing late
      mainConn = null; linkOk = false;
      if (mainCode && !denied) { setLink('reconnecting…', 'bad'); clearTimeout(linkTimer); linkTimer = setTimeout(connectMain, 2000); }
    });
    c.on('error', () => {});
    setTimeout(() => {                                       // an attempt that never opens does not report closing: give up on it and try again
      if (mainConn !== c || c.open) return;
      mainConn = null; try { c.close(); } catch {}
      if (mainCode && !denied) { setLink('reconnecting…', 'bad'); clearTimeout(linkTimer); linkTimer = setTimeout(connectMain, 2000); }
    }, 10000);
  }
  $('linkBtn').onclick = () => {
    const v = $('mainCode').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(v)) { $('linkMsg').textContent = 'Enter the 6-character code shown on the main hub.'; return; }
    if (v === code) { $('linkMsg').textContent = 'That is this hub\'s own code. Enter the main hub\'s code.'; return; }
    store.set('hubName', $('hubName').value.trim()); mainCode = v; store.set('mainCode', v); denied = false;
    try { mainConn && mainConn.close(); } catch {} mainConn = null; $('linkMsg').textContent = ''; connectMain();
  };
  $('unlinkBtn').onclick = () => { mainCode = ''; store.set('mainCode', ''); denied = false; clearTimeout(linkTimer); const c = mainConn; mainConn = null; linkOk = false; try { c && c.close(); } catch {} $('mainCode').value = ''; $('linkMsg').textContent = 'Unlinked.'; setLink('standalone'); };
  function thumbOf(cam) {
    if (!cam.img || !cam.img.width) return null;
    const c = document.createElement('canvas'); c.width = 240; c.height = Math.round(240 * cam.img.height / cam.img.width);
    c.getContext('2d').drawImage(cam.img, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.5);
  }
  function sendState() {
    if (!mainConn || !mainConn.open || !linkOk) return;
    const list = [...cams.values()].map((c) => {
      const seen = {}; for (const d of c.dets) if (d.s >= 0.5) seen[d.c] = (seen[d.c] || 0) + 1;
      return { id: c.id, name: c.name, off: !!c.offline, dev: c.dev, facing: c.facing, cps: c.cps, fps: c.fps, ms: c.ms, bat: c.bat, chg: c.chg, seen, thumb: c.offline ? null : thumbOf(c) };
    });
    try { mainConn.send({ type: 'hubstate', name: hubName(), dev: deviceLabel(), cams: list, tracks: trackList(12), cfg: { track: { on: track.on }, all: { on: allRule.on, alert: allRule.alert }, rules: rules.map((r) => ({ id: r.id, obj: r.obj, count: r.count, secs: r.secs, cam: r.cam, zone: !!r.zone })) } }); } catch {}
  }
  ticker.every(sendState, 2000);
  // heartbeat: lets cameras and linked hubs notice quickly when this hub has gone away
  ticker.every(() => {
    for (const c of cams.values()) if (!c.offline && c.conn && c.conn.open) { try { c.conn.send({ type: 'ping', v: APP_VERSION }); } catch {} }
    for (const h of Object.values(linked)) if (h.approved && h.conn && h.conn.open) { try { h.conn.send({ type: 'ping', v: APP_VERSION }); } catch {} }
  }, 2000);
  function forwardEvent(ev, quiet) {
    if (!mainConn || !mainConn.open || !linkOk) return;
    try { mainConn.send({ type: 'hubevent', t: ev.t, text: ev.text, img: ev.img, q: quiet }); } catch {}
  }

  // Object recognition runs here on the hub, on the pictures each camera streams in
  let model = null;
  const setModel = (t, cls) => { $('hubModel').textContent = t; $('hubModel').className = 'status ' + (cls || ''); };
  (async () => {
    try {
      setModel('Recognition: loading model (about 18 MB, first time only)…');
      if (!window.cocoSsd) { await loadScript('lib/tf.min.js'); await loadScript('lib/coco-ssd.min.js'); }
      try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
      await tf.ready();
      model = await cocoSsd.load({ base: 'lite_mobilenet_v2', modelUrl: 'model/model.json' });
      setModel('Recognition: running on this hub');
      kickDetect();
    } catch (e) { setModel('Recognition could not start: ' + (e.message || e), 'bad'); }
  })();
  let detBusy = false, detTimer = null, rr = 0, lastDet = 0;
  function kickDetect() { if (!detTimer && !detBusy) detTimer = setTimeout(detectNext, 0); }
  async function detectNext() {
    detTimer = null;
    if (!model || detBusy) return;
    const list = [...cams.values()].filter((c) => c.pending && !c.offline);
    if (!list.length) return;
    const cam = list[rr++ % list.length];                 // take cameras in turn, newest picture only
    const f = cam.pending; cam.pending = null;
    detBusy = true; lastDet = Date.now();
    const t0 = performance.now();
    try {
      const img = f.img, W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
      const preds = await model.detect(img, 20, 0.4);
      const dets = preds.map((q) => ({ c: q.class, s: q.score, x: q.bbox[0] / W, y: q.bbox[1] / H, w: q.bbox[2] / W, h: q.bbox[3] / H }));
      if (cams.get(cam.id) === cam && !cam.offline) trackFrame(cam, img, dets);
      f.dets = dets;
      if (cams.get(cam.id) === cam && !cam.offline) {
        cam.dets = dets; cam.ms = Math.round(performance.now() - t0);
        const now = Date.now(); cam.nDet = (cam.nDet || 0) + 1; if (!cam.fpsT) cam.fpsT = now;
        if (now - cam.fpsT >= 2000) { cam.fps = Math.round(cam.nDet * 10000 / (now - cam.fpsT)) / 10; cam.nDet = 0; cam.fpsT = now; }
        evaluate(cam); draw(cam); updateInfo(cam);
      }
    } catch (e) { console.warn(e); }
    detBusy = false;
    detTimer = setTimeout(detectNext, 15);                // a short pause keeps the page responsive
  }
  // normal timers slow down in background tabs; this nudges recognition along if it stalls
  ticker.every(() => { if (model && !detBusy && Date.now() - lastDet > 1500) { clearTimeout(detTimer); detTimer = null; kickDetect(); } }, 1000);

  const ago = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return s + ' s'; const m = Math.floor(s / 60); if (m < 60) return m + ' min ' + (s % 60) + ' s'; const h = Math.floor(m / 60); if (h < 24) return h + ' h ' + (m % 60) + ' min'; return Math.floor(h / 24) + ' d ' + (h % 24) + ' h'; };
  // Tracking: follow each object from picture to picture, and from camera to camera on this hub.
  // Each hub is its own group: an object keeps one number (Person #4) while it moves between this hub's cameras.
  const TRACK_DEF = ['person', 'dog', 'cat', 'bird', 'horse', 'car', 'truck', 'bus', 'motorcycle', 'bicycle'];
  const track = Object.assign({ on: true, classes: TRACK_DEF.slice() }, store.get('track', {}));
  let trackSeq = store.get('trackSeq', 0);
  const tracks = new Map();                              // id -> { id, cls, at: {camId: {box, t}}, hist, home, path, first, last, thumb }
  const REID_MS = 60000;                                 // how long a lost object can be picked up again, on any camera
  const hCan = document.createElement('canvas'); hCan.width = hCan.height = 16;
  const hCtx = hCan.getContext('2d', { willReadFrequently: true });
  function looks(img, W, H, d) {                         // colour make-up of the middle of the box (4 levels per channel)
    const sx = (d.x + d.w * 0.2) * W, sy = (d.y + d.h * 0.2) * H, sw = d.w * 0.6 * W, sh = d.h * 0.6 * H;
    if (sw < 3 || sh < 3) return null;
    hCtx.drawImage(img, sx, sy, sw, sh, 0, 0, 16, 16);
    const px = hCtx.getImageData(0, 0, 16, 16).data, h = new Array(64).fill(0);
    for (let i = 0; i < px.length; i += 4) h[(px[i] >> 6) * 16 + (px[i + 1] >> 6) * 4 + (px[i + 2] >> 6)] += 1 / 256;
    return h;
  }
  const alike = (a, b) => { if (!a || !b) return 0; let s = 0; for (let i = 0; i < 64; i++) s += Math.min(a[i], b[i]); return s; };
  const overlap = (a, b) => {
    const x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
    const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1); return i / (a.w * a.h + b.w * b.h - i || 1);
  };
  const gap = (a, b) => Math.hypot(a.x + a.w / 2 - b.x - b.w / 2, a.y + a.h / 2 - b.y - b.h / 2);
  const camNm = (id) => cams.get(id)?.name || known[id]?.name || 'a removed camera';
  const Cap = (c) => c.charAt(0).toUpperCase() + c.slice(1);
  function cropThumb(img, W, H, d) {
    const c = document.createElement('canvas'), bw = Math.max(1, d.w * W), bh = Math.max(1, d.h * H), k = 72 / Math.max(bw, bh);
    c.width = Math.max(1, Math.round(bw * k)); c.height = Math.max(1, Math.round(bh * k));
    c.getContext('2d').drawImage(img, d.x * W, d.y * H, bw, bh, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.6);
  }
  function trackFrame(cam, img, dets) {
    if (!track.on) return;
    const now = Date.now(), W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
    const cand = dets.filter((d) => d.s >= 0.5 && track.classes.includes(d.c)).map((d) => ({ d, t: null, h: null }));
    if (!cand.length) return;
    const taken = new Set();
    // 1. same camera, box overlaps where it just was
    const pairs = [];
    for (const c of cand) for (const t of tracks.values()) {
      const a = t.at[cam.id]; if (!a || t.cls !== c.d.c || now - a.t > 3000) continue;
      const v = overlap(a.box, c.d); if (v >= 0.25) pairs.push([v, c, t]);
    }
    pairs.sort((x, y) => y[0] - x[0]);
    for (const [, c, t] of pairs) if (!c.t && !taken.has(t.id)) { c.t = t; taken.add(t.id); }
    for (const c of cand) c.h = looks(img, W, H, c.d);
    // 2. the rest: nearby on this camera a moment ago, or the same look seen recently (on this or another camera)
    const opts = [];
    for (const c of cand) {
      if (c.t) continue;
      for (const t of tracks.values()) {
        if (t.cls !== c.d.c || taken.has(t.id) || now - t.last > REID_MS) continue;
        const a = t.at[cam.id], sim = alike(c.h, t.hist);
        let score = 0;
        if (a && now - a.t < 5000 && gap(a.box, c.d) < 0.3 && sim >= 0.55) score = sim + 0.3;
        else if (sim >= 0.72) score = sim + (Object.values(t.at).some((x) => now - x.t < 1500) ? 0 : 0.05);   // slight preference for objects not in view anywhere
        if (score) opts.push([score, c, t]);
      }
    }
    opts.sort((x, y) => y[0] - x[0]);
    for (const [, c, t] of opts) if (!c.t && !taken.has(t.id)) { c.t = t; taken.add(t.id); }
    // 3. anything left is new
    for (const c of cand) {
      if (!c.t) { c.t = { id: ++trackSeq, cls: c.d.c, at: {}, hist: null, home: null, path: [], first: now, last: now, thumb: null, thumbT: 0, moveT: 0 }; tracks.set(c.t.id, c.t); store.set('trackSeq', trackSeq); }
      const t = c.t, d = c.d;
      t.at[cam.id] = { box: { x: d.x, y: d.y, w: d.w, h: d.h }, t: now };
      t.last = now; d.id = t.id;
      if (c.h) t.hist = t.hist ? t.hist.map((v, i) => v * 0.8 + c.h[i] * 0.2) : c.h;
      if (!t.thumb || now - t.thumbT > 10000) { t.thumb = cropThumb(img, W, H, d); t.thumbT = now; }
      const prev = t.home;
      if (prev !== cam.id && (!prev || !t.at[prev] || now - t.at[prev].t > 2000)) {   // it has left the camera it was on
        t.home = cam.id;
        if (t.path[t.path.length - 1] !== cam.id) { t.path.push(cam.id); if (t.path.length > 8) t.path.shift(); }
        if (prev && now - t.moveT > 10000) { t.moveT = now; alertNow(`${Cap(t.cls)} #${t.id} moved from ${camNm(prev)} to ${cam.name}`, cam, true); }
      }
    }
  }
  function trackList(max) {
    const now = Date.now();
    return [...tracks.values()].filter((t) => now - t.last < 10 * 60000).sort((a, b) => b.last - a.last).slice(0, max).map((t) => ({
      id: t.id, cls: t.cls, here: Object.entries(t.at).filter(([, a]) => now - a.t < 3000).map(([id]) => camNm(id)),
      lastCam: camNm(t.home), ago: now - t.last, first: now - t.first, path: t.path.map(camNm), thumb: t.thumb,
    }));
  }
  ticker.every(() => { const now = Date.now(); for (const [id, t] of tracks) if (now - t.last > 10 * 60000) tracks.delete(id); }, 10000);
  function trackCard(o, el) {
    const d = el('div', 'trk' + (o.here.length ? '' : ' gone'));
    if (o.thumb) { const i = new Image(); i.src = o.thumb; i.alt = ''; d.appendChild(i); } else d.appendChild(el('div', 'ph'));
    const t = el('div');
    t.append(el('b', '', `${Cap(o.cls)} #${o.id}`),
      el('div', 'sub', o.here.length ? 'Now on ' + o.here.join(' + ') : `Last seen ${ago(o.ago)} ago on ${o.lastCam}`),
      el('div', 'sub', (o.path.length > 1 ? 'Path: ' + o.path.join(' → ') + ' · ' : '') + 'first seen ' + ago(o.first) + ' ago'));
    d.appendChild(t); return d;
  }
  const mkEl = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  function renderTrackCfg() {
    const b = $('trackOn'); b.textContent = track.on ? 'Tracking: on' : 'Tracking: off'; b.className = 'btn small ' + (track.on ? 'on' : 'ghost');
    const box = $('trackClasses'), frag = document.createDocumentFragment();
    for (const c of track.classes) {
      const x = mkEl('button', 'chip', c + ' ✕'); x.type = 'button'; x.title = 'Stop tracking ' + c; x.disabled = !track.on;
      x.onclick = () => { track.classes = track.classes.filter((k) => k !== c); saveTrack(); }; frag.appendChild(x);
    }
    const s = mkEl('select'); s.disabled = !track.on; s.setAttribute('aria-label', 'Track another kind of object');
    s.appendChild(mkEl('option', '', '+ track…')).value = '';
    for (const c of COCO) if (!track.classes.includes(c)) s.appendChild(mkEl('option', '', c)).value = c;
    s.onchange = () => { if (s.value) { track.classes.push(s.value); saveTrack(); } };
    frag.appendChild(s); box.replaceChildren(frag);
  }
  function renderTracks() {
    const box = $('tracks'); if (!box) return;
    const list = trackList(30);
    if (!track.on) { box.replaceChildren(mkEl('p', 'empty', 'Tracking is off.')); return; }
    if (!list.length) { box.replaceChildren(mkEl('p', 'empty', 'Nothing tracked yet. Objects get a number when a camera sees them, and keep it as they move between this hub\'s cameras.')); return; }
    box.replaceChildren(...list.map((o) => trackCard(o, mkEl)));
  }
  function saveTrack() {
    store.set('track', { on: track.on, classes: track.classes });
    if (!track.on) { tracks.clear(); for (const c of cams.values()) { for (const d of c.dets) delete d.id; draw(c); } }
    renderTrackCfg(); renderTracks();
  }
  $('trackOn').onclick = () => { track.on = !track.on; saveTrack(); };
  renderTrackCfg(); renderTracks();
  setInterval(renderTracks, 1000);

  // Devices: this hub (master) and every camera (worker)
  function devCard(opts) {
    const d = document.createElement('div'); d.className = 'dev' + (opts.master ? ' master' : '') + (opts.off ? ' off' : '');
    const top = document.createElement('div'); top.className = 'top';
    const left = document.createElement('div');
    const role = document.createElement('div'); role.className = 'drole'; role.textContent = opts.master ? 'Master · hub' : 'Worker · camera';
    const nm = document.createElement('b'); nm.textContent = opts.name; left.append(role, nm);
    const pill = document.createElement('span'); pill.className = 'pill ' + (opts.pillCls || ''); pill.textContent = opts.pill;
    top.append(left, pill); d.appendChild(top);
    const dl = document.createElement('dl');
    for (const [k, v] of opts.rows) { if (v == null || v === '') continue; const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = v; dl.append(dt, dd); }
    d.appendChild(dl);
    if (opts.forget) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost small'; b.textContent = 'Forget'; b.onclick = opts.forget; d.appendChild(b); }
    return d;
  }
  function renderDevices() {
    const box = $('devices'); if (!box) return;
    const now = Date.now(), frag = document.createDocumentFragment();
    const sigOk = !!(peer && peer.open && !peer.disconnected);
    const online = [...cams.values()].filter((c) => !c.offline).length;
    frag.appendChild(devCard({ master: true, name: 'This hub', pill: sigOk ? 'online' : (peer && !peer.open && !peer.disconnected && !peer.destroyed ? 'connecting…' : 'signal lost'), pillCls: sigOk ? 'ok' : 'bad', rows: [
      ['Device', deviceLabel()], ['Pairing code', code], ['Cameras online', `${online} of ${cams.size + Object.keys(known).filter((k) => !cams.has(k)).length}`], ['Running for', ago(now - hubStarted)], ...(Object.keys(linked).length ? [['Linked hubs online', `${Object.values(linked).filter(hubOnline).length} of ${Object.keys(linked).length}`]] : []) ] }));
    for (const c of cams.values()) {
      frag.appendChild(devCard({ name: c.name, off: c.offline, pill: c.offline ? 'offline' : 'online', pillCls: c.offline ? 'bad' : 'ok', rows: [
        ['Device', c.dev], ['Lens', c.facing === 'user' ? 'Front' : c.facing === 'environment' ? 'Back' : ''], ['Picture', c.w ? `${c.w}×${c.h}` : ''], ['Checks per sec', c.cps ? String(c.cps) : ''],
        ['Speed', c.offline || c.fps == null ? '' : `${c.fps} fps · ${c.ms} ms`], ['Battery', c.bat != null ? `${c.bat}%${c.chg ? ' (charging)' : ''}` : ''],
        [c.offline ? 'Last seen' : 'Connected for', c.offline ? (c.lastSeen ? ago(now - c.lastSeen) + ' ago' : '') : (c.since ? ago(now - c.since) : '')] ] }));
    }
    for (const [id, k] of Object.entries(known)) {
      if (cams.has(id)) continue;
      frag.appendChild(devCard({ name: k.name, off: true, pill: 'not connected', pillCls: 'bad', rows: [['Device', k.dev], ['Last seen', k.t ? ago(now - k.t) + ' ago' : '']],
        forget: () => { delete known[id]; store.set('known', known); renderDevices(); } }));
    }
    box.replaceChildren(frag);
  }
  setInterval(renderDevices, 1000);
  ticker.every(() => { watchLinked(); renderLinked(); }, 2000);
  setInterval(() => { for (const c of cams.values()) if (!c.offline) remember(c); }, 15000);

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
    const btns = document.createElement('div'); btns.className = 'tileBtns';
    const mk = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost small'; b.textContent = label; b.onclick = fn; btns.appendChild(b); };
    mk('Rename', () => renameCam(cam));
    const sel = (label, opts, onchange) => { const l = document.createElement('label'); l.className = 'tileOpt'; l.append(label); const s = document.createElement('select'); for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; s.appendChild(o); } s.onchange = () => onchange(s.value); l.appendChild(s); btns.appendChild(l); return s; };
    cam.lensSel = sel('Lens', [['environment', 'Back'], ['user', 'Front']], (v) => setCamOpt(cam, { facing: v }));
    cam.cpsSel = sel('Checks/sec', [['2', '2'], ['5', '5'], ['10', '10']], (v) => setCamOpt(cam, { fps: +v }));
    mk('Remove', () => removeCam(cam));
    tile.append(canvas, info, seen, btns); grid.appendChild(tile);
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
  function sendConfig(cam) {
    const s = camSettings[cam.id]; if (!s || !cam.conn || !cam.conn.open) return;
    try { cam.conn.send({ type: 'cmd', cmd: 'config', fps: s.fps, facing: s.facing }); } catch {}
  }
  function setCamOpt(cam, patch) {
    const s = camSettings[cam.id] = Object.assign({ fps: cam.cps || 5, facing: cam.facing || 'environment' }, camSettings[cam.id], patch);
    store.set('camSettings', camSettings);
    if (patch.fps) cam.cps = patch.fps;
    if (cam.cpsSel && patch.fps) cam.cpsSel.value = String(patch.fps);
    if (cam.lensSel && patch.facing) cam.lensSel.value = patch.facing;
    sendConfig(cam); renderDevices();
  }
  function renameCam(cam) {
    const n = prompt('Camera name', cam.name);
    if (n === null) return;
    setCamName(cam, n);
  }
  function setCamName(cam, n) {
    cam.name = String(n).trim().slice(0, 24) || cam.name;
    camNames[cam.id] = cam.name; store.set('camNames', camNames);
    updateInfo(cam); renderCamOptions(); renderRules();
  }
  function removeCam(cam) {
    if (!confirm(`Remove ${cam.name}? It will stop sending and disconnect.`)) return;
    removeCamNow(cam);
  }
  function removeCamNow(cam) {
    try { if (cam.conn && cam.conn.open) { cam.conn.send({ type: 'cmd', cmd: 'stop' }); setTimeout(() => { try { cam.conn.close(); } catch {} }, 300); } } catch {}
    cam.tile.remove(); cams.delete(cam.id); delete known[cam.id]; store.set('known', known); delete camSettings[cam.id]; store.set('camSettings', camSettings);
    for (const k of [...ruleState.keys()]) if (k.endsWith('|' + cam.id)) ruleState.delete(k);
    if (!cams.size) $('grid').innerHTML = '<p class="empty">No cameras yet. On the iPhone, scan the QR code or open this page, pick Camera and enter the code.</p>';
    renderCamOptions(); renderRules(); setStatus();
  }
  function setStatus() { $('hubStatus').textContent = cams.size ? `${[...cams.values()].filter((c) => !c.offline).length} camera(s) connected` : 'Ready. Waiting for cameras.'; }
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
      const label = `${d.c}${d.id ? ' #' + d.id : ''} ${Math.round(d.s * 100)}%`;
      const tw = ctx.measureText(label).width + 10;
      ctx.fillStyle = col; ctx.fillRect(d.x * W, Math.max(0, d.y * H - 26), tw, 26);
      ctx.fillStyle = '#000'; ctx.fillText(label, d.x * W + 5, Math.max(20, d.y * H - 6));
    }
    if (cam.offline) { ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(0, 0, W, H); ctx.fillStyle = '#ff5d5d'; ctx.fillText('Offline', 16, 32); }
  }
  function redrawAll() { for (const c of cams.values()) draw(c); }
  function updateInfo(cam) {
    cam.nameEl.textContent = cam.name;
    cam.statEl.textContent = cam.offline ? 'offline' : `${cam.bat != null ? '🔋' + cam.bat + '%' + (cam.chg ? '⚡' : '') + ' · ' : ''}${cam.fps ?? '–'} fps · ${cam.ms ?? '–'} ms`;
    const counts = {}, ids = {};
    for (const d of cam.dets) { counts[d.c] = (counts[d.c] || 0) + 1; if (d.id) (ids[d.c] = ids[d.c] || []).push('#' + d.id); }
    const s = Object.entries(counts).map(([k, v]) => `${v} ${k}${ids[k] ? ' (' + ids[k].join(', ') + ')' : ''}`).join(', ');
    cam.seenEl.textContent = !cam.offline && cam.ver !== APP_VERSION ? '⚠ This phone runs an older version of the app, so remote control won\'t work. Reload the page on the phone once.' : (s ? 'Seeing: ' + s : 'Nothing detected');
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
          st.lastFire = now; (cam.ruleFired = cam.ruleFired || {})[r.obj] = now;
          alertNow(`${n} ${r.obj}${n > 1 ? 's' : ''} on ${cam.name}${r.zone ? ' (in zone)' : ''}`, cam);
        }
      } else st.since = null;
      ruleState.set(key, st);
    }
    if (allRule.on) {
      const seen = cam.allSeen = cam.allSeen || {}, fired = cam.allFired = cam.allFired || {};
      const counts = {};
      for (const d of cam.dets) if (d.s >= 0.5) counts[d.c] = (counts[d.c] || 0) + 1;
      for (const [c, n] of Object.entries(counts)) {
        const fresh = !seen[c] || now - seen[c] > 3000;          // it was out of view, now it appeared
        seen[c] = now;
        if (!fresh || now - (fired[c] || 0) < COOLDOWN || now - ((cam.ruleFired || {})[c] || 0) < 3000) continue;
        fired[c] = now;
        alertNow(`${n} ${c}${n > 1 ? 's' : ''} on ${cam.name}`, cam, !allRule.alert);
      }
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
        cam.name = camNames[id] || (known[id] && known[id].name) || String(m.name || 'Camera').slice(0, 24);
        if (!camNames[id] && !known[id] && !cams.has(id)) { const base = cam.name; let n = 1; while ([...cams.values()].some((c) => c.name === cam.name) || Object.values(known).some((k) => k.name === cam.name)) cam.name = base + ' ' + (++n); }
        if (cam.conn && cam.conn !== conn) try { cam.conn.close(); } catch {}
        cam.conn = conn; cam.lastSeen = Date.now();
        cam.ver = String(m.v || '').slice(0, 20); cam.dev = String(m.dev || '').slice(0, 40); cam.facing = m.facing === 'user' || m.facing === 'environment' ? m.facing : null; cam.w = +m.w || 0; cam.h = +m.h || 0; cam.cps = +m.fps || cam.cps || 5;
        { const s = camSettings[id]; if (s && ((s.fps && s.fps !== cam.cps) || (s.facing && cam.facing && s.facing !== cam.facing))) { try { conn.send({ type: 'cmd', cmd: 'config', fps: s.fps, facing: s.facing }); } catch {} } }
        const wasOffline = cam.offline; cam.offline = false;
        if (!cam.since || wasOffline) cam.since = Date.now();
        remember(cam);
        cams.set(id, cam); ensureTile(cam); cam.tile.classList.remove('offline');
        if (cam.lensSel) { cam.lensSel.value = cam.facing || 'environment'; cam.cpsSel.value = String(cam.cps); }
        renderCamOptions(); renderRules(); updateInfo(cam); draw(cam);
        setStatus();
        if (wasOffline) alertNow(`${cam.name} is back online`, null);
        return;
      }
      if (m.type === 'hubhello' || m.type === 'hubstate' || m.type === 'hubevent') { handleHubMsg(conn, m); return; }
      if (!cam) return;
      cam.lastSeen = Date.now();
      if (m.type === 'det') {
        // older phone pages sent their own detections; recognition now runs on the hub
      } else if (m.type === 'status') {
        cam.bat = Number.isFinite(m.bat) ? Math.round(m.bat) : null; cam.chg = !!m.chg;
        if (cam.bat != null && cam.bat <= 20 && !cam.chg && !cam.lowWarned) { cam.lowWarned = true; alertNow(`${cam.name} battery low (${cam.bat}%)`, null); }
        if (cam.bat == null || cam.chg || cam.bat > 30) cam.lowWarned = false;
        updateInfo(cam);
      } else if (m.type === 'frame' && typeof m.img === 'string' && m.img.startsWith('data:image/jpeg')) {
        const f = { t: Date.now(), src: m.img, dets: cam.dets };
        (cam.hist = cam.hist || []).push(f);
        while (cam.hist.length && f.t - cam.hist[0].t > 2500) cam.hist.shift();
        if (cam.rec && f.t - cam.rec.ev.t <= 3000) cam.rec.frames.push(f);
        const img = new Image();
        img.onload = () => { cam.img = img; f.img = img; cam.pending = f; draw(cam); kickDetect(); };
        img.src = m.img;
      }
    });
    conn.on('close', () => {
      if (cam && cam.conn === conn) cam.lastSeen = 0;
      const h = conn.hubId && linked[conn.hubId]; if (h && h.conn === conn) { h.conn = null; renderLinked(); }
    });
  }
  ticker.every(() => {
    const now = Date.now();
    for (const cam of cams.values()) {
      if (!cam.offline && now - cam.lastSeen > 6000) {
        cam.offline = true; cam.dets = []; cam.since = null; remember(cam);
        cam.tile.classList.add('offline'); cam.tile.classList.remove('alerting');
        updateInfo(cam); draw(cam);
        alertNow(`${cam.name} went offline`, null);
        $('hubStatus').textContent = `${[...cams.values()].filter((c) => !c.offline).length} camera(s) connected`;
      }
    }
  }, 1000);

  let idRetries = 0, idWait = false;
  function recoverHub() {
    holdAwake();
    if (!peer) return;
    if (peer.destroyed) { if (!idWait) openPeer(); return; }
    if (peer.disconnected) { try { peer.reconnect(); } catch {} return; }
    if (mainConn && mainConn.open && mainConn.pinged && Date.now() - lastMain > 8000) { try { mainConn.close(); } catch {} return; }   // main hub went silent
    if (mainCode && !mainConn && peer.open) connectMain();
  }
  ticker.every(recoverHub, 5000);
  for (const ev of ['online', 'focus', 'pageshow']) window.addEventListener(ev, recoverHub);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') recoverHub(); });
  // keep the hub's screen on so the tablet doesn't sleep
  let hubWake = null;
  async function holdAwake() {
    if (!store.get('hubAwake', true) || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try { if (hubWake && !hubWake.released) return; hubWake = await navigator.wakeLock.request('screen'); } catch {}
  }
  const showAwake = () => { $('awakeBtn').textContent = 'Keep screen on: ' + (store.get('hubAwake', true) ? 'on' : 'off'); $('awakeBtn').hidden = !('wakeLock' in navigator); };
  $('awakeBtn').onclick = () => { const v = !store.get('hubAwake', true); store.set('hubAwake', v); if (v) holdAwake(); else { try { hubWake && hubWake.release(); } catch {} } showAwake(); };
  showAwake(); holdAwake();
  watchSignal(() => peer,
    () => { $('hubStatus').textContent = 'Pairing service unreachable. Cameras already connected keep working.'; },
    () => { $('hubStatus').textContent = 'Pairing service back, reconnecting…'; try { peer.disconnect(); } catch {} });   // our 'disconnected' handler re-registers
  function openPeer() {
    $('hubCode').textContent = code; $('linkCodeShow').textContent = code;
    const url = baseUrl() + 'join=' + code;
    QRCode.toDataURL(url, { width: 240, margin: 1 }).then((src) => {
      const qr = $('hubQr'); qr.textContent = ''; const img = new Image(); img.src = src; img.alt = 'Scan to open camera mode'; qr.appendChild(img);
    }).catch(() => {});
    peer = new Peer(hubPeerId(code), peerOpts);
    peer.on('open', () => { idRetries = 0; connectMain(); store.set('hubCode', code); $('hubStatus').textContent = cams.size ? $('hubStatus').textContent : 'Ready. Waiting for cameras.'; });
    peer.on('connection', onConn);
    peer.on('disconnected', () => { $('hubStatus').textContent = 'Signal lost, reconnecting…'; setTimeout(() => { if (!peer.destroyed) peer.reconnect(); }, 2000); });
    peer.on('error', (e) => {
      if (e.type === 'peer-unavailable' && mainCode) { $('linkMsg').textContent = 'Main hub not found. Check the code and that the main hub page is open. Retrying…'; setLink('main hub not found', 'bad'); clearTimeout(linkTimer); linkTimer = setTimeout(connectMain, 5000); return; }
      if (e.type === 'unavailable-id') {
        // the pairing server may still hold our old registration for a few seconds: retry the same code before giving up on it
        peer.destroy(); idWait = true;
        if (idRetries++ < 30) setTimeout(() => { idWait = false; openPeer(); }, 2500);
        else { idRetries = 0; idWait = false; code = randCode(); openPeer(); }
        return;
      }
      $('hubStatus').textContent = 'Connection problem: ' + e.type;
    });
  }
  renderRules();
  renderEvents();
  renderNotif();
  renderDevices();
  renderLinked();
  openPeer();
}

/* --------------------------------------------------------------- CAMERA */
function startCamera() {
  show('cam');
  history.replaceState(null, '', baseUrl() + 'role=cam');
  updateParams = () => (running ? { role: 'cam', join: store.get('joinCode', ''), auto: '1' } : { role: 'cam' });
  const camId = store.get('camId', null) || ('cam-' + randCode(10)); store.set('camId', camId);
  $('joinCode').value = (qs.get('join') || store.get('joinCode', '')).toUpperCase();
  const defaultName = () => deviceLabel().split(' · ')[0];
  let facing = store.get('facing', 'environment'), batTimer;
  let stream, peer, conn, signalWatched = false, running = false, wakeLock = null, reconnectTimer, frameTimer, loopTimer, dogTimer, lastDial = 0, lastHub = 0;
  let fps = [2, 5, 10].includes(store.get('camFps', 5)) ? store.get('camFps', 5) : 5, fpsOut = 0, msOut = 0, frames = 0, fpsT = performance.now();
  const video = $('video');
  const hello = () => ({ type: 'hello', v: APP_VERSION, camId, name: defaultName(), dev: deviceLabel(), facing, fps, w: video.videoWidth, h: video.videoHeight });
  const msg = (t) => { $('camMsg').textContent = t; };

  async function openCamera() {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } } });
    video.srcObject = stream;
    await video.play().catch(() => {});
    await new Promise((r) => { if (video.videoWidth) r(); else video.onloadedmetadata = () => r(); });
  }

  $('startCam').onclick = async () => {
    const code = $('joinCode').value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) { msg('Enter the 6-character code shown on the hub.'); return; }
    store.set('joinCode', code);
    $('startCam').disabled = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the camera here. Open the page in Safari over https.');
      msg('Starting camera…');
      await openCamera();
      msg('');
      $('camSetup').hidden = true; $('camLive').hidden = false;
      running = true;
      keepAwake();
      connect(code);
      frameTimer = ticker.every(sendFrame, Math.round(1000 / fps));
      batTimer = ticker.every(sendStatus, 30000);
      dogTimer = ticker.every(recoverCam, 4000);
    } catch (e) {
      msg((e && e.name === 'NotAllowedError') ? 'Camera permission was refused. Allow camera access for this site in Settings > Safari > Camera.' : String(e.message || e));
      stop();
    } finally { $('startCam').disabled = false; }
  };

  function setConn(text, cls) { const p = $('camConn'); p.textContent = text; p.className = 'pill ' + (cls || ''); p.hidden = cls === 'ok'; }   // only shown when something needs attention
  function connect(code) {
    clearTimeout(reconnectTimer);
    if (!peer || peer.destroyed) {
      peer = new Peer(undefined, peerOpts);
      peer.on('open', () => dial(code));
      peer.on('disconnected', () => setTimeout(() => { if (running && peer && !peer.destroyed && peer.disconnected) peer.reconnect(); }, 2000));
      if (!signalWatched) { signalWatched = true; watchSignal(() => (running ? peer : null), () => setConn('Pairing service unreachable, retrying…', 'bad'), () => { try { peer.disconnect(); } catch {} }); }
      peer.on('error', (e) => {
        setConn(e.type === 'peer-unavailable' ? 'Hub not found, retrying…' : 'Retrying (' + e.type + ')…', 'bad');
        retry(code);
      });
    } else if (peer.open) dial(code);
  }
  function dial(code) {
    lastDial = Date.now();
    setConn('Connecting to hub…');
    const c = peer.connect(hubPeerId(code), { serialization: 'binary', reliable: true });
    c.on('open', () => {
      conn = c; lastHub = Date.now(); setConn('Connected to hub ' + code, 'ok');
      c.send(hello());
      sendFrame(); sendStatus();
    });
    c.on('data', (m) => {
      lastHub = Date.now();
      if (m && m.type === 'ping') { c.pinged = true; if (m.v && m.v !== APP_VERSION) checkUpdate(); return; }
      if (!m || m.type !== 'cmd') return;
      if (m.cmd === 'config') {
        if ([2, 5, 10].includes(+m.fps) && +m.fps !== fps) { fps = +m.fps; store.set('camFps', fps); if (running) { if (frameTimer) ticker.clear(frameTimer); frameTimer = ticker.every(sendFrame, Math.round(1000 / fps)); } }
        if ((m.facing === 'user' || m.facing === 'environment') && m.facing !== facing) switchCamera(m.facing);
      } else if (m.cmd === 'stop') { stop(); msg('This camera was removed from the hub.'); }
    });
    c.on('close', () => { if (conn === c) conn = null; setConn('Hub disconnected, retrying…', 'bad'); retry(code); });
    c.on('error', () => { if (conn === c) conn = null; retry(code); });
  }
  async function sendStatus() {
    if (!conn || !conn.open || !navigator.getBattery) return;
    try { const b = await navigator.getBattery(); conn.send({ type: 'status', bat: b.level * 100, chg: b.charging }); } catch {}
  }
  let flipping = false;
  async function switchCamera(target) {
    if (flipping || !running || target === facing) return;
    flipping = true;
    const prev = facing, oldStream = stream;
    facing = target;
    try {
      oldStream && oldStream.getTracks().forEach((t) => t.stop());
      await openCamera();
      store.set('facing', facing);
    } catch (e) {
      facing = prev;
      try { await openCamera(); } catch {}
      setConn('Could not switch camera', 'bad');
    } finally { flipping = false; if (conn && conn.open) conn.send(hello()); }
  }
  function retry(code) { if (!running) return; clearTimeout(reconnectTimer); reconnectTimer = setTimeout(() => connect(code), 3000); }

  function recoverCam() {
    if (!running) return;
    if (peer && !peer.destroyed && peer.disconnected) { try { peer.reconnect(); } catch {} return; }
    if (conn && conn.open && conn.pinged && Date.now() - lastHub > 7000) {   // hub went silent: drop the dead link and dial again
      const dead = conn; conn = null; setConn('Hub not answering, reconnecting…', 'bad'); try { dead.close(); } catch {} retry(store.get('joinCode', '')); return;
    }
    if ((!conn || !conn.open) && Date.now() - lastDial > 8000) connect(store.get('joinCode', ''));
  }
  for (const ev of ['online', 'pageshow', 'focus']) window.addEventListener(ev, () => { lastDial = 0; recoverCam(); });
  const snap = document.createElement('canvas');
  function sendFrame() {
    if (!conn || !conn.open || !video.videoWidth) return;
    if (conn.dataChannel && conn.dataChannel.bufferedAmount > 262144) return;
    snap.width = 480; snap.height = Math.round(480 * video.videoHeight / video.videoWidth);
    snap.getContext('2d').drawImage(video, 0, 0, snap.width, snap.height);
    conn.send({ type: 'frame', img: snap.toDataURL('image/jpeg', 0.6) });
  }
  async function keepAwake() {
    try { if ('wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); } } catch {}
  }
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || !running) return;
    keepAwake(); lastDial = 0; recoverCam();
    const track = stream && stream.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') { try { await openCamera(); } catch (e) { setConn('Camera stopped: ' + e.message, 'bad'); } }
  });
  function stop() {
    running = false; for (const t of [frameTimer, batTimer, loopTimer, dogTimer]) if (t) ticker.clear(t); clearTimeout(reconnectTimer);
    try { stream && stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { conn && conn.close(); } catch {}
    try { peer && peer.destroy(); } catch {}
    peer = null; conn = null;
    try { wakeLock && wakeLock.release(); } catch {}
    $('camLive').hidden = true; $('camSetup').hidden = false;
  }
  $('stopCam').onclick = stop;
  if (qs.get('auto') === '1' && /^[A-Z0-9]{6}$/.test($('joinCode').value)) setTimeout(() => $('startCam').click(), 300);   // restart after an automatic update
  $('dimBtn').onclick = () => { $('dim').hidden = false; };
  $('dim').onclick = () => { $('dim').hidden = true; };
}

/* ---------------------------------------------------------------- START */
// Self-update: browsers can keep serving an old copy of the app. Check for a newer one and reload into it.
let updateParams = () => ({}), updating = false;
async function checkUpdate() {
  if (updating) return;
  try {
    const r = await fetch('version.json?ts=' + Date.now(), { cache: 'no-store' }); if (!r.ok) return;
    const v = String((await r.json()).v || '');
    if (!v || v === APP_VERSION) return;
    const key = 'sparecam.triedUpdate.' + v;                  // reload once per new version, so a slow host can't cause a loop
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1'); updating = true;
    const p = new URLSearchParams(location.search);
    for (const [k, val] of Object.entries(updateParams())) p.set(k, val);
    p.set('v', v);
    location.replace(location.pathname + '?' + p.toString());
  } catch {}
}
ticker.every(checkUpdate, 60000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkUpdate(); });
setTimeout(checkUpdate, 3000);

$('pickHub').onclick = startHub;
$('pickCam').onclick = startCamera;
if (qs.get('join') || qs.get('role') === 'cam') startCamera();
else if (qs.get('role') === 'hub') startHub();
})();
