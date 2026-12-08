// 教材棚アプリ本体
(() => {
'use strict';
const CONTENT_CACHE = 'content-v1';       // sw.js と同じ名前
const LS_STATE = 'kyozai.state.v1';       // 端末に保存した教材の記録 {id: {rev, files: {path: hash}}}
const LS_CATALOG = 'kyozai.catalog.v1';   // 最後に読んだ目録
const LS_PREF = 'kyozai.pref.v1';
const PARALLEL = 4;
const NEW_DAYS = 14;

const $ = (id) => document.getElementById(id);
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (_) { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

let catalog = load(LS_CATALOG, null);
let state = load(LS_STATE, {});
let pref = Object.assign({ autoDl: true, cat: 'all', lastCheck: 0 }, load(LS_PREF, {}));
let online = navigator.onLine;
let busy = false;
const progress = {};                      // id -> {done, total}
const queue = [];                         // ダウンロード待ちの id

const mb = (n) => n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const md = (iso) => { const [, m, d] = (iso || '').split('-'); return m ? `${+m}/${+d}` : ''; };
const statusOf = (it) => {
  const s = state[it.id];
  if (!s) return 'none';
  return s.rev === it.rev ? 'ok' : 'stale';
};
const isNew = (it) => it.added && (Date.now() - new Date(it.added + 'T00:00:00+09:00')) < NEW_DAYS * 864e5;

// ---------- Service Worker ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
}

// ---------- 目録 ----------
async function fetchCatalog() {
  const r = await fetch('catalog.json?dl=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('catalog ' + r.status);
  return r.json();
}

async function checkUpdates(manual) {
  if (busy) return;
  setMsg('新しい教材がないか確認しています…');
  try {
    catalog = await fetchCatalog();
    save(LS_CATALOG, catalog);
    setOnline(true);
    pref.lastCheck = Date.now(); save(LS_PREF, pref);
    // 目録から消えた教材は端末からも消す
    const ids = new Set(catalog.items.map((i) => i.id));
    for (const id of Object.keys(state)) if (!ids.has(id)) await removeItem(id, true);
    render(); route();
    // 保存済みで変わった物はいつも更新。まだの物は「自動」がオンで大きくない物だけ
    for (const it of catalog.items) {
      const st = statusOf(it);
      if (st === 'stale' || (st === 'none' && pref.autoDl && !it.big)) enqueue(it.id);
    }
    if (!queue.length) setMsg(summary());
    runQueue();
  } catch (e) {
    setOnline(false);
    if (!catalog) setMsg('目録を読めませんでした。一度ネットにつないで開いてください。', true);
    else setMsg('オフラインです。保存済みの教材は開けます。' + summary());
    render(); route();
  }
}

function summary() {
  if (!catalog) return '';
  const all = catalog.items.length;
  const ok = catalog.items.filter((i) => statusOf(i) === 'ok').length;
  const when = pref.lastCheck ? new Date(pref.lastCheck) : null;
  const t = when ? `（${when.getMonth() + 1}/${when.getDate()} ${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')} 確認）` : '';
  return ok === all ? `すべて保存済み：${all}件 ${t}` : `保存済み ${ok} / ${all}件 ${t}`;
}

// ---------- ダウンロード ----------
function enqueue(id) {
  if (!queue.includes(id)) queue.push(id);
}

async function runQueue() {
  if (busy) return;
  busy = true; $('syncBtn').disabled = true;
  let failed = 0;
  try {
    while (queue.length) {
      const it = catalog.items.find((i) => i.id === queue[0]);
      if (it) {
        try { await download(it); } catch (e) { failed++; console.warn(e); }
      }
      queue.shift();
      delete progress[it && it.id];
      render();
    }
  } finally {
    busy = false; $('syncBtn').disabled = false;
    $('syncBar').hidden = true;
    setMsg(failed ? `${failed}件ダウンロードできませんでした。ネットを確認して「更新する」を押してください。` : summary(), !!failed);
    showStorage();
  }
}

async function download(it) {
  const cache = await caches.open(CONTENT_CACHE);
  const prev = (state[it.id] && state[it.id].files) || {};
  const todo = [];
  for (const f of it.files) {
    if (prev[f.p] === f.h && await cache.match(f.p)) continue;
    todo.push(f);
  }
  const total = todo.reduce((n, f) => n + f.s, 0) || 1;
  let done = 0, i = 0;
  progress[it.id] = { done: 0, total };
  const label = `「${it.title}」をダウンロード中`;
  const tick = () => {
    progress[it.id].done = done;
    const pct = Math.round(done / total * 100);
    setMsg(`${label}… ${pct}%` + (queue.length > 1 ? `（あと${queue.length - 1}件）` : ''));
    $('syncBar').hidden = false; $('syncBar').firstChild.style.width = pct + '%';
    const p = document.querySelector(`[data-prog="${CSS.escape(it.id)}"] i`); if (p) p.style.width = pct + '%';
  };
  tick();
  const worker = async () => {
    while (i < todo.length) {
      const f = todo[i++];
      let r, tries = 0;
      for (;;) {
        try { r = await fetch(f.p + '?dl=' + f.h, { cache: 'no-store' }); if (r.ok) break; throw new Error(r.status); }
        catch (e) { if (++tries >= 3) throw new Error(f.p + ': ' + e.message); await new Promise((ok) => setTimeout(ok, 800 * tries)); }
      }
      await cache.put(f.p, r);
      done += f.s; tick();
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  // 外部ファイル（フォントなど）は取れたら保存（SW の RUNTIME キャッシュに入る）
  await Promise.all((it.external || []).map((u) => fetch(u, { mode: 'no-cors' }).catch(() => {})));
  // 前の版にあって今はないファイルを消す
  const now = new Set(it.files.map((f) => f.p));
  for (const p of Object.keys(prev)) if (!now.has(p)) await cache.delete(p);
  state[it.id] = { rev: it.rev, files: Object.fromEntries(it.files.map((f) => [f.p, f.h])) };
  save(LS_STATE, state);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}

async function removeItem(id, quiet) {
  const s = state[id]; if (!s) return;
  const cache = await caches.open(CONTENT_CACHE);
  for (const p of Object.keys(s.files || {})) await cache.delete(p);
  delete state[id]; save(LS_STATE, state);
  if (!quiet) { render(); setMsg(summary()); showStorage(); }
}

// ---------- 画面 ----------
function setMsg(t, err) { const m = $('syncMsg'); m.textContent = t; m.className = 'sync-msg' + (err ? ' err' : ''); }
function setOnline(v) {
  online = v;
  const n = $('net'); n.textContent = v ? 'オンライン' : 'オフライン'; n.className = 'net' + (v ? '' : ' off');
}

function render() {
  if (!catalog) { $('list').innerHTML = '<p class="empty">まだ教材の目録がありません。ネットにつないで開いてください。</p>'; return; }
  document.title = catalog.appTitle; $('appTitle').textContent = catalog.appTitle;
  const q = $('q').value.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const match = (it) => words.every((w) => (it.title + ' ' + (it.desc || '')).toLowerCase().includes(w));
  const count = (id) => catalog.items.filter((i) => i.category === id).length;
  const cats = catalog.categories.filter((c) => c.always || count(c.id));
  if (pref.cat !== 'all' && !cats.some((c) => c.id === pref.cat)) pref.cat = 'all';

  // 分類のボタン
  const nav = $('cats'); nav.textContent = '';
  const catBtn = (id, label, n) => {
    const b = document.createElement('button'); b.className = 'cat'; b.setAttribute('aria-pressed', pref.cat === id);
    b.textContent = label; const s = document.createElement('small'); s.textContent = n; b.appendChild(s);
    b.onclick = () => { pref.cat = id; save(LS_PREF, pref); render(); };
    nav.appendChild(b);
  };
  catBtn('all', '🏠 はじめ', catalog.items.length);
  for (const c of cats) catBtn(c.id, (c.icon ? c.icon + ' ' : '') + c.title, count(c.id));

  // 教材の一覧
  const list = $('list'); list.textContent = '';
  // はじめの画面：分類の大きなボタン
  if (pref.cat === 'all' && !words.length) {
    const tiles = document.createElement('div'); tiles.className = 'tiles';
    for (const c of cats) {
      const b = document.createElement('button'); b.className = 'tile';
      const i = document.createElement('span'); i.className = 'ti'; i.textContent = c.icon || '📁';
      const t = document.createElement('span'); t.className = 'tt'; t.textContent = c.title;
      const n = document.createElement('span'); n.className = 'tn'; n.textContent = count(c.id) ? count(c.id) + '件' : 'じゅんび中';
      b.append(i, t, n);
      b.onclick = () => { pref.cat = c.id; save(LS_PREF, pref); render(); scrollTo(0, 0); };
      tiles.appendChild(b);
    }
    list.appendChild(tiles);
    return;
  }
  let shown = 0;
  for (const c of cats) {
    if (pref.cat !== 'all' && pref.cat !== c.id) continue;
    const items = catalog.items.filter((i) => i.category === c.id && match(i));
    if (!items.length) continue;
    shown += items.length;
    const sec = document.createElement('section'); sec.className = 'sec';
    const h = document.createElement('h2'); h.textContent = (c.icon ? c.icon + ' ' : '') + c.title;
    const hs = document.createElement('small'); hs.textContent = items.length + '件'; h.appendChild(hs);
    const grid = document.createElement('div'); grid.className = 'grid';
    for (const it of items) grid.appendChild(card(it));
    sec.append(h, grid); list.appendChild(sec);
  }
  if (!shown) list.innerHTML = words.length ? '<p class="empty">見つかりませんでした。</p>' : '<p class="empty">この分類の教材は、まだありません。</p>';
}

function card(it) {
  const st = statusOf(it);
  const el = document.createElement('div'); el.className = 'card';
  const canOpen = st !== 'none' || online;
  if (!canOpen) el.classList.add('off');
  if (isNew(it)) { const n = document.createElement('span'); n.className = 'badge new'; n.textContent = 'NEW'; el.appendChild(n); }

  const open = document.createElement('button'); open.className = 'open';
  const t = document.createElement('span'); t.className = 't'; t.textContent = it.title;
  const d = document.createElement('span'); d.className = 'd';
  d.textContent = [it.desc, mb(it.size), it.updated ? md(it.updated) + ' 更新' : ''].filter(Boolean).join('　');
  open.append(t, d);
  open.onclick = () => {
    if (!canOpen) { setMsg('この教材はまだ保存されていません。ネットにつないでダウンロードしてください。', true); return; }
    openedHere = true; location.hash = '#/' + encodeURIComponent(it.id);
  };
  el.appendChild(open);

  const row = document.createElement('div'); row.className = 'row';
  const b = document.createElement('span'); b.className = 'badge';
  const inQ = queue.includes(it.id);
  if (inQ) { b.classList.add('up'); b.textContent = progress[it.id] ? 'ダウンロード中' : '待っています'; }
  else if (st === 'ok') { b.classList.add('ok'); b.textContent = '✓ 保存済み'; }
  else if (st === 'stale') { b.classList.add('up'); b.textContent = '更新あり'; }
  else { b.classList.add('no'); b.textContent = it.big ? '未保存（大きい）' : '未保存'; }
  row.appendChild(b);

  if (!inQ && st !== 'ok' && online) {
    const g = document.createElement('button'); g.className = 'mini go';
    g.textContent = st === 'stale' ? '更新' : '↓ 保存';
    g.onclick = () => { enqueue(it.id); render(); runQueue(); };
    row.appendChild(g);
  } else if (!inQ && st === 'ok' && it.big) {
    const x = document.createElement('button'); x.className = 'mini del'; x.textContent = '端末から消す';
    x.onclick = () => { if (confirm(`「${it.title}」をこの端末から消しますか？（ネットにつなげば、また保存できます）`)) removeItem(it.id); };
    row.appendChild(x);
  }
  el.appendChild(row);
  if (inQ) {
    const p = document.createElement('div'); p.className = 'prog'; p.dataset.prog = it.id;
    const i = document.createElement('i'); const pr = progress[it.id];
    i.style.width = pr ? Math.round(pr.done / pr.total * 100) + '%' : '0'; p.appendChild(i); el.appendChild(p);
  }
  return el;
}

async function showStorage() {
  if (!navigator.storage || !navigator.storage.estimate) return;
  try {
    const e = await navigator.storage.estimate();
    const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    $('storage').textContent = `この端末に保存している量：${mb(e.usage || 0)}` + (e.quota ? `（使える量 約${mb(e.quota)}）` : '') + (persisted ? '・消えにくい設定 ✓' : '');
  } catch (_) {}
}

// ---------- 教材を開く ----------
function route() {
  const m = location.hash.match(/^#\/(.+)$/);
  const it = m && catalog && catalog.items.find((i) => i.id === decodeURIComponent(m[1]));
  const root = document.documentElement;
  if (it) {
    $('vTitle').textContent = it.title;
    if (frameId !== it.id) loadFrame(it.entry, it.id);
    // 一覧は消さずに教材の下に残す（消すと高さが0になり、もどった時に一番上へ飛んだり、描画が乱れたりする）
    if (!root.classList.contains('viewing')) homeY = scrollY;
    root.classList.add('viewing'); $('home').setAttribute('aria-hidden', 'true'); $('home').inert = true;
    $('viewer').hidden = false;
  } else {
    const wasViewing = root.classList.contains('viewing');
    $('viewer').hidden = true;
    root.classList.remove('viewing'); $('home').removeAttribute('aria-hidden'); $('home').inert = false;
    if (frameId) loadFrame(null, '');
    if (wasViewing) {
      // 開いた所にもどす（iPhone で画面がまっ黒に残らないよう、描画が落ち着いてからもう一度）
      const y = homeY; scrollTo(0, y);
      requestAnimationFrame(() => { scrollTo(0, y); setTimeout(() => scrollTo(0, y), 60); });
    }
  }
}
let homeY = 0;
// iframe は毎回作りなおす（iframe の中の移動が「もどる」の履歴に入らないように）
let frameId = '';
function loadFrame(src, id) {
  const old = $('frame');
  const f = document.createElement('iframe');
  f.id = 'frame'; f.title = '教材';
  f.setAttribute('allow', 'fullscreen; autoplay; clipboard-write; web-share');
  if (src) f.src = src;
  old.replaceWith(f);
  frameId = id;
}
$('vBack').onclick = () => { if (openedHere) { openedHere = false; history.back(); } else history.replaceState(null, '', location.pathname + location.search); route(); };
$('vReload').onclick = () => { const it = catalog && catalog.items.find((i) => i.id === frameId); if (it) loadFrame(it.entry, it.id); };
let openedHere = false; // ホームのカードから開いた時だけ history.back() でもどる
window.addEventListener('hashchange', route);

// ---------- ホーム画面に追加の案内 ----------
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (!standalone && ios) {
  $('install').hidden = false;
  $('install').textContent = '📲 Safari の共有ボタン（□↑）→「ホーム画面に追加」で、アプリとして使えます。';
}
let deferred = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); deferred = e;
  const box = $('install'); box.hidden = false; box.textContent = '';
  const s = document.createElement('span'); s.textContent = '📲 この教材棚をアプリとして入れられます。';
  const b = document.createElement('button'); b.className = 'btn'; b.textContent = 'アプリとして入れる';
  b.onclick = async () => { deferred.prompt(); await deferred.userChoice.catch(() => {}); deferred = null; box.hidden = true; };
  box.append(s, b);
});

// ---------- ボタンなど ----------
$('syncBtn').onclick = () => checkUpdates(true);
$('q').addEventListener('input', render);
$('autoDl').checked = pref.autoDl;
$('autoDl').onchange = (e) => { pref.autoDl = e.target.checked; save(LS_PREF, pref); if (pref.autoDl) checkUpdates(); };
$('dlAll').onclick = () => {
  if (!catalog) return;
  const todo = catalog.items.filter((i) => statusOf(i) !== 'ok');
  if (!todo.length) { setMsg(summary()); return; }
  const size = todo.reduce((n, i) => n + i.size, 0);
  if (!confirm(`${todo.length}件（約${mb(size)}）をダウンロードします。Wi-Fi の時がおすすめです。よろしいですか？`)) return;
  todo.forEach((i) => enqueue(i.id)); render(); runQueue();
};
window.addEventListener('online', () => { setOnline(true); checkUpdates(); });
window.addEventListener('offline', () => { setOnline(false); render(); setMsg('オフラインです。' + summary()); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && navigator.onLine && Date.now() - pref.lastCheck > 10 * 60e3) checkUpdates();
});

// ---------- はじめに ----------
setOnline(navigator.onLine);
render(); route(); showStorage();
if (catalog) setMsg(summary());
checkUpdates();
})();
