// 多人房間：用 PeerJS 讓瀏覽器直接連線，房主的瀏覽器當伺服器
//
// 流程：房主建立房間 → 拿到 5 碼房間碼 → 朋友輸入房間碼加入
// 每個人用自己的 Spotify 帳號在自己的電腦上播放，房主只負責同步「現在播哪首、第幾段」和分數。
import { PEER_SERVER } from './config.js';
import { STAGES } from './scoring.js';
import { sleep } from './util.js';
import { START_HP } from './view.js';

// v2：加入林俊傑。舊版網頁連不到新版的房間，免得收到不認得的歌
const PREFIX = 'jaychou-guess-v2-';
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const MAX_PLAYERS = 6;          // Spotify Personal App：擁有者 + 最多 5 位使用者
const CHILL_WINDOW = 8;               // 悠閒 PK：每段播完後的作答時間（秒）
const CHILL_REVEAL_MS = 9000;          // 悠閒 PK：揭曉答案停留時間
const MAX_POINTS = 3000 * 5 + 300;     // 一首歌理論上的最高分（防作弊用）

let peerLib = null;
function loadPeerJS() {
  if (peerLib) return peerLib;
  peerLib = new Promise((resolve, reject) => {
    if (window.Peer) return resolve(window.Peer);
    const s = document.createElement('script');
    s.src = 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js';
    s.onload = () => resolve(window.Peer);
    s.onerror = () => { peerLib = null; reject(new Error('無法載入多人連線元件（PeerJS）')); };
    document.head.appendChild(s);
  });
  return peerLib;
}

function makePeer(id) {
  return loadPeerJS().then(Peer => new Promise((resolve, reject) => {
    const peer = id ? new Peer(id, PEER_SERVER || {}) : new Peer(PEER_SERVER || {});
    const fail = e => reject(new Error(e && e.type === 'unavailable-id' ? 'ID_TAKEN' : ('連線伺服器失敗：' + (e && e.type || e))));
    peer.once('open', () => { peer.off('error', fail); resolve(peer); });
    peer.once('error', fail);
  }));
}

export class Party {
  constructor() {
    this.handlers = new Set();
    this.isHost = false;
    this.me = null;
    this.peer = null;
    this.conn = null;               // 隊員 → 房主的連線
    this.conns = new Map();         // 房主：id → 連線
    this.host = null;               // 房主邏輯（HostLogic）
    this.code = '';
  }

  on(fn) { this.handlers.add(fn); return () => this.handlers.delete(fn); }
  emit(msg) { for (const fn of [...this.handlers]) fn(msg); }

  async create(name) {
    for (let tries = 0; tries < 5; tries++) {
      const code = Array.from({ length: 5 }, () => CODE_CHARS[Math.random() * CODE_CHARS.length | 0]).join('');
      try {
        this.peer = await makePeer(PREFIX + code);
        this.code = code;
        break;
      } catch (e) {
        if (e.message !== 'ID_TAKEN') throw e;
      }
    }
    if (!this.peer) throw new Error('建立房間失敗，請再試一次');
    this.isHost = true;
    this.me = { id: 'host', name };
    this.host = new HostLogic(this);
    this.host.addPlayer('host', name);
    this.peer.on('connection', conn => {
      conn.on('open', () => {
        if (this.host.started) { conn.send({ t: 'reject', reason: '遊戲已經開始了' }); setTimeout(() => conn.close(), 300); return; }
        if (this.host.players.length >= MAX_PLAYERS) { conn.send({ t: 'reject', reason: `房間已滿（最多 ${MAX_PLAYERS} 人）` }); setTimeout(() => conn.close(), 300); return; }
        this.conns.set(conn.peer, conn);
      });
      conn.on('data', msg => this.host.handle(msg, conn.peer));
      conn.on('close', () => { this.conns.delete(conn.peer); this.host.removePlayer(conn.peer); });
      conn.on('error', () => {});
    });
    this.peer.on('disconnected', () => { try { this.peer.reconnect(); } catch {} });
    return this.code;
  }

  async join(code, name) {
    this.peer = await makePeer(null);
    this.code = code.toUpperCase();
    const conn = this.peer.connect(PREFIX + this.code, { reliable: true });
    this.conn = conn;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('找不到這個房間，請確認房間碼')), 9000);
      conn.on('open', () => { clearTimeout(timer); resolve(); });
      this.peer.on('error', e => { clearTimeout(timer); reject(new Error(e.type === 'peer-unavailable' ? '找不到這個房間，請確認房間碼' : '連線失敗：' + e.type)); });
    });
    this.me = { id: this.peer.id, name };
    conn.on('data', msg => this.emit(msg));
    conn.on('close', () => this.emit({ t: 'hostLeft' }));
    conn.send({ t: 'hello', name });
  }

  // 送給房主（房主自己就直接處理）
  send(msg) {
    if (this.isHost) this.host.handle(msg, 'host');
    else if (this.conn && this.conn.open) this.conn.send(msg);
  }

  // 房主：送給所有人（包括自己）
  broadcast(msg) {
    for (const c of this.conns.values()) if (c.open) c.send(msg);
    this.emit(msg);
  }

  leave() {
    try { if (this.peer) this.peer.destroy(); } catch {}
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

  removePlayer(id) {
    const p = this.get(id);
    if (!p) return;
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
      case 'hello': return this.addPlayer(from, msg.name);
      case 'loaded': if (this.song && msg.i === this.song.i) this.song.loaded.add(from); return;
      case 'pass':
        if (this.song && msg.i === this.song.i && msg.k === this.song.k && p) { this.song.passed.add(from); p.status = 'pass'; this.pushPlayers(); }
        return;
      case 'correct':
        if (this.song && msg.i === this.song.i && p && !this.song.correct[from]) {
          const pts = Math.max(0, Math.min(MAX_POINTS, Math.round(msg.points)));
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
    const amount = Math.max(0, Math.min(MAX_POINTS, Math.round(msg.amount)));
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
    const ranking = [...this.players].sort((a, b) => mode === 'battle'
      ? (b.hp - a.hp) || ((b.outAt || Infinity) - (a.outAt || Infinity)) || (b.score - a.score)
      : b.score - a.score);
    this.party.broadcast({ t: 'final', mode, ranking: ranking.map(p => ({ id: p.id, name: p.name, score: p.score, hp: p.hp, left: !!p.left })) });
  }
}
