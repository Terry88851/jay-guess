// 遊戲流程：單人、悠閒 PK、對戰 PK
import { SONG_BY_ID } from './scoring.js';
import { Round } from './round.js';
import { GameView, START_HP } from './view.js';
import { h, fmt, sleep, toast, flash, shake, coverUrl, LS } from './util.js';

// 一首歌結束後要記下的資料
const row = (song, rd, bonus) => ({ id: song.id, won: rd.status === 'won', t: rd.result?.t, base: rd.result?.base || 0,
  mult: song.mult, bonus, points: (rd.result?.points || 0) + bonus });

function bindRound(view, rd) {
  rd.on.update = () => view.render();
  rd.on.wrong = (_, song) => view.addWrong(song);
}

/* ---------------- 單人 / 對戰 PK（各自的步調） ----------------
   對戰 PK 的歌沒有上限：一直出題，直到只剩一個人還有血 */
export async function runSequential({ audio, songIds, mode, party, onDone }) {
  const battle = mode === 'battle';
  const view = new GameView(audio);
  const me = party?.me;
  let total = 0;
  const rows = [];
  let players = null;
  let aborted = false;
  let finalMsg = null;
  let hostLeft = false;
  let current = null;

  view.setScoreLabel(mode === 'battle' ? '我的血量' : '總分');
  view.setScore(mode === 'battle' ? START_HP : 0);

  let off = () => {};
  if (party) {
    off = party.on(msg => {
      if (msg.t === 'players') {
        const prevMe = players && players.find(p => p.id === me.id);
        players = msg.players;
        view.setPlayers(players, me.id, 'battle');
        const mine = players.find(p => p.id === me.id);
        if (mine) {
          if (prevMe && mine.hp !== prevMe.hp) view.setScore(mine.hp, prevMe.hp);
          if (mine.hp <= 0 && !aborted) { aborted = true; current && current.abort(); toast('你被打倒了！等其他人結束⋯', 'bad'); view.waiting('你被淘汰了，觀戰中⋯'); }
        }
        if (msg.log) battleLog(msg.log, me, view);
      }
      if (msg.t === 'left') toast(`${msg.name} 離開了`);
      if (msg.t === 'final') { finalMsg = msg; aborted = true; current && current.abort(); }
      if (msg.t === 'hostLeft') { hostLeft = true; aborted = true; current && current.abort(); toast('房主離開了，遊戲結束', 'bad'); }
    });
    view.setPlayers(party.startPlayers, me.id, 'battle');
    players = party.startPlayers;
  }

  const total_n = battle ? null : songIds.length;
  for (let i = 0; (battle || i < songIds.length) && !aborted; i++) {
    const id = songIds[i % songIds.length];
    const song = SONG_BY_ID[id];
    const rd = new Round(song, audio);
    current = rd;
    bindRound(view, rd);
    view.attach(rd, i, total_n);
    view.waiting('載入歌曲中⋯');
    try { await rd.load(); } catch (e) { toast('載入失敗：' + e.message, 'bad'); }
    if (aborted) break;
    view.attach(rd, i, total_n);
    await view.countdown(3);
    if (aborted) break;
    rd.playTo(0);
    view.el.input.focus();
    const outcome = await rd.done;
    if (outcome === 'aborted' || aborted) break;

    let bonus = 0;
    if (outcome === 'won') bonus = await view.albumQuiz(song);
    if (aborted) break;
    const r = row(song, rd, bonus);
    rows.push(r);

    const next = h('button', { class: 'btn primary wide' }, !battle && i === songIds.length - 1 ? '看結果 →' : '下一首 →');
    const full = h('button', { class: 'btn ghost' }, '▶ 聽整首');
    full.onclick = async () => {
      if (audio.mode === 'full') { await audio.stop(); full.textContent = '▶ 聽整首'; }
      else { audio.activate(); await audio.full(); full.textContent = '⏸ 暫停'; }
    };
    audio.onFullEnd = () => { full.textContent = '▶ 聽整首'; };

    if (mode === 'battle') {
      if (r.points > 0 && !aborted) {
        const choice = await view.actionPicker(r.points, me, players || []);
        if (aborted) break;
        party.send({ t: 'act', kind: choice.kind, target: choice.target, amount: r.points, i });
      }
      party.send({ t: 'progress', i });
      if (aborted) break;
      view.reveal(song, rd.result, bonus, h('div', { class: 'row-btns' }, full, next));
    } else {
      const before = total;
      total += r.points;
      view.reveal(song, rd.result, bonus, h('div', { class: 'row-btns' }, full, next));
      if (r.points) view.setScore(total, before);
    }
    await new Promise(res => { next.onclick = res; const k = e => { if (e.key === 'Enter' && document.activeElement.tagName !== 'INPUT') { removeEventListener('keydown', k); res(); } }; addEventListener('keydown', k); });
    await audio.stop();
  }

  // 對戰：被淘汰後觀戰，等房主公布結果
  if (battle && !finalMsg && !hostLeft) {
    view.waiting('你被淘汰了，觀戰中⋯');
    while (!finalMsg && !hostLeft) await sleep(200);
  }
  off();
  await audio.stop();
  onDone({ mode, rows, total, final: finalMsg });
}

function battleLog(log, me, view) {
  if (log.kind === 'attack') {
    if (log.toId === me.id) {
      flash('hit'); shake(document.querySelector('.game-card'));
      toast(`${log.from} 攻擊你！-${fmt(log.amount)}${log.ko ? '（你倒下了）' : ''}`, 'bad');
    } else if (log.fromId === me.id) {
      toast(`你對 ${log.to} 造成 ${fmt(log.amount)} 傷害${log.ko ? '，擊倒！' : ''}`, 'good');
    } else {
      toast(`${log.from} → ${log.to} -${fmt(log.amount)}${log.ko ? '（擊倒）' : ''}`);
    }
  } else if (log.fromId !== me.id) {
    toast(`${log.from} 回血 +${fmt(log.amount)}`);
  }
}

/* ---------------- 悠閒 PK（房主控制節奏，大家同時聽） ---------------- */
export function runChill({ audio, songIds, party, onDone }) {
  const view = new GameView(audio);
  const me = party.me;
  const rows = [];
  let rd = null, song = null, bonusP = null, myBonus = 0, i = -1;
  let players = party.startPlayers;
  view.setScoreLabel('我的分數');
  view.setScore(0);
  view.setPlayers(players, me.id, 'chill');

  const myScore = () => (players.find(p => p.id === me.id) || {}).score || 0;

  const off = party.on(async msg => {
    switch (msg.t) {
      case 'players': {
        const before = myScore();
        players = msg.players;
        view.setPlayers(players, me.id, 'chill');
        if (myScore() !== before) view.setScore(myScore(), before);
        if (msg.event && msg.event.kind === 'correct' && msg.event.name !== me.name) toast(`${msg.event.name} 答對了！（${msg.event.t.toFixed(2)} 秒）`);
        break;
      }
      case 'load': {
        if (rd) rd.abort();
        i = msg.i; song = SONG_BY_ID[songIds[i]]; myBonus = 0; bonusP = null;
        rd = new Round(song, audio, { controlled: true });
        bindRound(view, rd);
        rd.on.pass = (r) => party.send({ t: 'pass', i, k: r.stage });
        rd.on.win = (r, res) => {
          party.send({ t: 'correct', i, tSec: res.t, points: res.points });
          bonusP = view.albumQuiz(song).then(b => { myBonus = b; if (b) party.send({ t: 'bonus', i, points: b }); view.waiting('答對了！等其他人作答⋯'); });
        };
        view.attach(rd, i, songIds.length);
        view.waiting('大家正在載入歌曲⋯');
        try { await rd.load(); } catch (e) { toast('載入失敗：' + e.message, 'bad'); }
        party.send({ t: 'loaded', i });
        break;
      }
      case 'stage': {
        if (!rd || msg.i !== i || rd.over) break;
        view.attach(rd, i, songIds.length);
        if (msg.countdown) await view.countdown(msg.countdown);
        rd.advanceTo(msg.k);
        if (msg.k === 0) view.el.input.focus();
        break;
      }
      case 'reveal': {
        if (msg.i !== i || !rd) break;
        if (bonusP) await bonusP;
        rd.abort();
        const res = rd.result;
        rows.push({ id: song.id, won: !!res, t: res?.t, base: res?.base || 0, mult: song.mult, bonus: myBonus, points: (res?.points || 0) + myBonus });
        const ranks = Object.entries(msg.results).sort((a, b) => b[1].points - a[1].points)
          .map(([id, r]) => h('div', { class: 'mini-rank' },
            h('span', {}, (players.find(p => p.id === id) || {}).name || '?'),
            h('small', {}, r.t.toFixed(2) + ' 秒'), h('b', {}, '+' + fmt(r.points))));
        view.reveal(song, res, myBonus,
          h('div', { class: 'mini-ranks' }, ranks.length ? ranks : h('div', { class: 'muted' }, '這首沒有人猜到 😶')),
          h('div', { class: 'muted small center' }, i === songIds.length - 1 ? '準備公布結果⋯' : '下一首馬上開始⋯'));
        break;
      }
      case 'left': toast(`${msg.name} 離開了`); break;
      case 'final': end(msg); break;
      case 'hostLeft': toast('房主離開了，遊戲結束', 'bad'); end(null); break;
    }
  });

  function end(final) {
    off();
    if (rd) rd.abort();
    audio.stop();
    onDone({ mode: 'chill', rows, total: myScore(), final });
  }
}
