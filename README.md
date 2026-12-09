# 周杰倫猜歌

聽周杰倫歌曲開頭的 **0.1 秒**，猜是哪一首。越快猜到、歌越冷門，分數越高。
可以自己挑戰，也可以開房間用房間碼跟朋友 PK。

純前端靜態網站（HTML + CSS + 原生 JavaScript 模組），不用安裝套件、不用建置，可以直接放上 GitHub Pages。
音樂透過 Spotify 官方的 Web Playback SDK 播放，所以每個玩家都要有 **Spotify Premium**。

## 玩法

### 一組 5～10 首

每局連續猜 5～10 首（開始前自己選）。每首歌的片段會一段一段變長：

`0.1s → 0.5s → 1s → 3s → 5s → 10s → 15s`

- **跳過**：直接從剛剛停下的地方接著播到下一段，不會從頭重播。
- **↺ 重聽**：從 0 秒重播目前聽過的部分。
- **搶答**（空白鍵）：播放中隨時可以按。音樂立刻停住，時間就鎖在你按下的那一刻，有 10 秒可以輸入答案。
  例如正在播 10～15 秒那段，你在 12 秒就認出來，分數就照 12 秒算。
- 猜錯會自動進到下一段；最後一段還猜不到就算這首沒猜到。

### 計分

**本題得分 = 基本分 × 冷門倍率 + 專輯加分**

基本分看你在第幾秒猜到（中間的時間平滑計算）：

| 秒數 | 0.1 | 0.5 | 1 | 2 | 3 | 5 | 10 | 15 |
|---|---|---|---|---|---|---|---|---|
| 基本分 | 3000 | 2000 | 1500 | 1250 | 1000 | 750 | 500 | 250 |

**冷門倍率（×1.0～×5.0）**：依照 Spotify 上的播放次數排名。不是直接照播放次數線性換算，而是：

- 最熱門的歌是 ×1（晴天、擱淺⋯）
- 排名中間的歌大約 ×2（威廉古堡 ×2.1、爸 我回來了 ×2.0）
- 只有最冷門的 5% 才會跳到 ×3.8～×5（天地一鬥 ×5、阿爸 ×4.8、天台的月光 ×4.7、獻世 ×4.5）

公式：`倍率 = 1 + 2p + 2p¹⁶`，p 是冷門程度（0 = 播放最多，1 = 播放最少），四捨五入到小數一位。
播放次數是 2026-12-09 的快照，存在 `js/data.js`。

**專輯加分（+300）**：猜對歌名後有 8 秒可以選這首歌收錄在哪張專輯，答對加 300 分。分數不多，算是額外獎勵。

### 周董愛粉程度

單人和悠閒 PK 結束時會顯示：你的得分、這組歌的理論滿分（每首都在 0.1 秒答對、專輯也全對），和得分率。依得分率給等級：

| 等級 | 稱號 | 得分率 |
|---|---|---|
| 前 5% | 唉呦 不錯歐 | 45% 以上（大約每首都在 1 秒內答對） |
| 前 20% | 這個屌 | 28% 以上（大約 3 秒） |
| 前 50% | 來掌聲鼓勵一下 | 12% 以上 |
| 前 80% | 算你還行 | 有拿到分數 |
| 前 100% | 你覺得有可能嗎？ | 0 分 |

門檻在 `js/scoring.js` 的 `FAN_LEVELS`，想調難易度改那裡就好。

### 跟朋友 PK

按「建立房間」會拿到 5 碼房間碼（也可以複製邀請連結），朋友在首頁輸入房間碼加入，最多 6 人。
每個人都是用**自己的** Spotify 帳號在**自己的**電腦上播放，房主的瀏覽器負責同步題目和分數。

- **悠閒 PK**：大家同時聽同一首歌的同一段。每段播完有 8 秒可以作答，所有人都答完或放棄這段才會播下一段。整組歌結束比總分。
- **對戰 PK**：每個人 10,000 血，歌**沒有上限**，一直出題直到只剩一個人。各自作答，答完就進下一首。每首拿到的分數可以選擇：
  - **攻擊**：從某個對手的血量扣掉這些分數
  - **回血**：補到自己身上（最多回到 10,000）

  8 秒內沒選會自動攻擊血量最高的對手。血量歸 0 就出局，最後還站著的人獲勝（其他人離開也算）。

## 需要什麼

- 每位玩家都要有 **Spotify Premium**。
- 電腦版的 **Chrome、Edge 或 Firefox**。Spotify 播放需要瀏覽器支援 Widevine 數位版權保護；有些內嵌瀏覽器（例如某些 App 內建的瀏覽器）不支援，網站會提示換瀏覽器。
- 一個 Spotify Developer App（免費，下面有步驟）。

## 在自己電腦上跑

```
python -m http.server 8000 --bind 127.0.0.1
```

然後打開 <http://127.0.0.1:8000/>。
一定要用 `127.0.0.1`，不要用 `localhost`，Spotify 不接受 `localhost` 當 Redirect URI。

### 示範模式

打開 <http://127.0.0.1:8000/?demo> 可以不登入 Spotify 直接試玩整個流程（包括多人房間）。示範模式不會播放任何聲音，只是用來測試介面和計分。

## 設定 Spotify App（只要做一次）

1. 到 <https://developer.spotify.com/dashboard> 登入，按 **Create app**。
2. 名稱、說明隨便填。
3. **Redirect URIs** 加上你要用的網址（結尾的 `/` 也要一樣）：
   - 本機：`http://127.0.0.1:8000/`
   - GitHub Pages：`https://<你的帳號>.github.io/<repo 名稱>/`
4. 「Which API/SDKs are you planning to use?」勾 **Web API** 和 **Web Playback SDK**，存檔。
5. 到 App 的 **Settings** 複製 **Client ID**。
6. 到 **User Management** 加入要一起玩的朋友（填他們 Spotify 帳號的 email）。Personal App 最多只能加 5 個人，沒加入的人登入會看到 403。

## 部署到 GitHub Pages

1. 把這個資料夾推上 GitHub。
2. 打開 `js/config.js`，把 Client ID 填進 `CLIENT_ID`，朋友就不用自己貼：

   ```js
   export const CLIENT_ID = '你的 Client ID';
   ```

   Client ID 不是秘密，可以公開。**不要**把 Client Secret 放進任何檔案，這個網站用 PKCE 登入，根本用不到它。
3. Repo 的 **Settings → Pages**，Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾 `/ (root)`。
4. 等網址出現後，把 `https://<你的帳號>.github.io/<repo 名稱>/` 加到 Spotify App 的 Redirect URIs。
5. 把網址傳給已經加進 User Management 的朋友就可以玩了。

## 專案結構

```
index.html            頁面骨架
css/style.css         樣式
assets/               Spotify 標誌
js/
  main.js             畫面切換、主選單、房間、結果
  game.js             單人 / 對戰 PK 的流程、悠閒 PK 的流程
  round.js            一首歌的狀態：分段播放、搶答、跳過、猜歌
  view.js             遊戲畫面：時間軸、視覺效果、加分題、揭曉、攻擊選單
  party.js            多人房間（PeerJS）與房主邏輯
  spotify.js          登入（PKCE）、Web API、Web Playback SDK 播放器、示範模式播放器
  scoring.js          計分、冷門倍率、題庫整理、愛粉程度等級
  data.js             專輯、歌曲、Spotify 曲目 ID、播放次數
  config.js           部署設定（Client ID、PeerJS 伺服器）
  util.js             小工具
```

題庫是 16 張錄音室專輯，加上 13 首專輯以外的熱門歌（霍元甲、千山萬水、天地一鬥⋯），共 191 首。右上角的設定可以只選某幾張專輯出題。

## 多人連線怎麼運作

沒有後端伺服器。房間用 [PeerJS](https://peerjs.com/) 讓瀏覽器之間直接連線（WebRTC），PeerJS 的免費公用伺服器只負責讓雙方找到彼此。
房主的瀏覽器就是這局的伺服器，房主關掉網頁遊戲就會結束。想用自己的 PeerJS 伺服器可以在 `js/config.js` 設定 `PEER_SERVER`。

連線只傳遊戲資料（第幾首、第幾段、分數、血量），不傳任何音樂。

## 依照 Spotify 開發者規範

- 用 Authorization Code + **PKCE** 登入，沒有 Client Secret；token 存在瀏覽器的 localStorage，會自動更新，更新失敗就請使用者重新登入。
- 權限只要求播放需要的：`streaming user-read-email user-read-private user-modify-playback-state`。
- Web API 只用到 `PUT /me/player/play`，其他播放控制都透過 Web Playback SDK。
- 片段用音量開關控制：不該出聲的時候播放器一律是靜音，所以倒數時不會漏音，片段也不會多播一點。
- 遇到 429：`QUOTA_EXCEEDED` 直接停止、不重試；其他 429 依 `Retry-After` 等待後重試。403 會顯示清楚的原因（不是 Premium、沒被加進 User Management 等）。
- 專輯封面照原樣顯示：不裁切、不模糊、不疊字、不做動畫，圓角 8px；歌名、歌手、專輯名稱照 Spotify 提供的顯示；每首歌都附 Spotify 標誌和「在 Spotify 開啟」連結。
- 不下載、不錄製、不快取任何音樂；不把 Spotify 的內容拿去訓練任何模型。
- Personal App 只能非商業、自己和最多 5 位朋友使用。要給更多人用需要向 Spotify 申請：<https://developer.spotify.com/documentation/web-api/concepts/quota-modes>
- 完整條款：<https://developer.spotify.com/terms>

## 授權

程式碼以 MIT 授權釋出（見 [LICENSE](LICENSE)）。
歌曲、專輯封面、歌名等內容的權利屬於原權利人，透過 Spotify 提供。本專案與 Spotify、周杰倫及其唱片公司沒有任何關係。
