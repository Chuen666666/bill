# 欠款帳本開發指引

- 維護繁體中文的一頁式欠款帳本。每人一筆目前金額，新增金額時累加到該人物的金額與全部欠款總額。
- 使用 Firebase Authentication 的 Google 登入。Firestore 資料存於 `users/{uid}/people/{id}`，規則限制為各帳號本人存取。
- 發送修改前執行 `npm run check`。首次使用此檢出目錄時設定 `git config core.hooksPath .githooks`，讓每次推送自動檢查即將推送的版本。
- Lint 和格式規則沿用 VS Code 使用者全域設定。所有文字檔維持 LF。
- 功能修改後執行 `npm run build`。Firebase Web 設定放在本機 `.env.local` 或 Cloudflare 的建置變數。
- PWA 的 Service Worker 由 Vite 建置產生。離線快取限本專案的靜態資源，帳款與登入請求維持連線處理。用 `npm run preview` 驗證正式建置的安裝與離線行為。
