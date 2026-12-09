// 入口：畫面切換、主選單、房間、結果、設定
import {
  ARTISTS, ARTIST, RELEASES, SONGS, SONG_BY_ID, GROUPS, setArtist,
  groupOf, maxPointsFor, fanLevel, FAN_LEVELS,
} from './scoring.js';
import {
  REDIRECT_URI, clientId, startLogin, handleRedirect, isLoggedIn, logout,
  setAuthLostHandler, hasWidevine, SpotifyAudio, DemoAudio,
} from './spotify.js';
import { CLIENT_ID } from './config.js';
import { Party, MAX_PLAYERS } from './party.js';
import { runSequential, runChill } from './game.js';
import { $, h, LS, fmt, shuffle, toast, coverUrl, confetti } from './util.js';

const DEMO = new URLSearchParams(location.search).has('demo');
const COUNTS = [5, 6, 7, 8, 9, 10];
let audio = null;
let party = null;

/* ---------------- 畫面切換 ---------------- */
const SCREENS = ['s-setup', 's-login', 's-connect', 's-menu', 's-lobby', 's-game', 's-results'];
function show(id) {
  for (const s of SCREENS) $(s).classList.toggle('active', s === id);
  document.body.dataset.screen = id;
  scrollTo(0, 0);
}

/* ---------------- 專輯封面牆（只放在兩側，封面保持原樣、不被任何東西蓋住） ---------------- */
function buildWall() {
  const wall = $('wall');
  wall.innerHTML = '';
  const W = innerWidth, H = innerHeight;
  const center = Math.min(620, W) + 64;
  const side = (W - center) / 2;
  if (side < 110) return;
  const gap = 14;
  const tile = Math.max(92, Math.min(150, (side - gap * 3) / 2));
  const cols = Math.max(1, Math.floor((side - gap) / (tile + gap)));
  const rows = Math.floor((H - gap) / (tile + gap));
  if (rows < 1) return;
  const covers = shuffle([...new Set(RELEASES.map(r => r.cover))]);
  let ci = 0;
  const colH = n => n * tile + (n - 1) * gap;
  for (const dir of [-1, 1]) {
    for (let c = 0; c < cols; c++) {
      const stagger = c % 2 === 1;
      const n = stagger ? rows - 1 : rows;
      if (n < 1) continue;
      const top = (H - colH(n)) / 2;
      const x = dir < 0 ? gap + c * (tile + gap) : W - gap - tile - c * (tile + gap);
      for (let r = 0; r < n; r++) {
        const img = h('img', { src: coverUrl(covers[ci++ % covers.length]), alt: '', loading: 'lazy' });
        img.style.cssText = `left:${x}px;top:${top + r * (tile + gap)}px;width:${tile}px;height:${tile}px`;
        wall.append(img);
      }
    }
  }
}
let wallTimer;
addEventListener('resize', () => { clearTimeout(wallTimer); wallTimer = setTimeout(buildWall, 200); });

/* ---------------- 選歌手（周杰倫 / 林俊傑） ---------------- */
// 存在 localStorage 的 key：周杰倫沿用原本的名字（舊紀錄不會不見），其他歌手加上後綴
const artistKey = base => (ARTIST.key === 'jay' ? base : `${base}_${ARTIST.key}`);

function artistButtons(el, current, onPick) {
  el.innerHTML = '';
  for (const a of Object.values(ARTISTS)) {
    el.append(h('button', { class: a.key === current ? 'on' : '', 'aria-pressed': String(a.key === current), onclick: () => onPick(a.key) }, a.name));
  }
}

// 切換歌手：換掉標題、封面牆、題庫、最高分
function applyArtist(key) {
  const changed = !ARTIST || ARTIST.key !== key;
  setArtist(key);
  document.querySelectorAll('.artist-name').forEach(e => { e.textContent = ARTIST.name; });
  document.title = ARTIST.name + '猜歌';
  artistButtons($('artistPick'), ARTIST.key, pickArtist);
  if (changed || !$('wall').childElementCount) buildWall();
  showBest();
}
function pickArtist(key) {
  LS.set('artist', key);
  applyArtist(key);
}

/* ---------------- 題庫設定 ---------------- */
const enabledGroups = () => LS.get(artistKey('groups'), GROUPS.map((_, i) => i));
function pool() {
  const on = enabledGroups().map(i => GROUPS[i]);
  const p = SONGS.filter(s => on.includes(groupOf(s)));
  return p.length >= 5 ? p : SONGS;
}
function pickSongs(n) { return shuffle(pool()).slice(0, n).map(s => s.id); }

function renderGroups() {
  const on = enabledGroups();
  $('groups').innerHTML = '';
  GROUPS.forEach((g, i) => {
    const cb = h('input', { type: 'checkbox', checked: on.includes(i) });
    cb.onchange = saveGroups;
    cb.dataset.i = i;
    $('groups').append(h('label', {}, cb, g));
  });
  $('poolCount').textContent = `題庫共 ${pool().length} 首（至少要 5 首）`;
}
function saveGroups() {
  LS.set(artistKey('groups'), [...$('groups').querySelectorAll('input:checked')].map(c => +c.dataset.i));
  $('poolCount').textContent = `題庫共 ${pool().length} 首（至少要 5 首）`;
}

/* ---------------- 數量選擇 ---------------- */
function segCtl(el, value, onPick) {
  el.innerHTML = '';
  for (const n of COUNTS) {
    el.append(h('button', { class: n === value ? 'on' : '', onclick: () => { onPick(n); segCtl(el, n, onPick); } }, n + ' 首'));
  }
}

/* ---------------- 主選單 ---------------- */
const myName = () => ($('nameInput').value.trim() || '玩家').slice(0, 12);

// 示範模式的分數另外存，不會蓋掉真正的紀錄；每個歌手各自一份
const bestKey = () => artistKey(DEMO ? 'demoBest' : 'best');
function showBest() {
  const n = LS.get('soloCount', 5);
  const bc = LS.get(bestKey(), {})[n];
  $('bestScore').textContent = bc ? `${n} 首最高分：${fmt(bc)}` : '';
}

function showMenu() {
  if (party) { party.leave(); party = null; }
  applyArtist(LS.get('artist', 'jay'));   // 從別人的房間回來，換回自己選的歌手
  show('s-menu');
  $('demoBadge').classList.toggle('hidden', !DEMO);
  $('nameInput').value = LS.get('name', '');
  segCtl($('soloCount'), LS.get('soloCount', 5), n => { LS.set('soloCount', n); showBest(); });
  showBest();
  const pending = LS.get('pendingJoin');
  if (pending) { $('codeInput').value = pending; LS.del('pendingJoin'); }
}

$('nameInput').addEventListener('change', () => LS.set('name', myName()));
$('soloBtn').onclick = () => {
  audio.activate();
  LS.set('name', myName());
  startSolo(LS.get('soloCount', 5));
};

function startSolo(n) {
  show('s-game');
  runSequential({ audio, songIds: pickSongs(n), mode: 'solo', onDone: r => showResults(r, () => startSolo(n)) });
}

/* ---------------- 房間 ---------------- */
$('createBtn').onclick = async () => {
  audio.activate();
  LS.set('name', myName());
  party = new Party();
  busy('createBtn', true);
  try {
    await party.create(myName());
  } catch (e) {
    toast(e.message, 'bad'); party.leave(); party = null; return;
  } finally { busy('createBtn', false); }
  party.host.settings.artist = ARTIST.key;   // 房間預設用房主在主選單選的歌手
  enterLobby();
};

$('joinBtn').onclick = joinRoom;
$('codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') joinRoom(); });
$('codeInput').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });

async function joinRoom() {
  const code = $('codeInput').value.trim().toUpperCase();
  if (code.length !== 5) { toast('房間碼是 5 個字', 'bad'); return; }
  audio.activate();
  LS.set('name', myName());
  party = new Party();
  busy('joinBtn', true);
  try {
    await party.join(code, myName());
  } catch (e) {
    toast(e.message, 'bad'); party.leave(); party = null; return;
  } finally { busy('joinBtn', false); }
  enterLobby();
}

// 連線要幾秒鐘：按鈕先顯示「連線中⋯」
function busy(id, on) {
  const b = $(id);
  if (on) { b.dataset.label = b.textContent; b.textContent = '連線中⋯'; }
  else if (b.dataset.label) b.textContent = b.dataset.label;
  b.disabled = on;
}

function enterLobby() {
  show('s-lobby');
  const isHost = party.isHost;
  $('roomCode').textContent = party.code;
  $('hostSettings').classList.toggle('hidden', !isHost);
  $('guestWait').classList.toggle('hidden', isHost);
  let lobby = party.lastLobby || { players: [], settings: { mode: 'chill', count: 5, artist: ARTIST.key } };

  const render = () => {
    const { players, settings } = lobby;
    applyArtist(settings.artist || 'jay');   // 大家跟著房主的歌手走（不會改掉自己存的選擇）
    if (isHost) artistButtons($('partyArtist'), settings.artist, k => party.host.setSettings({ artist: k }));
    $('playerCount').textContent = `${players.length} / ${MAX_PLAYERS}`;
    $('lobbyPlayers').innerHTML = '';
    players.forEach(p => $('lobbyPlayers').append(h('div', { class: 'lp' + (p.id === party.me.id ? ' me' : '') },
      h('span', { class: 'avatar' }, p.name.slice(0, 1)), h('span', {}, p.name), p.id === 'host' ? h('small', {}, '房主') : null)));
    document.querySelectorAll('.mode').forEach(b => b.classList.toggle('on', b.dataset.mode === settings.mode));
    if (isHost) segCtl($('partyCount'), settings.count, n => party.host.setSettings({ count: n }));
    $('countWrap').classList.toggle('hidden', settings.mode === 'battle');   // 對戰沒有歌數上限
    $('startBtn').disabled = players.length < 2;
    $('startBtn').textContent = players.length < 2 ? '等朋友加入⋯' : '開始遊戲';
    $('guestWaitText').textContent = `等房主開始⋯（${ARTIST.name}・${settings.mode === 'chill' ? `悠閒 PK・${settings.count} 首` : '對戰 PK・打到有人倒下'}）`;
  };

  party.handlers.clear();
  party.on(msg => {
    const scr = document.body.dataset.screen;
    if (msg.t === 'lobby') { lobby = msg; render(); if (scr === 's-results') show('s-lobby'); }
    if (msg.t === 'left' && scr === 's-lobby') toast(`${msg.name} 離開了`);
    if (msg.t === 'hostLeft' && scr !== 's-game') { toast('房主離開了', 'bad'); showMenu(); }
    if (msg.t === 'start') startParty(msg);
  });
  if (isHost) party.host.lobby();
  render();
}

document.querySelectorAll('.mode').forEach(b => b.onclick = () => party && party.isHost && party.host.setSettings({ mode: b.dataset.mode }));
$('startBtn').onclick = () => {
  if (!party || !party.isHost) return;
  audio.activate();
  const battle = party.host.settings.mode === 'battle';
  applyArtist(party.host.settings.artist);
  const ids = pickSongs(battle ? Infinity : party.host.settings.count);   // 對戰：整個題庫洗牌，一直出題
  party.host.start(ids);
};
$('leaveBtn').onclick = () => showMenu();
$('copyLink').onclick = async () => {
  const link = REDIRECT_URI + (DEMO ? '?demo' : '') + '#join=' + party.code;
  try { await navigator.clipboard.writeText(link); toast('已複製邀請連結', 'good'); }
  catch { toast(link); }
};

function startParty(msg) {
  applyArtist(msg.artist || 'jay');
  party.startPlayers = msg.players;
  show('s-game');
  const done = r => showResults(r);
  if (msg.mode === 'chill') runChill({ audio, songIds: msg.songs, party, onDone: done });
  else runSequential({ audio, songIds: msg.songs, mode: 'battle', party, onDone: done });
}

/* ---------------- 結果 ---------------- */
function showResults(r, again) {
  const R = $('s-results');
  R.innerHTML = '';
  show('s-results');

  const max = maxPointsFor(r.rows.map(x => x.id));
  const pctOf = v => (max ? v / max * 100 : 0).toFixed(1) + '%';

  if (r.final) {
    const meId = party && party.me.id;
    const battle = r.mode === 'battle';
    R.append(h('div', { class: 'card center' },
      h('div', { class: 'muted small' }, `${ARTIST.name}・${battle ? '對戰 PK 結果' : '悠閒 PK 結果'}`),
      h('h2', { class: 'winner' }, '🏆 ' + (r.final.ranking[0]?.name || '')),
      h('div', { class: 'podium' }, r.final.ranking.map((p, i) => h('div', { class: 'pod' + (p.id === meId ? ' me' : '') },
        h('span', { class: 'rk' }, ['🥇', '🥈', '🥉'][i] || (i + 1)),
        h('span', { class: 'nm' }, p.name + (p.left ? '（離開）' : '')),
        battle ? null : h('small', { class: 'muted' }, pctOf(p.score)),
        h('b', {}, battle ? (p.hp > 0 ? `HP ${fmt(p.hp)}` : '淘汰') : fmt(p.score)))))));
    if (!battle && r.rows.length) R.append(fanCard(r.total, max));
  } else if (r.mode === 'solo') {
    const n = r.rows.length;
    const best = LS.get(bestKey(), {});
    const isBest = r.total > (best[n] || 0) && n > 0;
    if (isBest) { best[n] = r.total; LS.set(bestKey(), best); }
    R.append(h('div', { class: 'card center' },
      h('div', { class: 'muted small' }, `${ARTIST.name}・${n} 首挑戰`),
      h('div', { class: 'final-score' }, fmt(r.total)),
      isBest ? h('div', { class: 'new-best' }, '新紀錄！') : h('div', { class: 'muted small' }, best[n] ? `最高分 ${fmt(best[n])}` : ''),
      h('div', { class: 'muted small' }, `答對 ${r.rows.filter(x => x.won).length} / ${n} 首`)));
    if (n) R.append(fanCard(r.total, max));
  }

  if (r.rows.length) {
    R.append(h('div', { class: 'card' }, h('h3', {}, '每首明細'),
      h('div', { class: 'rows' }, r.rows.map(x => {
        const s = SONG_BY_ID[x.id];
        return h('div', { class: 'res-row' + (x.won ? '' : ' miss') },
          h('img', { src: coverUrl(s.cover), alt: '' }),
          h('div', { class: 'rr-meta' }, h('b', {}, s.name), h('small', {}, x.won
            ? `${x.t.toFixed(2)} 秒 · ${fmt(x.base)} × ${x.mult.toFixed(1)}${x.bonus ? ' + 專輯 ' + x.bonus : ''}`
            : `沒猜到 · 冷門 ×${x.mult.toFixed(1)}`)),
          h('b', { class: 'rr-pts' }, x.points ? '+' + fmt(x.points) : '0'));
      }))));
  }

  const btns = h('div', { class: 'row-btns' });
  if (again) btns.append(h('button', { class: 'btn primary', onclick: again }, '再玩一次'));
  if (party && party.isHost && r.final) btns.append(h('button', { class: 'btn primary', onclick: () => { party.host.reset(); enterLobby(); } }, '再開一局'));
  btns.append(h('button', { class: 'btn ghost', onclick: showMenu }, '回主選單'));
  R.append(btns);
}

// 愛粉程度（周董愛粉程度 / JJ 愛粉程度）：你的分數 / 理論滿分 → 等級
function fanCard(score, max) {
  const ratio = max ? Math.min(1, score / max) : 0;
  const lv = fanLevel(score, max);
  const pctEl = h('b', {}, '0');
  const fill = h('i', { class: 'fan-fill' });
  const ticks = FAN_LEVELS.filter(l => l.min > 0).map(l =>
    h('span', { class: 'fan-tick', style: `left:${l.min * 100}%` }, h('small', {}, `前${l.top}%`)));
  const card = h('div', { class: 'card fan' + (lv.top <= 20 ? ' elite' : '') },
    h('div', { class: 'fan-label' }, ARTIST.fan),
    h('div', { class: 'fan-top' }, h('small', {}, '前'), h('b', {}, lv.top), h('small', {}, '%')),
    h('div', { class: 'fan-title' }, lv.title),
    h('div', { class: 'fan-nums' },
      h('div', {}, h('small', {}, '你的得分'), h('b', {}, fmt(score))),
      h('div', {}, h('small', {}, '理論滿分'), h('b', {}, fmt(max))),
      h('div', {}, h('small', {}, '得分率'), h('span', {}, pctEl, '%'))),
    h('div', { class: 'fan-meter' }, h('div', { class: 'fan-track' }, fill), ...ticks),
    h('div', { class: 'fan-ladder' }, FAN_LEVELS.map(l => h('div', { class: 'fan-step' + (l === lv ? ' on' : '') }, l.title))),
    h('div', { class: 'muted small center' }, '理論滿分 = 每首都在 0.1 秒答對、專輯也全對'),
  );
  // 進場動畫：進度條長出來、百分比往上跳
  requestAnimationFrame(() => requestAnimationFrame(() => { fill.style.width = ratio * 100 + '%'; }));
  const t0 = performance.now();
  const step = now => {
    const k = Math.min(1, (now - t0) / 1100);
    pctEl.textContent = (ratio * 100 * (1 - (1 - k) ** 3)).toFixed(1);
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  if (lv.top <= 20) setTimeout(() => confetti(lv.top <= 5 ? 160 : 90), 900);
  return card;
}

/* ---------------- 設定視窗 ---------------- */
$('settingsBtn').onclick = () => { renderGroups(); $('modal').classList.remove('hidden'); };
$('closeModal').onclick = () => $('modal').classList.add('hidden');
$('modal').onclick = e => { if (e.target.id === 'modal') $('modal').classList.add('hidden'); };
$('allGroups').onclick = () => { $('groups').querySelectorAll('input').forEach(c => c.checked = true); saveGroups(); };
$('noGroups').onclick = () => { $('groups').querySelectorAll('input').forEach(c => c.checked = false); saveGroups(); };
$('logoutBtn').onclick = () => { logout(); if (!CLIENT_ID) LS.del('client_id'); location.href = REDIRECT_URI; };

/* ---------------- 音量 ---------------- */
$('vol').value = LS.get('vol', 70);
$('vol').oninput = () => { LS.set('vol', +$('vol').value); if (audio) audio.setVolume($('vol').value / 100); };

/* ---------------- 快捷鍵：空白鍵 = 搶答 ---------------- */
addEventListener('keydown', e => {
  if (e.key !== ' ' || document.body.dataset.screen !== 's-game') return;
  if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
  const b = document.querySelector('.btn.buzz');
  if (b && !b.disabled && b.offsetParent) { e.preventDefault(); b.click(); }
});

/* ---------------- 啟動 ---------------- */
$('redirectShow').textContent = REDIRECT_URI;
$('saveClientBtn').onclick = () => {
  const id = $('clientIdInput').value.trim();
  if (!/^[0-9a-f]{32}$/i.test(id)) { $('setupErr').textContent = 'Client ID 應該是 32 個英數字。'; return; }
  LS.set('client_id', id);
  startLogin();
};
$('loginBtn').onclick = startLogin;
setAuthLostHandler(msg => { show('s-login'); $('loginErr').textContent = msg; });

(async function boot() {
  applyArtist(LS.get('artist', 'jay'));
  const m = location.hash.match(/join=([A-Z0-9]{5})/i);
  if (m) { LS.set('pendingJoin', m[1].toUpperCase()); history.replaceState(null, '', location.pathname + location.search); }

  if (DEMO) {
    audio = new DemoAudio();
    return showMenu();
  }
  if (!clientId()) return show('s-setup');
  try { await handleRedirect(); }
  catch (e) { show('s-login'); $('loginErr').textContent = e.message; return; }
  if (!isLoggedIn()) return show('s-login');

  show('s-connect');
  if (!(await hasWidevine())) {
    $('connectMsg').textContent = '';
    $('connectErr').innerHTML = `這個瀏覽器不支援 Spotify 播放（缺少 Widevine）。<br>請改用 Chrome、Edge 或 Firefox 打開<br><code>${REDIRECT_URI}</code>`;
    return;
  }
  audio = new SpotifyAudio();
  audio.onError = e => toast(e.message, 'bad');
  try {
    await audio.init();
  } catch (e) {
    $('connectMsg').textContent = '';
    $('connectErr').textContent = e.message;
    return;
  }
  showMenu();
})();
