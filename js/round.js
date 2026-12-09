// 一首歌的回合邏輯（不碰畫面）
//
// 關卡：STAGES = [0.1, 0.5, 1, 3, 5, 10, 15] 秒
// - 跳過 / 猜錯：解鎖下一段，從「目前聽到的地方」繼續播，不會從頭來
// - 搶答：立刻暫停並鎖定時間，分數用鎖定的秒數計算
// - 打字送出（沒按搶答）：用送出當下聽到的秒數計算
// - controlled = true（悠閒 PK）：跳過 / 猜錯只代表「這一段我放棄」，什麼時候播下一段由房主決定
import { STAGES, scoreFor } from './scoring.js';

export const BUZZ_SECONDS = 10;

export class Round {
  constructor(song, audio, { controlled = false, on = {} } = {}) {
    this.song = song;
    this.audio = audio;
    this.controlled = controlled;
    this.on = on;                 // { update, win, lose, wrong, pass, clipEnd }
    this.stage = 0;
    this.heard = 0;               // 目前為止聽到的最遠位置（秒）
    this.status = 'loading';      // loading / ready / playing / idle / buzz / won / lost
    this.lockedT = null;
    this.passedStage = -1;
    this.wrong = [];
    this.result = null;
    this.buzzTimer = null;
    this.buzzDeadline = 0;
    this.done = new Promise(r => { this._resolve = r; });
    audio.onTick = p => { if (p > this.heard) this.heard = p; };
  }

  emit(name, ...args) { if (this.on[name]) this.on[name](this, ...args); }

  async load() {
    await this.audio.load(this.song.id);
    if (this.status === 'loading') this.status = 'ready';
    this.emit('update');
  }

  get over() { return this.status === 'won' || this.status === 'lost'; }
  get isLast() { return this.stage >= STAGES.length - 1; }
  get passed() { return this.controlled && this.passedStage >= this.stage; }
  get canGuess() { return !this.over && this.status !== 'loading' && this.status !== 'ready' && !this.passed; }

  // 現在送出答案的話，算幾秒
  // 最少算第一段（0.1 秒）：播放器剛開始時位置可能還是 0
  get t() {
    if (this.lockedT != null) return this.lockedT;
    return Math.max(STAGES[0], this.heard, this.audio.playing ? this.audio.pos : 0);
  }

  async playTo(k) {
    if (this.over) return;
    this.stage = k;
    this.clearBuzz();
    this.status = 'playing';
    this.emit('update');
    const r = await this.audio.play(this.heard, STAGES[k]);
    if (r === 'end' && this.status === 'playing' && this.stage === k) {
      this.status = 'idle';
      this.emit('update');
      this.emit('clipEnd');
    }
  }

  // 重聽：從 0 播到目前聽過的地方，不會多給時間
  async replay() {
    if (this.over || this.status === 'buzz' || this.status === 'loading') return;
    await this.audio.stop();
    this.status = 'playing';
    this.emit('update');
    const r = await this.audio.play(0, Math.max(this.heard, STAGES[0]));
    if (r === 'end' && this.status === 'playing') { this.status = 'idle'; this.emit('update'); }
  }

  buzz() {
    if (!this.canGuess || this.status === 'buzz') return;
    this.lockedT = this.t;
    this.audio.stop();
    this.status = 'buzz';
    this.buzzDeadline = performance.now() + BUZZ_SECONDS * 1000;
    this.buzzTimer = setTimeout(() => this.next('timeout'), BUZZ_SECONDS * 1000);
    this.emit('update');
  }

  clearBuzz() { clearTimeout(this.buzzTimer); this.buzzTimer = null; this.lockedT = null; }

  guess(song) {
    if (!this.canGuess || !song) return null;
    const t = this.t;
    if (song.id === this.song.id) {
      this.clearBuzz();
      this.audio.stop();
      this.status = 'won';
      this.result = { ...scoreFor(this.song, t), t, stage: this.stage };
      this.emit('update');
      this.emit('win', this.result);
      this._resolve('won');
      return true;
    }
    this.wrong.push({ name: song.name, stage: this.stage });
    this.emit('wrong', song);
    this.next('wrong');
    return false;
  }

  skip() { if (this.canGuess) this.next('skip'); }

  next(reason) {
    if (this.over) return;
    const wasBuzz = this.status === 'buzz';
    this.clearBuzz();
    if (this.controlled) {
      this.passedStage = this.stage;
      if (wasBuzz) this.status = 'idle';
      this.emit('pass', reason);
      this.emit('update');
      return;
    }
    if (this.isLast) return this.lose();
    this.playTo(this.stage + 1);
  }

  // 悠閒 PK：房主說播第 k 段
  advanceTo(k) {
    if (this.over) return;
    this.playTo(k);
  }

  lose() {
    if (this.over) return;
    this.clearBuzz();
    this.audio.stop();
    this.status = 'lost';
    this.emit('update');
    this.emit('lose');
    this._resolve('lost');
  }

  abort() {
    this.clearBuzz();
    this.audio.stop();
    if (!this.over) { this.status = 'lost'; this._resolve('aborted'); }
  }
}
