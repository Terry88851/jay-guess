// 部署設定
// 把你在 Spotify Developer Dashboard 建立的 App 的 Client ID 填在這裡，
// 朋友打開網站就不用自己輸入。Client ID 不是秘密，可以放在公開的 GitHub。
// （千萬不要放 Client Secret——這個網站用不到它。）
// 留空的話，網站會請使用者自己貼上 Client ID。
export const CLIENT_ID = '';

// 舊設定（以前多人房間用 PeerJS），已經不用了。
// 留著是因為瀏覽器可能還快取著舊的 party.js，少了它整個網站會載入失敗。
// 多人連線用的伺服器寫在 js/party.js 的 BROKERS。
export const PEER_SERVER = null;
