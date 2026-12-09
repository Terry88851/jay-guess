// Spotify 登入（Authorization Code + PKCE）、Web API 呼叫、以及播放器
import { CLIENT_ID } from './config.js';
import { LS, sleep } from './util.js';

// 只要求必要的權限：Web Playback SDK 需要前三個，開始播放需要 user-modify-playback-state
const SCOPES = 'streaming user-read-email user-read-private user-modify-playback-state';
export const REDIRECT_URI = location.origin + location.pathname;

export const clientId = () => CLIENT_ID || LS.get('client_id');

/* ---------------- 登入 ---------------- */
function b64url(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function startLogin() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  LS.set('verifier', verifier);
  const p = new URLSearchParams({
    response_type: 'code', client_id: clientId(), scope: SCOPES,
    code_challenge_method: 'S256', code_challenge: challenge, redirect_uri: REDIRECT_URI,
  });
  location.href = 'https://accounts.spotify.com/authorize?' + p;
}

async function tokenRequest(params) {
  const r = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId(), ...params }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error_description || j.error || ('HTTP ' + r.status));
  LS.set('token', {
    access: j.access_token, refresh: j.refresh_token || (LS.get('token') || {}).refresh,
    expires: Date.now() + (j.expires_in - 60) * 1000,
  });
}

// 登入回來時（網址有 ?code=）換成 token
export async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (q.get('error')) {
    history.replaceState(null, '', REDIRECT_URI);
    throw new Error('Spotify 登入被拒絕：' + q.get('error'));
  }
  if (!q.get('code')) return;
  history.replaceState(null, '', REDIRECT_URI + location.hash);
  await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT_URI, code_verifier: LS.get('verifier') });
}

export const isLoggedIn = () => !!LS.get('token');
export function logout() { LS.del('token'); }

let onAuthLost = () => {};
export function setAuthLostHandler(fn) { onAuthLost = fn; }

export async function getToken() {
  const t = LS.get('token');
  if (!t) throw new Error('尚未登入');
  if (Date.now() < t.expires) return t.access;
  try {
    await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh });
  } catch (e) {
    logout();
    onAuthLost('登入已過期（更新失敗），請再登入一次。');
    throw e;
  }
  return LS.get('token').access;
}

/* ---------------- Web API ---------------- */
let quotaExceeded = false;
export async function api(method, path, body, retries = 3) {
  if (quotaExceeded) throw new Error('Spotify 請求額度已用完，請稍後再玩。');
  const r = await fetch('https://api.spotify.com/v1' + path, {
    method, headers: { Authorization: 'Bearer ' + await getToken(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.ok) return r.status === 204 ? null : r.json().catch(() => null);
  let err = {};
  try { err = (await r.json()).error || {}; } catch {}
  const detail = err.message ? `（${err.message}）` : '';
  switch (r.status) {
    case 401:
      logout(); onAuthLost('登入已過期，請再登入一次。');
      throw new Error('登入已過期' + detail);
    case 403:
      throw new Error('Spotify 拒絕了這個請求' + detail + '。可能原因：帳號不是 Premium（播放需要 Premium）、'
        + '這個帳號沒有加進 App 的 User Management 名單，或缺少權限。');
    case 404:
      throw new Error('找不到播放裝置' + detail + '，請重新整理頁面。');
    case 429:
      if (err.reason === 'QUOTA_EXCEEDED') { quotaExceeded = true; throw new Error('Spotify 請求額度已用完' + detail + '，請稍後再玩。'); }
      if (retries > 0) {
        await sleep((parseInt(r.headers.get('Retry-After'), 10) || 1) * 1000);
        return api(method, path, body, retries - 1);
      }
      throw new Error('請求太頻繁' + detail + '，請稍等一下再試。');
    default:
      if (r.status >= 500) throw new Error(`Spotify 伺服器暫時有問題（HTTP ${r.status}）${detail}，請稍後再試。`);
      throw new Error('HTTP ' + r.status + detail);
  }
}

// Spotify 網頁播放需要 Widevine（DRM）；部分內嵌瀏覽器沒有
export async function hasWidevine() {
  if (!navigator.requestMediaKeySystemAccess) return false;
  try {
    await navigator.requestMediaKeySystemAccess('com.widevine.alpha',
      [{ initDataTypes: ['cenc'], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }]);
    return true;
  } catch { return false; }
}

/* ---------------- 播放器 ----------------
 * 共同介面（SpotifyAudio 與 DemoAudio 都一樣）：
 *   load(id)            靜音載入歌曲並停在 0:00
 *   play(from, to)      從 from 秒播到 to 秒；若正在播，只把結束點延長到 to（不中斷）
 *   stop()              立刻停止
 *   full()              從頭播整首
 *   pos                 目前位置（秒）
 *   playing             是否正在發出聲音
 *   onTick(pos)         播放中每 ~15ms 呼叫一次
 */
class BaseAudio {
  constructor() {
    this.seq = 0; this.mode = 'idle'; this.playing = false; this.stoppedAt = 0;
    this.anchor = { pos: 0, t: 0 }; this.endAt = 0; this.current = null;
    this.trackId = null; this.vol = (LS.get('vol', 70)) / 100; this.onTick = null; this.onError = null;
  }
  get pos() { return this.playing ? this.anchor.pos + (performance.now() - this.anchor.t) / 1000 : this.stoppedAt; }
  setVolume(v) { this.vol = v; }

  play(from, to) {
    if (this.mode === 'clip' && this.playing) {          // 正在播：延長就好，不重來
      this.endAt = Math.max(this.endAt, to);
      return this.current;
    }
    const my = ++this.seq;
    this.endAt = to;
    this.current = (async () => {
      try {
        await this.ensure();
        if (my !== this.seq) return 'cancel';
        this.mode = 'clip';
        const startPos = await this.startAt(from, my);
        if (my !== this.seq) return 'cancel';
        this.anchor = { pos: startPos, t: performance.now() };
        this.playing = true;
        while (my === this.seq) {
          const p = this.pos;
          if (this.onTick) this.onTick(Math.min(p, this.endAt));
          if (p >= this.endAt) break;
          await sleep(Math.max(1, Math.min(15, (this.endAt - p) * 1000)));
        }
        if (my !== this.seq) return 'cancel';
        this.stoppedAt = this.endAt;
        this.playing = false; this.mode = 'idle';
        await this.pauseNow();
        return 'end';
      } catch (e) {
        if (my === this.seq) { this.playing = false; this.mode = 'idle'; if (this.onError) this.onError(e); }
        return 'error';
      }
    })();
    return this.current;
  }

  async stop() {
    this.seq++;
    if (this.playing) this.stoppedAt = this.pos;
    this.playing = false; this.mode = 'idle';
    await this.pauseNow();
  }
}

export class SpotifyAudio extends BaseAudio {
  constructor() { super(); this.audible = false; this.player = null; this.deviceId = null; this.fullStarted = false; this.onFullEnd = null; }

  init() {
    return new Promise((resolve, reject) => {
      window.onSpotifyWebPlaybackSDKReady = () => {
        const p = new Spotify.Player({
          name: '周杰倫・林俊傑猜歌', volume: this.vol,
          getOAuthToken: cb => getToken().then(cb).catch(() => {}),
        });
        this.player = p;
        p.addListener('ready', ({ device_id }) => { this.deviceId = device_id; resolve(); });
        p.addListener('not_ready', () => this.onError && this.onError(new Error('播放器斷線了，請重新整理頁面。')));
        p.addListener('initialization_error', e => reject(new Error('瀏覽器不支援播放：' + e.message)));
        p.addListener('authentication_error', () => { logout(); onAuthLost('登入已過期，請再登入一次。'); reject(new Error('登入已過期')); });
        p.addListener('account_error', () => reject(new Error('網頁播放需要 Spotify Premium 帳號。')));
        p.addListener('playback_error', e => {
          if (/not allowed/i.test(e.message)) return;   // 多餘的暫停/播放造成的無害錯誤
          if (this.onError) this.onError(new Error('播放錯誤：' + e.message));
        });
        p.addListener('player_state_changed', st => this.guard(st));
        p.connect();
      };
      const s = document.createElement('script');
      s.src = 'https://sdk.scdn.co/spotify-player.js';
      s.onerror = () => reject(new Error('無法載入 Spotify 播放器'));
      document.body.appendChild(s);
    });
  }

  activate() { if (this.player) this.player.activateElement(); }

  isTrack(st) {
    const t = st && st.track_window && st.track_window.current_track;
    const id = this.trackId;
    return !!t && (t.id === id || (t.linked_from && t.linked_from.id === id) || t.uri === 'spotify:track:' + id);
  }

  // 守門員：不該出聲時一律暫停（包括 Spotify 播完自動接別首歌）
  guard(st) {
    if (!st) return;
    const on = !st.paused;
    if (on && this.mode === 'idle') { this.gate(false); this.player.pause(); return; }
    if (on && (this.mode === 'clip' || this.mode === 'full') && !this.isTrack(st)) { this.stop(); return; }
    if (this.mode === 'full') {
      if (on) this.fullStarted = true;
      else if (this.fullStarted && st.position === 0) { this.mode = 'idle'; if (this.onFullEnd) this.onFullEnd(); }
    }
  }

  // 開關聲音。不該出聲的時候音量一律是 0：
  // Spotify 的暫停 / 跳轉要一點時間才生效，但音量是立刻生效的，所以用音量來切片段最準，也不會漏音。
  gate(on) {
    this.audible = on;
    return this.player.setVolume(on ? this.vol : 0).catch(() => {});
  }

  async pauseNow() {
    await this.gate(false);              // 先靜音，片段才不會多播一點點
    try {
      const st = await this.player.getCurrentState();
      if (st && !st.paused) await this.player.pause();
    } catch {}
  }

  // 載入歌曲：靜音播一下讓 Spotify 準備好，再暫停。載入完維持靜音（倒數 3、2、1 時才不會漏音）
  async load(id) {
    this.trackId = id;
    this.seq++;
    this.playing = false; this.stoppedAt = 0;
    this.mode = 'loading';
    await this.gate(false);
    try {
      await api('PUT', '/me/player/play?device_id=' + this.deviceId, { uris: ['spotify:track:' + id], position_ms: 0 });
      const t0 = Date.now();
      while (Date.now() - t0 < 10000) {
        const st = await this.player.getCurrentState();
        if (this.isTrack(st) && !st.paused) break;
        await sleep(60);
      }
      await this.player.pause();
      await this.player.seek(0);
      for (let i = 0; i < 10; i++) {
        const st = await this.player.getCurrentState();
        if (!st || st.paused) break;
        await this.player.pause();
        await sleep(60);
      }
    } finally {
      this.mode = 'idle';
    }
  }

  async ensure() {
    const st = await this.player.getCurrentState();
    if (!this.isTrack(st)) await this.load(this.trackId);
  }

  async startAt(from, my) {
    await this.pauseNow();
    await this.player.seek(Math.round(from * 1000));
    await this.gate(true);
    const st0 = await this.player.getCurrentState();
    if (!st0 || st0.paused) await this.player.resume();
    // 等到真的開始播才計時，讓 0.1 秒盡量準
    const t0 = performance.now();
    while (performance.now() - t0 < 4000) {
      if (my !== this.seq) return from;
      const st = await this.player.getCurrentState();
      if (st && !st.paused && st.position > from * 1000) return st.position / 1000;
      await sleep(8);
    }
    return from;
  }

  async full() {
    this.seq++;
    await this.ensure();
    this.mode = 'full'; this.fullStarted = false; this.playing = false;
    await this.player.seek(0);
    await this.gate(true);
    const st = await this.player.getCurrentState();
    if (!st || st.paused) await this.player.resume();
  }

  setVolume(v) {
    super.setVolume(v);
    if (this.player && this.audible) this.player.setVolume(v);
  }
}

// 示範模式：不連 Spotify、不發出聲音，用來開發或測試介面與多人連線（網址加上 ?demo）
export class DemoAudio extends BaseAudio {
  async init() {}
  activate() {}
  async load(id) { this.trackId = id; window.__demoTrack = id; this.seq++; this.playing = false; this.stoppedAt = 0; this.mode = 'idle'; await sleep(300); }
  async ensure() {}
  async startAt(from) { await sleep(40); return from; }
  async pauseNow() {}
  async full() { this.seq++; this.mode = 'full'; }
}
