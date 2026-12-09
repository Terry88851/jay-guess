// 遊戲畫面：時間軸、視覺化、按鈕、輸入框、答案揭曉、專輯加分題、攻擊/回血選擇
import { STAGES, SONGS, ARTISTS, basePoints, ALBUM_BONUS } from './scoring.js';
import { $, h, fmt, coverUrl, norm, shuffle, sleep, countUp, confetti, shake, flash } from './util.js';
import { BUZZ_SECONDS } from './round.js';

export const QUIZ_SECONDS = 8;
export const ACTION_SECONDS = 8;
export const START_HP = 10000;

// 時間 → 進度條百分比（每一關等寬，短片段也看得到）
export function pct(t) {
  for (let i = 0; i < STAGES.length; i++) {
    const prev = i ? STAGES[i - 1] : 0;
    if (t <= STAGES[i]) return (i + (t - prev) / (STAGES[i] - prev)) / STAGES.length * 100;
  }
  return 100;
}

export class GameView {
  constructor(audio) {
    this.audio = audio;
    this.round = null;
    this.onGuess = null;
    this.root = $('s-game');
    this.build();
    this.viz();
    this.loop();
  }

  build() {
    const r = this.root;
    r.innerHTML = '';
    this.el = {};
    const E = this.el;
    E.progress = h('div', { class: 'g-progress' });
    E.score = h('div', { class: 'g-score' }, h('small', {}, '總分'), h('b', {}, '0'));
    E.players = h('div', { class: 'players hidden' });
    E.time = h('div', { class: 'g-time' }, '0.00', h('small', {}, 's'));
    E.potential = h('div', { class: 'g-potential' }, '—');
    E.count = h('div', { class: 'g-count hidden' });
    E.canvas = h('canvas', { class: 'viz' });
    E.buzzRing = h('div', { class: 'buzz-ring hidden' });
    E.stage = h('div', { class: 'g-stage' }, E.canvas, h('div', { class: 'g-readout' }, E.time, E.potential), E.count, E.buzzRing);
    E.segs = STAGES.map(s => h('div', { class: 'seg' }, h('span', {}, s + 's')));
    E.fill = h('div', { class: 'tl-fill' });
    E.marker = h('div', { class: 'tl-marker hidden' });
    E.timeline = h('div', { class: 'timeline' }, h('div', { class: 'tl-track' }, ...E.segs, E.fill, E.marker));
    E.replay = h('button', { class: 'btn ghost', title: '重聽目前聽過的部分', onclick: () => this.act('replay') }, '↺ 重聽');
    E.buzz = h('button', { class: 'btn buzz', title: '空白鍵', onclick: () => this.act('buzz') }, '搶答', h('kbd', {}, 'Space'));
    E.skip = h('button', { class: 'btn ghost', onclick: () => this.act('skip') }, '跳過 ⏭');
    E.controls = h('div', { class: 'controls' }, E.replay, E.buzz, E.skip);
    E.input = h('input', { type: 'text', class: 'guess-input', placeholder: '輸入歌名，Enter 送出', autocomplete: 'off', spellcheck: 'false' });
    E.sugg = h('div', { class: 'sugg hidden' });
    E.guess = h('div', { class: 'guess' }, E.input, E.sugg);
    E.wrong = h('div', { class: 'wrong-list' });
    E.play = h('div', { class: 'play-area' }, E.timeline, E.controls, E.guess, E.wrong);
    E.panel = h('div', { class: 'panel-area hidden' });
    r.append(
      h('div', { class: 'g-top' }, E.progress, E.score),
      E.players,
      h('div', { class: 'card game-card' }, E.stage, E.play, E.panel),
    );
    this.setupInput();
  }

  act(what) {
    const rd = this.round;
    if (!rd) return;
    this.audio.activate();
    if (what === 'replay') rd.replay();
    if (what === 'buzz') { rd.buzz(); this.el.input.focus(); }
    if (what === 'skip') rd.skip();
  }

  /* ---------- 自動完成 ---------- */
  setupInput() {
    const E = this.el;
    this.items = []; this.idx = 0;
    E.input.addEventListener('input', () => this.updateSugg());
    E.input.addEventListener('blur', () => setTimeout(() => E.sugg.classList.add('hidden'), 120));
    E.input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); this.moveSugg(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); this.moveSugg(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); this.submit(); }
      else if (e.key === 'Escape') { E.sugg.classList.add('hidden'); }
    });
  }
  // 可以猜的歌：跟這一首同一個歌手的全部歌曲
  songList() {
    const a = this.round && ARTISTS[this.round.song.artist];
    return a ? a.songs : SONGS;
  }
  updateSugg() {
    const E = this.el;
    const q = norm(E.input.value);
    if (!q) { E.sugg.classList.add('hidden'); this.items = []; return; }
    this.items = this.songList().filter(s => norm(s.name).includes(q))
      .sort((a, b) => norm(a.name).indexOf(q) - norm(b.name).indexOf(q) || a.name.length - b.name.length).slice(0, 8);
    this.idx = 0;
    E.sugg.innerHTML = '';
    this.items.forEach((s, i) => E.sugg.append(h('div', {
      class: 'sugg-item' + (i === 0 ? ' active' : ''),
      onmousedown: e => { e.preventDefault(); this.idx = i; this.submit(); },
    }, h('span', {}, s.name))));      // 不顯示專輯，不然加分題就被爆雷了
    E.sugg.classList.toggle('hidden', !this.items.length);
  }
  moveSugg(d) {
    if (!this.items.length) return;
    this.idx = (this.idx + d + this.items.length) % this.items.length;
    [...this.el.sugg.children].forEach((n, i) => n.classList.toggle('active', i === this.idx));
    this.el.sugg.children[this.idx]?.scrollIntoView({ block: 'nearest' });
  }
  submit() {
    const E = this.el;
    const typed = E.input.value.trim();
    const song = this.items[this.idx] || this.songList().find(s => s.name === typed);
    if (!song) { if (typed) shake(E.input); return; }
    E.input.value = ''; this.items = []; E.sugg.classList.add('hidden');
    if (this.round) this.round.guess(song);
  }

  /* ---------- 回合 ---------- */
  attach(round, i, n) {
    if (this.round !== round) {           // 換新的一首才清掉輸入和猜錯紀錄
      this.el.wrong.innerHTML = '';
      this.el.input.value = '';
    }
    this.round = round;
    this.el.progress.innerHTML = '';
    this.el.progress.append(h('small', {}, '第'), h('b', {}, i + 1), h('small', {}, n ? `/ ${n} 首` : '首'));
    this.el.panel.classList.add('hidden');
    this.el.play.classList.remove('hidden');
    this.el.marker.classList.add('hidden');
    this.render();
  }

  render() {
    const rd = this.round, E = this.el;
    if (!rd) return;
    E.segs.forEach((s, i) => {
      s.className = 'seg' + (i < rd.stage ? ' done' : '') + (i === rd.stage ? ' current' : '');
    });
    const can = rd.canGuess;
    E.buzz.disabled = !can || rd.status === 'buzz';
    E.skip.disabled = !can;
    E.replay.disabled = rd.over || rd.status === 'buzz' || rd.status === 'loading' || rd.status === 'ready';
    E.skip.firstChild.textContent = rd.controlled ? '放棄這段 ' : (rd.isLast ? '放棄 ' : '跳過 ');
    E.input.disabled = !can;
    E.stage.classList.toggle('buzzing', rd.status === 'buzz');
    E.buzzRing.classList.toggle('hidden', rd.status !== 'buzz');
    if (rd.status === 'buzz') {
      E.marker.classList.remove('hidden');
      E.marker.style.left = pct(rd.lockedT) + '%';
    }
    if (rd.passed && !rd.over) E.potential.textContent = '這段已放棄，等下一段⋯';
  }

  addWrong(song) {
    const chip = h('span', { class: 'chip bad' }, '✗ ' + song.name);
    this.el.wrong.append(chip);
    shake(this.el.input);
    flash('bad');
  }

  setScore(v, from) { countUp(this.el.score.querySelector('b'), v, from ?? v); }
  setScoreLabel(t) { this.el.score.querySelector('small').textContent = t; }

  async countdown(n = 3) {
    const c = this.el.count;
    c.classList.remove('hidden');
    for (let i = n; i > 0; i--) {
      c.textContent = i;
      c.classList.remove('pop'); void c.offsetWidth; c.classList.add('pop');
      await sleep(700);
    }
    c.classList.add('hidden');
  }

  /* ---------- 動畫：時間、可得分數、視覺化 ---------- */
  loop() {
    GameView.current = this;
    const step = () => {
      if (GameView.current !== this) return;      // 換了新的遊戲畫面，舊的就停掉
      const rd = this.round, E = this.el;
      if (rd && this.root.offsetParent) {
        const t = rd.over && rd.result ? rd.result.t : rd.t;
        const live = this.audio.playing ? this.audio.pos : t;
        E.time.firstChild.textContent = live.toFixed(2);
        E.fill.style.width = pct(Math.max(rd.heard, live)) + '%';
        if (!rd.over && !rd.passed) E.potential.textContent = `可得 ${fmt(basePoints(t))} 基本分`;
        if (rd.status === 'buzz') {
          const left = Math.max(0, (rd.buzzDeadline - performance.now()) / 1000);
          E.buzzRing.style.setProperty('--p', left / BUZZ_SECONDS);
          E.buzzRing.textContent = Math.ceil(left);
        }
      }
      this.drawViz();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  viz() {
    this.bars = Array.from({ length: 48 }, () => ({ v: .05, target: .05 }));
    this.phase = 0;
  }
  drawViz() {
    const c = this.el.canvas;
    const w = c.clientWidth, hgt = c.clientHeight;
    if (!w) return;
    const dpr = devicePixelRatio || 1;
    if (c.width !== w * dpr) { c.width = w * dpr; c.height = hgt * dpr; }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, hgt);
    const on = this.audio.playing;
    this.phase += on ? .12 : .02;
    const n = this.bars.length, gap = 4, bw = (w - gap * (n - 1)) / n;
    const grad = ctx.createLinearGradient(0, hgt, 0, 0);
    grad.addColorStop(0, 'rgba(240,184,79,.9)');
    grad.addColorStop(1, 'rgba(255,128,96,.9)');
    this.bars.forEach((b, i) => {
      if (on) {
        if (Math.random() < .18) b.target = .15 + Math.random() * .85 * (1 - Math.abs(i / n - .5) * .9);
      } else {
        b.target = .04 + .03 * Math.sin(this.phase + i * .35);
      }
      b.v += (b.target - b.v) * (on ? .35 : .1);
      const bh = Math.max(3, b.v * hgt * .9);
      ctx.fillStyle = on ? grad : 'rgba(255,255,255,.14)';
      const x = i * (bw + gap), y = (hgt - bh) / 2;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, y, bw, bh, bw / 2) : ctx.rect(x, y, bw, bh);
      ctx.fill();
    });
  }

  /* ---------- 面板 ---------- */
  showPanel(...nodes) {
    const P = this.el.panel;
    P.innerHTML = '';
    P.append(...nodes);
    P.classList.remove('hidden');
    this.el.play.classList.add('hidden');
    P.classList.remove('enter'); void P.offsetWidth; P.classList.add('enter');
  }

  timerBar(seconds) {
    const bar = h('div', { class: 'timer-bar' }, h('i', { style: `animation-duration:${seconds}s` }));
    return bar;
  }

  // 專輯加分題：回傳得到的加分（0 或 ALBUM_BONUS）
  albumQuiz(song) {
    return new Promise(resolve => {
      // 選項只從同一個歌手的專輯裡挑
      const releases = ARTISTS[song.artist].releases;
      const others = shuffle(releases.filter(r => r.name !== song.album && r.extra === song.extra)).slice(0, 3);
      const opts = shuffle([song.release, ...others]);
      let done = false;
      const finish = (pick, btn) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const ok = pick && pick.name === song.album;
        buttons.forEach(b => {
          if (b.dataset.name === song.album) b.classList.add('right');
          else if (b === btn) b.classList.add('wrong');
          b.disabled = true;
        });
        title.textContent = ok ? `答對！+${ALBUM_BONUS} 分` : (pick ? '可惜，不是這張' : '時間到');
        title.className = 'quiz-title ' + (ok ? 'good' : 'bad');
        setTimeout(() => resolve(ok ? ALBUM_BONUS : 0), 900);
      };
      const buttons = opts.map(r => {
        const b = h('button', { class: 'album-opt', 'data-name': r.name, onclick: () => finish(r, b) },
          h('img', { src: coverUrl(r.cover), alt: '' }), h('span', {}, r.name));
        return b;
      });
      this.el.potential.textContent = '✓ 答對了！';
      const title = h('div', { class: 'quiz-title' }, `答對了！加分題：收錄在哪裡？（+${ALBUM_BONUS}）`);
      this.showPanel(
        h('div', { class: 'quiz' }, title, this.timerBar(QUIZ_SECONDS), h('div', { class: 'album-grid' }, buttons),
          h('button', { class: 'btn link', onclick: () => finish(null) }, '跳過加分題')),
      );
      const timer = setTimeout(() => finish(null), QUIZ_SECONDS * 1000);
    });
  }

  // 揭曉答案；extra = 額外的節點（按鈕、名次等）
  reveal(song, result, bonus, ...extra) {
    const won = !!result;
    this.el.potential.textContent = won ? `✓ 在 ${result.t.toFixed(2)} 秒答對` : '這首沒猜到';
    const lines = [];
    if (won) {
      lines.push(
        h('div', { class: 'calc' },
          h('div', {}, h('span', {}, `基本分（${result.t.toFixed(2)} 秒）`), h('b', {}, fmt(result.base))),
          h('div', { class: 'mult' }, h('span', {}, `冷門倍率（播放排名 #${song.rank}）`), h('b', {}, '×' + result.mult.toFixed(1))),
          bonus ? h('div', {}, h('span', {}, '專輯加分'), h('b', {}, '+' + bonus)) : null,
          h('div', { class: 'total' }, h('span', {}, '本題得分'), h('b', { class: 'big' }, '0')),
        ),
      );
    } else {
      lines.push(h('div', { class: 'calc' }, h('div', { class: 'total' }, h('span', {}, '本題得分'), h('b', { class: 'big' }, '0'))));
    }
    const node = h('div', { class: 'reveal' + (won ? ' won' : ' lost') },
      h('div', { class: 'rv-head' }, won ? '答對了！' : '沒猜到'),
      h('div', { class: 'rv-song' },
        h('img', { class: 'rv-cover', src: coverUrl(song.cover), alt: '' }),
        h('div', { class: 'rv-meta' },
          h('div', { class: 'rv-name' }, song.name),
          h('div', { class: 'rv-sub' }, `${song.artists} · 《${song.album}》`),
          h('div', { class: 'rv-links' },
            h('a', { href: 'https://open.spotify.com/track/' + song.id, target: '_blank', rel: 'noopener' }, '在 Spotify 開啟 ↗'),
            h('img', { class: 'splogo', src: 'assets/spotify-logo-white.svg', alt: 'Spotify' })),
        )),
      ...lines, ...extra,
    );
    this.showPanel(node);
    if (won) {
      const total = result.points + (bonus || 0);
      const big = node.querySelector('.big');
      countUp(big, total, 0, 900);
      if (result.mult >= 3) node.querySelector('.mult').classList.add('hot');
      confetti(result.mult >= 3 ? 140 : 80);
      flash('good');
    } else {
      flash('bad');
    }
    return node;
  }

  // 對戰 PK：選擇攻擊誰或回血；回傳 { kind, target }
  actionPicker(points, me, players) {
    return new Promise(resolve => {
      const opps = players.filter(p => p.id !== me.id && p.hp > 0).sort((a, b) => b.hp - a.hp);
      if (!opps.length) return resolve({ kind: 'heal' });
      let done = false;
      const finish = choice => {
        if (done) return;
        done = true; clearTimeout(timer);
        resolve(choice);
      };
      const timer = setTimeout(() => finish({ kind: 'attack', target: opps[0].id }), ACTION_SECONDS * 1000);
      const myHp = players.find(p => p.id === me.id)?.hp ?? START_HP;
      const heal = Math.min(points, START_HP - myHp);
      this.showPanel(h('div', { class: 'action' },
        h('div', { class: 'quiz-title' }, `你拿到 ${fmt(points)} 分，要怎麼用？`),
        this.timerBar(ACTION_SECONDS),
        h('div', { class: 'action-grid' },
          ...opps.map(o => h('button', { class: 'act attack', onclick: () => finish({ kind: 'attack', target: o.id }) },
            h('b', {}, '⚔ 攻擊 ' + o.name), h('small', {}, `HP ${fmt(o.hp)} → ${fmt(Math.max(0, o.hp - points))}`))),
          h('button', { class: 'act heal', disabled: heal <= 0, onclick: () => finish({ kind: 'heal' }) },
            h('b', {}, '✚ 回血'), h('small', {}, heal > 0 ? `HP ${fmt(myHp)} → ${fmt(myHp + heal)}` : '血量已滿')),
        ),
        h('div', { class: 'muted small' }, `${ACTION_SECONDS} 秒內沒選，會自動攻擊血量最高的對手`),
      ));
    });
  }

  waiting(text) {
    this.showPanel(h('div', { class: 'waiting' }, h('div', { class: 'spinner' }), h('div', {}, text)));
  }

  // 多人：玩家列表（悠閒 PK 顯示分數，對戰 PK 顯示血量）
  // 每個玩家的卡片只建立一次，之後只更新數字，所以血條和分數的變化會有動畫
  setPlayers(list, meId, mode) {
    const P = this.el.players;
    P.classList.toggle('hidden', !list);
    if (!list) return;
    const battle = mode === 'battle';
    this.plCards = this.plCards || new Map();
    const seen = new Set();
    for (const p of list) {
      seen.add(p.id);
      let c = this.plCards.get(p.id);
      if (!c) {
        c = { name: h('span'), st: h('i'), num: h('b'), fill: h('i', { class: 'hp-fill' }), lag: h('i', { class: 'hp-lag' }) };
        c.root = h('div', { class: 'pl' },
          h('div', { class: 'pl-name' }, c.name, c.st),
          h('div', { class: 'pl-num' }, battle ? h('small', {}, 'HP') : null, c.num),
          battle ? h('div', { class: 'hp' }, c.lag, c.fill) : null);
        c.value = battle ? p.hp : (p.score || 0);
        c.num.textContent = fmt(c.value);
        this.plCards.set(p.id, c);
      }
      P.append(c.root);                      // append 會照 list 的順序排好
      c.name.textContent = p.name + (p.left ? '（離開）' : '');
      c.st.textContent = { correct: '✓', pass: '…', thinking: '♪', out: '✗', done: '🏁' }[p.status] || '';

      const value = battle ? Math.max(0, p.hp) : (p.score || 0);
      const diff = value - c.value;
      if (diff) {
        countUp(c.num, value, c.value, 600);
        this.floatNum(c.root, diff, battle);
        c.root.classList.remove('hit', 'gain'); void c.root.offsetWidth;
        c.root.classList.add(diff < 0 ? 'hit' : 'gain');
      }
      if (battle) {
        const w = value / START_HP * 100 + '%';
        if (diff > 0) { c.lag.style.transition = 'none'; c.lag.style.width = w; void c.lag.offsetWidth; c.lag.style.transition = ''; }
        c.fill.style.width = w;
        c.lag.style.width = w;                // 扣血時白色殘影會晚一點才跟上
      }
      c.value = value;
      const ratio = value / START_HP;
      c.root.className = 'pl' + (p.id === meId ? ' me' : '') + (p.status ? ' st-' + p.status : '')
        + (battle && value <= 0 ? ' dead' : '')
        + (battle && value > 0 ? (ratio <= .25 ? ' hp-low' : ratio <= .5 ? ' hp-mid' : '') : '')
        + (c.root.classList.contains('hit') ? ' hit' : '') + (c.root.classList.contains('gain') ? ' gain' : '');
    }
    for (const [id, c] of this.plCards) if (!seen.has(id)) { c.root.remove(); this.plCards.delete(id); }
  }

  // 卡片上飄出 -3,500 / +2,200
  floatNum(root, diff, battle) {
    const kind = diff < 0 ? 'dmg' : (battle ? 'heal' : 'gain');
    const n = h('span', { class: 'pl-float ' + kind }, (diff > 0 ? '+' : '−') + fmt(Math.abs(diff)));
    root.append(n);
    setTimeout(() => n.remove(), 1300);
  }
}
