// 計分規則：基本分（看你聽了幾秒才答對）× 冷門倍率 + 專輯加分
import { RELEASES as JAY_RELEASES } from './data.js';
import { RELEASES as JJ_RELEASES } from './data-jj.js';

// 每一關可以聽到的長度（秒）
export const STAGES = [0.1, 0.5, 1, 3, 5, 10, 15];

// 答對時「已經聽到的秒數」→ 基本分；兩個點之間線性內插，所以搶答越早分數越高
const ANCHORS = [[0.1, 3000], [0.5, 2000], [1, 1500], [3, 1000], [5, 750], [10, 500], [15, 250]];

export function basePoints(t) {
  if (t <= ANCHORS[0][0]) return ANCHORS[0][1];
  for (let i = 1; i < ANCHORS.length; i++) {
    const [t1, p1] = ANCHORS[i];
    if (t <= t1) {
      const [t0, p0] = ANCHORS[i - 1];
      return Math.round((p0 + (p1 - p0) * (t - t0) / (t1 - t0)) / 10) * 10;
    }
  }
  return ANCHORS[ANCHORS.length - 1][1];
}

// 猜對專輯的額外分數（不乘倍率，刻意給少一點）
export const ALBUM_BONUS = 300;

// 冷門倍率：依播放次數「排名百分位」p（0 = 最熱門，1 = 最冷門）計算，不直接用播放次數
//   p = 0    → ×1.0（晴天、告白氣球這種）
//   p = 0.5  → ×2.0（中間的歌）
//   p = 0.95 → ×3.8（最冷門的 5% 才開始暴衝）
//   p = 1    → ×5.0
export function multiplierFromPercentile(p) {
  return Math.round((1 + 2 * p + 2 * p ** 16) * 10) / 10;
}

// 可以選的歌手。key 會存在 localStorage、也會在房間裡傳給其他人
export const ARTISTS = {
  jay: { key: 'jay', name: '周杰倫', fan: '周董愛粉程度', releases: JAY_RELEASES },
  jj: { key: 'jj', name: '林俊傑', fan: 'JJ 愛粉程度', releases: JJ_RELEASES },
};
export const ARTIST_KEYS = Object.keys(ARTISTS);

export const EXTRA_GROUP = '專輯以外的熱門歌';
export const groupOf = s => (s.extra ? EXTRA_GROUP : s.album);

// 每個歌手各自攤平成一首一首的歌，並算好倍率（冷門程度只跟同一個歌手的歌比）
for (const a of Object.values(ARTISTS)) {
  a.songs = a.releases.flatMap(r => r.tracks.map(([name, id, plays, artists]) => ({
    name, id, plays, artists: artists || a.name, artist: a.key,
    album: r.name, cover: r.cover, release: r, extra: r.extra,
  })));
  const byPlays = [...a.songs].sort((x, y) => y.plays - x.plays);
  byPlays.forEach((s, rank) => {
    s.rank = rank + 1;
    s.mult = multiplierFromPercentile(rank / (byPlays.length - 1));
  });
  // 題庫篩選用的分組：每張專輯 + 「專輯以外的熱門歌」
  a.groups = [...a.releases.filter(r => !r.extra).map(r => r.name), EXTRA_GROUP];
}

// 所有歌手的歌都查得到（房間裡收到的曲目 ID 直接查）
export const SONG_BY_ID = Object.fromEntries(Object.values(ARTISTS).flatMap(a => a.songs.map(s => [s.id, s])));

// 目前選的歌手。用 let 匯出，其他檔案 import 進去看到的永遠是最新的值
export let ARTIST, RELEASES, SONGS, GROUPS;
export function setArtist(key) {
  ARTIST = ARTISTS[key] || ARTISTS.jay;
  ({ releases: RELEASES, songs: SONGS, groups: GROUPS } = ARTIST);
  return ARTIST;
}
setArtist('jay');

export function scoreFor(song, t) {
  const base = basePoints(t);
  return { base, mult: song.mult, points: Math.round(base * song.mult) };
}

// 一組歌的理論滿分：每首都在 0.1 秒答對，專輯也全對
export function maxPointsFor(ids) {
  return ids.reduce((sum, id) => sum + scoreFor(SONG_BY_ID[id], STAGES[0]).points + ALBUM_BONUS, 0);
}

// 愛粉程度（周董愛粉程度 / JJ 愛粉程度）：看得分佔滿分的幾 %
// 參考：每首都在 1 秒左右答對 ≈ 50%、3 秒 ≈ 35%、5 秒 ≈ 25%、15 秒 ≈ 10%
export const FAN_LEVELS = [
  { top: 5, title: '唉呦 不錯歐', min: 0.45 },       // 得分率 45% 以上
  { top: 20, title: '這個屌', min: 0.28 },           // 28% 以上
  { top: 50, title: '來掌聲鼓勵一下', min: 0.12 },   // 12% 以上
  { top: 80, title: '算你還行', min: 0 },            // 有拿到分數
  { top: 100, title: '你覺得有可能嗎？', min: -1 },  // 0 分
];

export function fanLevel(score, max) {
  if (!(score > 0) || !max) return FAN_LEVELS[FAN_LEVELS.length - 1];
  return FAN_LEVELS.find(l => score / max >= l.min);
}
