# 欠款帳本

繁體中文欠款帳本。在「新增記錄」點上方一列的頭像與名字，即可查看目前金額並新增記錄。可用同一列的「新增人物」建立從 0 元開始的虛擬或 Google 共享人物。

金額使用新台幣，支援最多兩位小數。正數代表我欠對方，負數代表對方欠我。新增及修正金額時可輸入四則算式，依括號與先乘除後加減計算，例如 `(100 + 20) / 8 + 3`。手機可用金額欄下方的數字與運算鍵。總覽分別列出我欠對方、對方欠我及金額為 0 的人物。

總覽上方顯示欠款淨額。紅色正數表示我欠得較多，綠色負數表示對方欠我較多，灰色表示淨額為 0。

## 選擇人物類型

- **虛擬人物**是自己的私人帳目。金額結清後，人物仍可選取並新增記錄。
- **綁定 Google**會針對指定的 Google 信箱建立邀請。將連結傳給對方，對方用該帳號登入並接受後，雙方就能看到並編輯同一筆金額。再次加入同一信箱的金額會累加到同一筆共享欠款。
- 既有虛擬人物可從修正金額視窗選擇「綁定 Google 帳號」，原金額會轉入共享。同一筆共享欠款在雙方帳本會顯示相反的正負號。
- 發起者可在共享設定更換 Google 帳號。人物名稱和餘額會保留，原帳號會立即失去存取權，新帳號接受邀請後即可查看及修改金額。
- 共享金額設為 0 後，雙方仍可查看並繼續編輯。發起者可取消尚未接受的邀請或解除共享，未結清金額會回到發起者的私人帳本。

## 本機開發

需要 Node.js 24.12 以上、npm 和 Git。`.node-version` 指定 Cloudflare Workers Builds 使用 Node.js 24。

```sh
npm ci
npm run dev
```

開啟終端顯示的本機網址。完成 Firebase 設定後，可用 Google 登入查看帳本。未登入時只顯示登入入口。

登入狀態保留在目前的瀏覽器或 PWA，關閉再開仍可使用。手動登出、清除網站資料或 Firebase 要求重新驗證時，需要再次登入。[Firebase 登入狀態說明](https://firebase.google.com/docs/auth/web/auth-state-persistence)

外觀預設跟隨系統。登入後可點頁首的太陽或月亮圖示切換淺色或深色，選擇會保留在目前的瀏覽器。

點左上角的 Google 頭像即可更改帳本暱稱或登出。暱稱會儲存在帳本的 Firebase 個人資料，並用於之後建立的共享邀請。既有邀請及共享欠款保留建立時的名稱。[Firebase 個人資料說明](https://firebase.google.com/docs/auth/web/manage-users#update_a_users_profile)

## 安裝帳本

- Chrome 或 Edge 可從網址列的安裝圖示或瀏覽器選單安裝。Android 可從瀏覽器選單的「安裝應用程式」或「新增至主畫面」安裝。
- iPhone 或 iPad 可在 Safari 的分享選單選擇「加入主畫面」。若有「開啟為網頁 App」選項，請將它開啟。[Apple 安裝說明](https://support.apple.com/guide/iphone/iphea86e5236/ios)
- 網站連線開啟一次後，可以離線開啟介面。帳本頁面維持開啟時，可查看本次已載入的資料。載入私人帳款、Google 登入和儲存仍需連線。

本機驗證安裝或離線功能時，執行 `npm run build` 後再執行 `npm run preview`。

## 設定 Firebase

1. 建立 Firebase 專案並註冊 Web App。啟用 Authentication 的 Google 登入方式和 Cloud Firestore。
2. 將 `.env.example` 複製成 `.env.local`，填入 Firebase Web App 的 `apiKey`、`authDomain`、`projectId` 與 `appId`。完成後重新啟動開發伺服器。
3. 到 Authentication 的授權網域加入 `localhost` 和 `bill.chuen666666.com`。
4. 在 Firestore 的 Rules 頁面發佈本專案的 `firestore.rules`，或由已登入 Firebase CLI 的開發者執行 `firebase deploy --only firestore:rules --project PROJECT_ID`。

共享功能或金額格式變更上線前也需先發佈新版規則。規則會檢查受邀者已驗證的 Google 信箱，接受後才會開放共享金額給雙方。

Firebase Web 設定位於瀏覽器端。帳本的資料存取由 Firebase Authentication 與 Firestore 規則控管。Google 登入走 Firebase 提供的彈出式登入視窗。[Google 登入文件](https://firebase.google.com/docs/auth/web/google-signin) · [Firestore 規則文件](https://firebase.google.com/docs/firestore/security/get-started)

## Git 與推送前檢查

```sh
git config core.hooksPath .githooks
npm run format
npm run check
npm run build
```

推送前的 Git hook 會對要推送的提交執行 lint、格式及 LF 檢查。檢查程式讀取 VS Code 的使用者 `settings.json`，使用已安裝的 Prettier 擴充套件格式化 HTML、JavaScript 和 JSON，依相同的使用者設定執行 Markdown lint、CSS 格式和診斷，以及 JSONC 格式。JavaScript 也會執行語法檢查。非預設安裝或使用特定 Profile 時，可用 `VSCODE_USER_SETTINGS` 與 `VSCODE_EXTENSIONS_DIR` 指定位置。

建立 GitHub 倉庫後，加入遠端並推送本機 `main`。

```sh
git remote add origin REPOSITORY_URL
git push -u origin main
```

## Cloudflare 部署

1. 在 Cloudflare Workers Builds 連結 GitHub 倉庫，指定 `main` 為正式分支。
2. 將 `.env.example` 中的四個變數填到 Cloudflare 的建置環境。
3. 建置指令設為 `npm run build`。部署指令用 `npx wrangler deploy`。Wrangler 設定會發布 `dist/` 的靜態檔案並掛上 `bill.chuen666666.com`。
4. 確認 `chuen666666.com` 位於部署使用的 Cloudflare 帳號中。部署完成後，以正式網域驗證 Google 登入與新增金額。

[Workers Builds 設定](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) · [Cloudflare 靜態資產](https://developers.cloudflare.com/workers/static-assets/)
