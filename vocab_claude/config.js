/*
 * 網站設定（老師部署時只需要改這個檔案）
 * 修改後 commit 到 GitHub，GitHub Pages 約 1 分鐘後更新。
 */
window.APP_CONFIG = {
  // 1) 你的 Cloudflare Worker 網址（部署方式見 README「步驟 2」）。
  //    有填：YouTube 字幕與新聞網頁都經由你自己的 Worker 抓取，最穩定。
  //    空白：改用下面的公共代理，能不能抓到要看運氣。
  //    例：'https://en-reading-proxy.你的帳號.workers.dev'
  WORKER_URL: 'https://claudevocab.soccerbay.workers.dev',

  // 2) 沒有 Worker 時依序嘗試的公共 CORS 代理（第三方服務，可能隨時失效或限流）。
  PUBLIC_PROXIES: [
    'https://api.allorigins.win/raw?url=',
    'https://api.codetabs.com/v1/proxy?quest=',
    'https://corsproxy.io/?url='
  ],

  // 3) 新聞網頁抓不到時，改用 Jina Reader（r.jina.ai，免金鑰，每個 IP 每分鐘 20 次）。
  USE_JINA_READER: true,

  // 4) AI（Google Gemini）— 選用功能：
  //    - 影片抓不到字幕時，請 AI 聽寫影片（不是原字幕，會標示「AI 聽寫」）
  //    - 單字卡上的「AI 解析」：依照句子說明這個字的意思與文法
  //    GEMINI_VIA_WORKER: true 代表金鑰放在 Worker 的祕密變數（學生不用輸入），見 README。
  //    ALLOW_STUDENT_KEY: true 代表學生也可以在「設定」貼上自己的金鑰（只存在自己的瀏覽器）。
  GEMINI_VIA_WORKER: false,
  ALLOW_STUDENT_KEY: true,
  GEMINI_MODELS: ['gemini-flash-latest', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash'],

  // 5) 逐句中譯：沒有 Worker 也沒有 AI 時，會改用免費的 MyMemory 翻譯。
  //    匿名使用每天每個 IP 約 5,000 字元（全校共用一個對外 IP 時很快就會用完），
  //    填一個 email 可提高到每天約 50,000 字元。
  TRANSLATE_EMAIL: '',

  // 6) 瀏覽器裡最多保留幾篇「最近閱讀」
  MAX_SAVED_ARTICLES: 20
};
