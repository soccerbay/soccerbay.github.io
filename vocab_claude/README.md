# 讀英文．存單字

給高中生用的英文閱讀網站，手機、平板優先。

1. **選一種來源**：YouTube 網址、英文新聞網址、拍照（或選照片），也可以直接貼上文字。
2. **逐句閱讀**：文章自動拆成一句一句。名詞、動詞、形容詞、副詞都可以點。
3. **單字卡**：大考中心詞彙表級別（Level 1～6）、原形、音標、中文釋義、三態與其他詞形變化、字族（附各字的級別）、單字文法句型，以及這個字在本句的用法（被動語態、完成式、不定詞、比較級…）。
   閱讀畫面上方會顯示整篇文章的**單字難度分布**，也可以把 Level 4 以上或詞彙表以外的字標出來。
4. **勾選**單字和文法，產生 **Word 講義**（單字表、文法重點、可選附全文），網頁上就能預覽，也能下載。

整個網站都是靜態檔案，可以直接放在 **GitHub Pages**。學生只要打開網址就能用，不用安裝、不用登入。閱讀紀錄與單字本存在學生自己的瀏覽器裡。

---

## 運作方式

| 功能 | 在哪裡處理 | 需要網路服務嗎 |
|---|---|---|
| 斷句、詞性標記 | 學生的瀏覽器（compromise） | 不需要 |
| 字典：中文釋義、詞形變化、字族、動詞句型 | 瀏覽器讀 `data/dict/`（9.7 MB，依字首分成 579 個小檔，點到才下載） | 不需要 |
| 大考級別、難度分布 | 瀏覽器讀 `data/levels.json`（約 6,000 個詞彙加上變化形，共 17,177 筆） | 不需要 |
| 單字文法句型 | 瀏覽器讀 `data/grammar.tsv`（老師可自行編輯） | 不需要 |
| 照片文字辨識 | 瀏覽器（Tesseract.js，模型放在 `vendor/tesseract/`） | **不需要，照片不會上傳** |
| Word 講義產生與預覽 | 瀏覽器（docx、docx-preview） | 不需要 |
| 朗讀 | 瀏覽器內建語音 | 不需要 |
| **YouTube 字幕、新聞網頁** | 需要「代理」幫忙抓（見下一節） | 需要 |
| AI 解析、AI 聽寫（選用） | Google Gemini | 需要金鑰 |

### 為什麼抓 YouTube 和新聞需要「代理」？（CORS 研究結論）

瀏覽器有個安全規則叫 CORS：放在 `你的帳號.github.io` 的網頁，**不能直接讀取** `youtube.com` 或 `bbc.com` 的內容，除非對方網站允許，而它們不允許。這是瀏覽器規定的，GitHub Pages 本身沒辦法改。

伺服器對伺服器的請求不受 CORS 限制，所以做法是放一個小小的「代理」在中間：

```
學生的手機（GitHub Pages 網頁）
   │  GET https://你的worker.workers.dev/yt?v=影片ID     ← Worker 有加 CORS 標頭，瀏覽器允許
   ▼
Cloudflare Worker（免費方案，worker/worker.js）
   │  伺服器對伺服器，不受 CORS 限制
   ▼
YouTube／新聞網站
```

網站會依序嘗試：

1. **你自己的 Cloudflare Worker**（`config.js` 的 `WORKER_URL`）：最穩定，強烈建議設定。
2. **公共 CORS 代理**（allorigins、codetabs、corsproxy.io）：免設定，但它們是第三方服務，常常限流或失效。
3. 新聞文章還會再試 **Jina Reader**（`r.jina.ai`，免金鑰，每個 IP 每分鐘 20 次）。
4. YouTube 都抓不到時，畫面會提供：**AI 聽寫**（有設定 Gemini 才會出現），或請學生**貼上 YouTube 的轉錄稿**（網站看得懂「時間一行、字幕一行」的格式，會保留時間）。

### YouTube 字幕要先知道的事

- 字幕選擇順序：**手動上傳的英文字幕 → YouTube 自動產生的英文字幕**。其他語言自動翻譯成英文的字幕不採用（那不是影片裡說的話）。
- Worker 的做法和 Python 套件 `youtube-transcript-api` 1.2.x 相同：讀影片頁面取得 InnerTube 金鑰 → 用 Android 用戶端向 `/youtubei/v1/player` 要字幕清單 → 下載 `json3` 格式字幕。
- **YouTube 會刁難雲端主機的 IP**（AWS、Google Cloud 等常被要求「證明你不是機器人」）。Cloudflare 的 IP 有時也會被擋，所以 Worker **不保證每支影片都抓得到**。被擋時網頁會清楚說明原因，並提供 AI 聽寫或貼上轉錄稿兩個備案。
- YouTube 改版時，通常只需要更新 `worker/worker.js` 最上面的 `INNERTUBE_CLIENTS`（可參考 `youtube-transcript-api` 或 `yt-dlp` 最新版本的設定）。
- 自動字幕常常沒有標點。網站會依停頓與長度切成 12～24 字左右的片段，片段旁邊有 ▶ 時間，點了會從那裡播放影片。

---

## 部署步驟

### 步驟 1：放到 GitHub Pages（約 5 分鐘）

1. 在 GitHub 建一個新的 repository，例如 `en-reading`（Public）。
2. 把這個資料夾裡的**所有檔案**上傳到 repository 根目錄（網頁上可以直接拖曳整個資料夾；也可以用 git）。
   - 記得包含 `.nojekyll` 這個隱藏檔，它讓 GitHub Pages 原封不動地提供檔案。
   - `tools/` 和 `worker/` 不上傳也可以，但留著方便以後維護。
3. 到 repository 的 **Settings → Pages**：Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾選 `/ (root)`，按 Save。
4. 等 1～2 分鐘，網址會是 `https://你的帳號.github.io/en-reading/`。

這時候**照片、貼上文字**已經可以完整使用；YouTube 和新聞會試公共代理，能不能抓到要看運氣。

### 步驟 2：部署 Cloudflare Worker（約 10 分鐘，強烈建議）

Cloudflare Workers 的免費方案每天有 10 萬次請求，一個班級、甚至一整個學校都綽綽有餘。

**用網頁後台（不需要安裝任何東西）：**

1. 註冊／登入 <https://dash.cloudflare.com>。
2. 左側選 **Workers & Pages** → **Create** → 選建立 Worker（Hello World 範本即可），名稱例如 `en-reading-proxy` → Deploy。
3. 部署完按 **Edit code**，把編輯器裡的程式全部刪掉，貼上 `worker/worker.js` 的內容 → **Deploy**。
4. 到這個 Worker 的 **Settings → Variables and Secrets**，新增：
   - `ALLOWED_ORIGINS`（Text）＝ `https://你的帳號.github.io`（只填網域，不要加 `/en-reading`）。這樣別人的網站就不能盜用你的 Worker。
5. 打開 `https://en-reading-proxy.你的子網域.workers.dev/health`，看到 `{"ok":true,...}` 就成功了。
6. 回到 GitHub，編輯 `config.js`，把網址填進 `WORKER_URL`：

   ```js
   WORKER_URL: 'https://en-reading-proxy.你的子網域.workers.dev',
   ```

   Commit 後約 1 分鐘生效。

**或用指令（會用 Node.js 的話）：**

```bash
cd worker
# 先把 wrangler.toml 的 ALLOWED_ORIGINS 改成你的網址
npx wrangler login
npx wrangler deploy
```

> 小技巧：還沒改 `config.js` 前，可以在網址後面加 `?worker=你的Worker網址` 先測試，例如
> `https://你的帳號.github.io/en-reading/?worker=https://en-reading-proxy.xxx.workers.dev`

### 步驟 3（選用）：開啟 AI 功能

AI 功能有兩個：

- 單字卡上的 **「AI 解析這個字在本句的用法」**：依照句子說明意思、文法角色、句型，再給一個新例句。
- YouTube 抓不到字幕時，**AI 聽寫影片**（Google 的伺服器直接讀 YouTube，不會被擋。結果會標示「AI 聽寫，非原字幕」）。

兩種開法，擇一即可：

| 方式 | 設定 | 誰付費／用量 |
|---|---|---|
| **A. 老師統一提供**（學生不用做任何事） | 在 Worker 的 Variables and Secrets 新增 **Secret** `GEMINI_API_KEY`，然後在 `config.js` 設 `GEMINI_VIA_WORKER: true` | 用老師的金鑰額度。建議在 Google AI Studio 設定用量上限 |
| **B. 學生各自提供** | `config.js` 保持 `ALLOW_STUDENT_KEY: true`（預設）。學生在「設定」貼上自己的金鑰 | 各自的額度。金鑰只存在學生自己的瀏覽器 |

金鑰在 <https://aistudio.google.com/apikey> 申請。**不要**把金鑰直接寫進 `config.js`：GitHub Pages 是公開的，任何人都看得到。

Gemini 的模型名稱會隨版本更新，`config.js` 的 `GEMINI_MODELS` 會依序嘗試，第一個是 `gemini-flash-latest`（Google 提供的「最新版」別名）。

---

## 大考中心《高中英文參考詞彙表》

級別資料來自大考中心《高中英文參考詞彙表》（111 學年度起適用）。程式從 PDF 的「依字母排序」區抽出 6,012 個詞條（每級 1,002 個），展開成 6,205 個單字，再和「依級別排序」區逐一核對級別，兩區一致。

網站怎麼用這份表：

- **單字卡**：顯示「大考 Level N」，詞類改用詞彙表的標示（例：broadcast v./n.，常用的詞類在前）。
  - 詞彙表依編輯原則不另列的規則衍生字（-ly 副詞、-ness 名詞、-less 形容詞、un-／in- 否定字首、re- 動詞），會顯示原字的級別並註明「由 happy 衍生」。
  - 詞彙表另外列出、意思不同的 -ing／-ed 形容詞（promising、learned），會直接顯示它本身，並註明是哪個動詞的變化形。
  - 斜線同組詞（actor/actress、bicycle/bike、railroad/railway）列在「大考詞彙表同組詞」。
  - 附錄的星期、月份、國名、洲名、宗教可以點，卡片標示「大考附錄」。
  - 不在表上的字標示「大考詞彙表以外」。
- **字族**：每個字後面附級別（例：intention L4）。詞彙表的 accomplish(ment)、argue(argument) 這類配對也補進字族。
- **閱讀畫面**：統計文中不重複的實詞落在哪些級別（Level 1–2／3–4／5–6／表外），可以用來挑適合學生程度的文章。「標示級別」可以在 Level 4 以上（或只有表外）的字旁邊標出級別數字。
- **Word 講義**：每個單字標示級別，標題下方附上全文的難度分布。

補齊的詞彙：原本的離線字典有 37 個詞彙表單字查不到或沒有自己的釋義，例如 core、north、conservative、polish、creator、café、T-shirt、TV、a.m.、Mr.、gloves、wages。原因有兩個：ECDICT 有些常用字只收大寫開頭的寫法（Conservative、CORE、North），以及帶重音符號的字（café、fiancé）。現在全部補齊，詞彙表上 6,189 個不重複的單字都查得到中文釋義。同樣的修正也讓另外約 8,700 個只收大寫寫法的常見字進了字典。

著作權：詞彙表著作權屬財團法人大學入學考試中心基金會所有，僅供非營利目的使用，轉載請註明出處。網站頁尾與 Word 講義都已註明出處。若要用於營利目的，須事先取得大考中心書面同意。

詞彙表改版時，用新的 PDF 重新產生：

```bash
pip install pdfplumber
python tools/parse_ceec.py 高中英文參考詞彙表.pdf   # 產生 tools/ceec_list.tsv、tools/ceec_appendix.tsv
python tools/build_dict.py ecdict.csv               # 重建 data/dict/ 與 data/levels.json
```

## 老師可以調整的地方

| 想改什麼 | 改哪個檔案 |
|---|---|
| Worker 網址、公共代理、AI 開關 | `config.js` |
| **單字文法句型**（例如加上 `rely on + N`） | `data/grammar.tsv`：每列「單字原形 ⇥ 句型 ⇥ 中文說明」。可以直接在 GitHub 網頁上編輯 |
| 字典內容、大考級別（重建） | `tools/parse_ceec.py`、`tools/build_dict.py`（說明寫在檔案開頭） |
| 顏色、字體 | `css/style.css` 最上面的變數 |

句型表目前收錄 547 條高中常考句型（353 個單字）：動詞 + to V／V-ing、意思不同的 remember／stop／try、使役與感官動詞、連綴動詞、suggest／insist 的原形動詞、形容詞 + 介系詞、名詞 + to V／介系詞、不可數名詞、否定副詞倒裝等。句型表沒有的動詞，會改顯示 WordNet 的動詞句型（比較籠統，卡片上會註明）。

更新字典或程式後，如果學生看到的還是舊版，把 `sw.js` 第一行的 `VERSION` 改一下（例如改日期）。

### 分享連結

在網址後面加參數，學生打開就直接載入，方便貼到 Classroom 或 LINE：

- YouTube：`https://你的帳號.github.io/en-reading/?yt=https://www.youtube.com/watch?v=影片ID`
- 新聞：`https://你的帳號.github.io/en-reading/?url=https://www.bbc.com/news/...`

（網址參數裡的網址最好先經過 URL 編碼；大部分情況直接貼也能用。）

---

## 隱私

- 照片在學生裝置上辨識，不會上傳。
- 閱讀紀錄、單字本、設定、AI 金鑰都只存在學生自己的瀏覽器（localStorage），可以在「設定」一鍵清除。
- 透過 Worker 抓網頁時，Worker 只是轉送，不記錄內容（Cloudflare 會有一般的請求紀錄）。

## 已知限制

- YouTube 字幕：雲端 IP 可能被 YouTube 擋（見上文），沒有英文字幕的影片只能用 AI 聽寫或貼轉錄稿。
- 新聞：需要登入、付費牆、或完全由 JavaScript 產生內容的網站抓不到內文，可以改用「貼上文字」。
- 照片辨識：英文印刷體效果好；手寫、彎曲的書頁、光線太暗效果差。辨識後會先讓學生校對。
- 「本句用法」與句型的「本句」標記是規則判斷，大多正確，但不保證百分之百。
- 字族由 WordNet 衍生關係與字尾規則自動產生，偶爾會漏掉或多出不常用的字。

## 檔案結構

```
index.html, css/, js/          網站本體
config.js                      老師設定
data/dict/*.json               離線字典（依字首分片）
data/grammar.tsv               單字文法句型表
data/levels.json               大考級別索引
tools/ceec_list.tsv            從 PDF 抽出的大考詞彙表（詞條、單字、詞類、級別）
vendor/                        第三方函式庫（compromise、Readability、docx、docx-preview、JSZip、Tesseract.js）
sw.js, manifest.webmanifest    離線快取，手機可「加到主畫面」
worker/worker.js               Cloudflare Worker（代理）
tools/build_dict.py            重建字典的程式
THIRD_PARTY_NOTICES.md         第三方授權
```

## 本機測試

```bash
python3 -m http.server 8000
# 打開 http://localhost:8000
```

（直接雙擊 `index.html` 不行，瀏覽器不允許 `file://` 載入模組與字典。）
