// 小工具
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const $ = id => document.getElementById(id);

export const LS = {
  get: (k, d = null) => { try { const v = localStorage.getItem('jg_' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => localStorage.setItem('jg_' + k, JSON.stringify(v)),
  del: k => localStorage.removeItem('jg_' + k),
};

export function h(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
  return e;
}

export const fmt = n => Math.round(n).toLocaleString('en-US');
export const coverUrl = c => 'https://i.scdn.co/image/' + c;
export const norm = s => s.toLowerCase().replace(/[\s，,。.、!！?？'"()（）《》\-]/g, '');

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export function toast(msg, kind = '') {
  const t = h('div', { class: 'toast ' + kind }, msg);
  $('toasts').append(t);
  setTimeout(() => t.classList.add('out'), 2600);
  setTimeout(() => t.remove(), 3100);
}

// 數字從 from 跑到 to
export function countUp(el, to, from = 0, ms = 700) {
  const t0 = performance.now();
  const step = now => {
    const k = Math.min(1, (now - t0) / ms);
    el.textContent = fmt(from + (to - from) * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// 簡單的彩帶特效（只畫在中間的遊戲區，不蓋到兩側的專輯封面）
export function confetti(n = 80) {
  const c = $('fx');
  const app = $('app').getBoundingClientRect();
  c.style.left = app.left + 'px'; c.style.width = app.width + 'px';
  const ctx = c.getContext('2d');
  c.width = app.width; c.height = innerHeight;
  const innerWidth = app.width;
  const colors = ['#f0b84f', '#ffffff', '#ff6b5e', '#5fd39a', '#7aa7ff'];
  const ps = Array.from({ length: n }, () => ({
    x: innerWidth / 2 + (Math.random() - .5) * 200, y: innerHeight * .45,
    vx: (Math.random() - .5) * 14, vy: -Math.random() * 14 - 4, r: Math.random() * 6 + 3,
    c: colors[Math.random() * colors.length | 0], rot: Math.random() * 6, vr: (Math.random() - .5) * .3,
  }));
  const t0 = performance.now();
  const step = now => {
    ctx.clearRect(0, 0, c.width, c.height);
    for (const p of ps) {
      p.vy += .45; p.x += p.vx; p.y += p.vy; p.rot += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot); ctx.fillStyle = p.c;
      ctx.fillRect(-p.r / 2, -p.r / 2, p.r, p.r * .6); ctx.restore();
    }
    if (now - t0 < 2200) requestAnimationFrame(step); else ctx.clearRect(0, 0, c.width, c.height);
  };
  requestAnimationFrame(step);
}

export function shake(el) {
  el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
}

// 遊戲卡片閃一下（good / bad / hit）
export function flash(kind) {
  const f = document.querySelector('.game-card');
  if (!f) return;
  f.classList.remove('fl-good', 'fl-bad', 'fl-hit'); void f.offsetWidth; f.classList.add('fl-' + kind);
}
