// 多人房間：訊息經過免費的公用 MQTT 伺服器（WebSocket）轉送，房主的瀏覽器當裁判
//
// 流程：房主建立房間 → 拿到 5 碼房間碼 → 朋友輸入房間碼加入
// 每個人用自己的 Spotify 帳號在自己的電腦上播放，房主只負責同步「現在播哪首、第幾段」和分數。
//
// 以前用 PeerJS 讓瀏覽器直接連線（WebRTC），但 PeerJS 的中繼伺服器已經關了，
// 兩台不同的裝置常常互相連不到（同一台電腦開兩個分頁卻沒問題）。
// 改成經過伺服器轉送：只要連得上網路就連得到，不管對方在哪。
import { STAGES } from './scoring.js';
import { sleep } from './util.js';
import { START_HP } from './view.js';

// v3：改用 MQTT。舊版網頁（PeerJS）跟新版的房間互相找不到
const TOPIC = 'jaychou-guess/v3/';
// 房主會連上所有連得到的伺服器；隊員同時到每一台敲門，哪邊有房主回應就用哪邊
const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://test.mosquitto.org:8081'];
const MQTT_JS = [
  'https://unpkg.com/mqtt@5.17.0/dist/mqtt.min.js',
  'https://cdn.jsdelivr.net/npm/mqtt@5.17.0/dist/mqtt.min.js',
];
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MAX_PLAYERS = 6;          // Spotify Personal App：擁有者 + 最多 5 位使用者
const CHILL_WINDOW = 8;               // 悠閒 PK：每段播完後的作答時間（秒）
const CHILL_REVEAL_MS = 9000;          // 悠閒 PK：揭曉答案停留時間
const MAX_POINTS = 3000 * 5 + 300;     // 一首歌理論上的最高分（防作弊用）
const CONNECT_MS = 9000;               // 連一台伺服器最多等多久
const KNOCK_MS = 8000;                 // 敲門後等房主回應多久
const BEAT_MS = 3000;                  // 心跳：證明自己還在
const GRACE_MS = 9000;                 // 斷線後等多久才當作離開（網路閃一下會自己連回來）
const NO_NETWORK = '連不上多人連線伺服器，請檢查網路後再試一次';
const NOT_FOUND = '找不到這個房間：請確認房間碼，而且房主的網頁要開著';

let mqttLib = null;
function loadMqtt() {
  if (!mqttLib) {
    mqttLib = (async () => {
      for (const src of MQTT_JS) {
        if (window.mqtt) break;
        await new Promise(resolve => {
          const s = document.createElement('script');
          s.src = src; s.onload = resolve; s.onerror = resolve;
          document.head.appendChild(s);
        });
      }
      if (!window.mqtt) { mqttLib = null; throw new Error('無法載入多人連線元件，請檢查網路'); }
      return window.mqtt;
    })();
  }
  return mqttLib;
}

const rid = () => Math.random().toString(36).slice(2, 10);

function parse(payload) {
  try {
    const m = JSON.parse(new TextDecoder().decode(payload));
    return m && typeof m === 'object' && typeof m.t === 'string' ? m : null;
  } catch { return null; }
}

// 連上一台伺服器。will = 自己斷線時，伺服器代替自己發出的訊息
function connectBroker(mqtt, url, will) {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(url, {
      clientId: 'jg_' + rid() + rid(),
      keepalive: 30, connectTimeout: CONNECT_MS, reconnectPeriod: 2000, clean: true,
      will: { topic: will.topic, payload: JSON.stringify(will.msg), qos: 0, retain: false },
    });
    client.on('error', () => {});     // 連不上交給下面的逾時處理（沒人聽的 error 會直接丟例外）
    const timer = setTimeout(() => { client.end(true); reject(new Error('timeout')); }, CONNECT_MS);
    client.once('connect', () => { clearTimeout(timer); resolve(client); });
  });
}

export class Party {
  constructor() {
    this.handlers = new Set();
    this.isHost = false;
    this.me = null;
    this.clients = [];              // 房主：連上的伺服器（可能不只一台）
    this.active = null;             // 隊員：找到房主的那台伺服器
    this.host = null;               // 房主邏輯（HostLogic）
    this.code = '';
    this.lastLobby = null;          // 最近一次的房間狀態（剛進房間時用）
    this.goneTimers = new Map();    // 房主：斷線的隊員 → 計時器
    this.closed = false;
    this.onHide = () => this.leave();
    addEventListener('pagehide', this.onHide);   // 關掉網頁時馬上告訴大家
  }

  on(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn); }
  emit(msg) { for (const fn of [...this.handlers]) fn(msg); }

  topic(t) { return TOPIC + this.code + '/' + t; }
  pub(client, t, msg) {
    try { client.publish(this.topic(t), JSON.stringify(msg), { qos: 0 }, () => {}); } catch {}
  }

  // 收到要交給畫面的訊息
  receive(msg) {
    if (msg.t === 'lobby') this.lastLobby = msg;
    if (msg.t === 'hostLeft') { if (this.hostGone) return; this.hostGone = true; }
    this.emit(msg);
  }

  /* ---------- 房主 ---------- */
  async create(name) {
    const mqtt = await loadMqtt();
    this.code = Array.from({ length: 5 }, () => CODE_CHARS[Math.random() * CODE_CHARS.length | 0]).join('');
    this.isHost = true;
    this.me = { id: 'host', name };
    this.host = new HostLogic(this);
    this.host.addPlayer('host', name);
    // 同時連每一台伺服器，第一台準備好就可以開房間，其他台連上了也一起用
    await new Promise((resolve, reject) => {
      let failed = 0;
      const fail = () => { if (++failed === BROKERS.length) reject(new Error(NO_NETWORK)); };
      for (const url of BROKERS) {
        connectBroker(mqtt, url, { topic: this.topic('a'), msg: { t: 'hostGone' } }).then(client => {
          if (this.closed) { client.end(false); return fail(); }
          client.on('message', (topic, payload) => {
            const msg = parse(payload);
            if (msg && topic === this.topic('h') && !this.closed) this.fromGuest(client, msg);
          });
          client.on('connect', () => this.pub(client, 'a', { t: 'hostBack' }));   // 網路閃斷又連回來
          client.subscribe(this.topic('h'), err => {
            if (err) { client.end(true); return fail(); }
            this.clients.push(client);
            resolve();
          });
        }, fail);
      }
    });
    this.heartbeat();
    return this.code;
  }

  // 房主收到隊員送來的訊息
  fromGuest(client, msg) {
    const id = msg.f;
    if (typeof id !== 'string' || !/^g[a-z0-9]{1,16}$/.test(id)) return;
    const known = this.host.get(id);
    if (this.goneTimers.has(id)) { clearTimeout(this.goneTimers.get(id)); this.goneTimers.delete(id); }
    switch (msg.t) {
      case 'hello': {
        const reason = this.host.admit(id, msg.name);
        this.pub(client, 'p/' + id, reason ? { t: 'reject', reason } : { t: 'welcome' });
        return;
      }
      case 'gone':   // 隊員斷線（伺服器代發）：先等一下，可能馬上連回來
        if (known) this.goneTimers.set(id, setTimeout(() => { this.goneTimers.delete(id); this.host.removePlayer(id); }, GRACE_MS));
        return;
      case 'bye': if (known) this.host.removePlayer(id); return;
      case 'ping': return;
    }
    if (known) this.host.handle(msg, id);
  }

  /* ---------- 隊員 ---------- */
  async join(code, name) {
    const mqtt = await loadMqtt();
    this.code = code.toUpperCase();
    this.me = { id: 'g' + rid(), name };
    const will = { topic: this.topic('h'), msg: { t: 'gone', f: this.me.id } };
    const opened = [];
    let reached = false, reason = '';
    try {
      // 同時到每一台伺服器敲門，哪邊的房主先回應就用哪邊
      await new Promise((resolve, reject) => {
        let left = BROKERS.length;
        const lose = () => { if (--left === 0) reject(); };
        for (const url of BROKERS) {
          connectBroker(mqtt, url, will).then(client => {
            opened.push(client);
            if (this.closed || this.active) { client.end(false); return lose(); }
            reached = true;
            this.listenAsGuest(client);
            this.knock(client).then(r => {
              if (r === true) resolve();
              else { if (r) reason = r; lose(); }
            });
          }, lose);
        }
      });
    } catch {
      throw new Error(this.closed ? '已取消' : reason || (reached ? NOT_FOUND : NO_NETWORK));
    } finally {
      for (const c of opened) if (c !== this.active) c.end(false);
    }
    this.heartbeat();
  }

  // 敲門：送 hello 給房主，等回覆。true = 進來了；字串 = 被拒絕的理由；null = 沒人回應
  knock(client) {
    return new Promise(resolve => {
      const hello = () => this.pub(client, 'h', { t: 'hello', f: this.me.id, name: this.me.name });
      const again = setInterval(hello, 2500);     // 訊息偶爾會掉，沒回應就再敲一次
      const giveUp = setTimeout(() => done(null), KNOCK_MS);
      const done = r => {
        clearInterval(again); clearTimeout(giveUp);
        client.knocking = null;
        if (r === true) { if (this.active || this.closed) r = null; else this.active = client; }
        resolve(r);
      };
      client.knocking = done;
      client.subscribe([this.topic('a'), this.topic('p/' + this.me.id)], err => (err ? done(null) : hello()));
    });
  }

  listenAsGuest(client) {
    let hostTimer = null;
    client.on('message', (topic, payload) => {
      if (topic !== this.topic('a') && topic !== this.topic('p/' + this.me.id)) return;
      const msg = parse(payload);
      if (!msg || this.closed) return;
      if (client.knocking) {           // 還在敲門
        if (msg.t === 'welcome') client.knocking(true);
        else if (msg.t === 'reject') client.knocking(String(msg.reason || '無法加入房間'));
        else if (msg.t === 'lobby') this.lastLobby = msg;
        return;
      }
      if (client !== this.active) return;
      // 房主斷線：先等一下，房主可能只是網路閃一下
      if (msg.t === 'hostGone') {
        clearTimeout(hostTimer);
        hostTimer = setTimeout(() => this.receive({ t: 'hostLeft' }), GRACE_MS);
        return;
      }
      clearTimeout(hostTimer);
      if (msg.t === 'ping' || msg.t === 'hostBack' || msg.t === 'welcome') return;
      this.receive(msg);
    });
    // 自己網路閃斷又連回來：再跟房主打一次招呼
    client.on('connect', () => {
      if (client === this.active) this.pub(client, 'h', { t: 'hello', f: this.me.id, name: this.me.name });
    });
  }

  /* ---------- 共用 ---------- */
  heartbeat() {
    this.beat = setInterval(() => {
      if (this.isHost) for (const c of this.clients) this.pub(c, 'a', { t: 'ping' });
      else if (this.active) this.pub(this.active, 'h', { t: 'ping', f: this.me.id });
    }, BEAT_MS);
  }

  // 送給房主（房主自己就直接處理）
  send(msg) {
    if (this.isHost) this.host.handle(msg, 'host');
    else if (this.active && !this.closed) this.pub(this.active, 'h', { ...msg, f: this.me.id });
  }

  // 房主：送給所有人（包括自己）
  broadcast(msg) {
    if (this.closed) return;
    for (const c of this.clients) this.pub(c, 'a', msg);
    this.receive(msg);
  }

  leave() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.beat);
    removeEventListener('pagehide', this.onHide);
    for (const t of this.goneTimers.values()) clearTimeout(t);
    // 好好說再見再斷線：伺服器就不會再代發「斷線」
    if (this.isHost) for (const c of this.clients) { this.pub(c, 'a', { t: 'hostLeft' }); c.end(false); }
    else if (this.active) { this.pub(this.active, 'h', { t: 'bye', f: this.me.id }); this.active.end(false); }
    this.handlers.clear();
  }
}

/* ================= 房主邏輯 ================= */
class HostLogic {
  constructor(party) {
    this.party = party;
    this.players = [];          // { id, name, score, hp, status, out }
    this.settings = { mode: 'chill', count: 5, artist: 'jay' };
    this.started = false;
    this.song = null;           // 悠閒 PK：目前這首的狀態
  }

  get(id) { return this.players.find(p => p.id === id); }

  addPlayer(id, name) {
    if (this.get(id)) return;
    this.players.push({ id, name: String(name || '玩家').slice(0, 12), score: 0, hp: START_HP, status: '', out: false });
    this.lobby();
  }

  // 有人敲門：回傳 null = 可以進來，否則是拒絕的理由
  admit(id, name) {
    const p = this.get(id);
    if (p) {                    // 已經在房間裡（斷線重連，或是 hello 重送）
      if (p.left) { p.left = false; if (p.hp > 0 || this.settings.mode !== 'battle') p.status = ''; }
      if (this.started) this.pushPlayers(); else this.lobby();
      return null;
    }
    if (this.started) return '遊戲已經開始了';
    if (this.players.length >= MAX_PLAYERS) return `房間已滿（最多 ${MAX_PLAYERS} 人）`;
    this.addPlayer(id, name);
    return null;
  }

  removePlayer(id) {
    const p = this.get(id);
    if (!p || p.left) return;
    if (!this.started) this.players = this.players.filter(x => x.id !== id);
    else { p.left = true; p.status = 'out'; }
    this.party.broadcast({ t: 'left', name: p.name });
    if (this.started) { this.pushPlayers(); this.checkBattleEnd(); } else this.lobby();
  }

  lobby() {
    this.party.broadcast({ t: 'lobby', players: this.publicPlayers(), settings: this.settings });
  }

  setSettings(s) { this.settings = { ...this.settings, ...s }; this.lobby(); }

  // 再開一局：回到房間
  reset() {
    this.started = false; this.ended = false; this.song = null;
    this.players = this.players.filter(p => !p.left);
    for (const p of this.players) { p.score = 0; p.hp = START_HP; p.status = ''; }
    this.lobby();
  }

  publicPlayers() {
    return this.players.map(p => ({ id: p.id, name: p.name, score: p.score, hp: p.hp, status: p.status, left: !!p.left }));
  }
  pushPlayers(extra = {}) { this.party.broadcast({ t: 'players', players: this.publicPlayers(), ...extra }); }
  active() { return this.players.filter(p => !p.left); }

  handle(msg, from) {
    const p = this.get(from);
    switch (msg.t) {
      case 'loaded': if (this.song && msg.i === this.song.i) this.song.loaded.add(from); return;
      case 'pass':
        if (this.song && msg.i === this.song.i && msg.k === this.song.k && p) { this.song.passed.add(from); p.status = 'pass'; this.pushPlayers(); }
        return;
      case 'correct':
        if (this.song && msg.i === this.song.i && p && !this.song.correct[from]) {
          const pts = Math.max(0, Math.min(MAX_POINTS, Math.round(msg.points) || 0));
          this.song.correct[from] = { points: pts, t: msg.tSec };
          p.score += pts; p.status = 'correct';
          this.pushPlayers({ event: { name: p.name, kind: 'correct', t: msg.tSec } });
        }
        return;
      case 'bonus':
        if (p && msg.points > 0) { p.score += Math.min(300, msg.points); this.pushPlayers(); }
        return;
      case 'act': return this.battleAct(from, msg);
      case 'progress':                       // 對戰：玩家答完第 i 首（歌沒有上限，只用來顯示）
        if (p) { p.progress = msg.i; this.pushPlayers(); }
        return;
    }
  }

  // songIds：悠閒 PK 是這局的歌；對戰 PK 是整個題庫洗牌（輪完會再從頭）
  start(songIds) {
    this.started = true;
    this.songs = songIds;
    for (const p of this.players) { p.score = 0; p.hp = START_HP; p.status = ''; p.progress = -1; p.outAt = 0; }
    this.party.broadcast({ t: 'start', mode: this.settings.mode, artist: this.settings.artist, songs: songIds, players: this.publicPlayers() });
    if (this.settings.mode === 'chill') this.runChill();
  }

  /* ---------- 悠閒 PK：大家同時聽同一首、同一段 ---------- */
  async waitUntil(pred, ms) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { if (pred()) return true; await sleep(100); }
    return false;
  }

  async runChill() {
    for (let i = 0; i < this.songs.length; i++) {
      this.song = { i, k: -1, loaded: new Set(), passed: new Set(), correct: {} };
      for (const p of this.players) p.status = 'thinking';
      this.party.broadcast({ t: 'load', i });
      this.pushPlayers();
      await this.waitUntil(() => this.active().every(p => this.song.loaded.has(p.id)), 15000);
      for (let k = 0; k < STAGES.length; k++) {
        this.song.k = k;
        this.song.passed = new Set();
        for (const p of this.active()) if (!this.song.correct[p.id]) p.status = 'thinking';
        this.pushPlayers();
        this.party.broadcast({ t: 'stage', i, k, window: CHILL_WINDOW, countdown: k === 0 ? 3 : 0 });
        const clip = (STAGES[k] - (k ? STAGES[k - 1] : 0)) * 1000 + (k === 0 ? 2100 : 0);
        const stillGuessing = () => this.active().filter(p => !this.song.correct[p.id]);
        await this.waitUntil(() => stillGuessing().every(p => this.song.passed.has(p.id)), clip + CHILL_WINDOW * 1000 + 1500);
        if (!stillGuessing().length) break;
      }
      this.party.broadcast({ t: 'reveal', i, results: this.song.correct });
      await sleep(CHILL_REVEAL_MS);
    }
    this.finish();
  }

  /* ---------- 對戰 PK：各自作答，分數拿來攻擊或回血 ---------- */
  battleAct(from, msg) {
    const p = this.get(from);
    if (!p || p.hp <= 0 || p.left) return;
    const amount = Math.max(0, Math.min(MAX_POINTS, Math.round(msg.amount) || 0));
    let log;
    if (msg.kind === 'attack') {
      const target = this.get(msg.target);
      if (!target || target.hp <= 0 || target.id === from) return;
      target.hp = Math.max(0, target.hp - amount);
      if (target.hp === 0) { target.status = 'out'; target.outAt = Date.now(); }
      log = { from: p.name, fromId: from, to: target.name, toId: target.id, kind: 'attack', amount, ko: target.hp === 0 };
    } else {
      const before = p.hp;
      p.hp = Math.min(START_HP, p.hp + amount);
      log = { from: p.name, fromId: from, kind: 'heal', amount: p.hp - before };
    }
    p.score += amount;
    this.pushPlayers({ log });
    this.checkBattleEnd();
  }

  // 對戰沒有歌數上限：只剩一個人（或沒人）還站著就結束，包括其他人都離開的情況
  checkBattleEnd() {
    if (!this.started || this.settings.mode !== 'battle' || this.ended) return;
    const alive = this.active().filter(p => p.hp > 0);
    if (alive.length <= 1) this.finish();
  }

  finish() {
    if (this.ended) return;
    this.ended = true;
    const mode = this.settings.mode;
    // 中途離開的人排在留下來的人後面（不然離開時血還是滿的，會變第一名）
    const ranking = [...this.players].sort((a, b) => (!!a.left - !!b.left) || (mode === 'battle'
      ? (b.hp - a.hp) || ((b.outAt || Infinity) - (a.outAt || Infinity)) || (b.score - a.score)
      : b.score - a.score));
    this.party.broadcast({ t: 'final', mode, ranking: ranking.map(p => ({ id: p.id, name: p.name, score: p.score, hp: p.hp, left: !!p.left })) });
  }
}
