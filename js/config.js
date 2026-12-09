// 部署設定
// 把你在 Spotify Developer Dashboard 建立的 App 的 Client ID 填在這裡，
// 朋友打開網站就不用自己輸入。Client ID 不是秘密，可以放在公開的 GitHub。
// （千萬不要放 Client Secret——這個網站用不到它。）
// 留空的話，網站會請使用者自己貼上 Client ID。
export const CLIENT_ID = '';

// 多人房間用 PeerJS（瀏覽器之間直接連線）。null = 使用 PeerJS 免費的公用伺服器。
// 想用自己的伺服器可以改成 { host: 'your.server', port: 443, path: '/', secure: true }
export const PEER_SERVER = null;
