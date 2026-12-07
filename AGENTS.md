# 欠款帳本開發指引

- 維護繁體中文的一頁式欠款帳本。每人一筆目前金額，新增金額時累加到該人物的金額與全部欠款總額。
- 使用 Firebase Authentication 的 Google 登入。虛擬人物保留在原本的 `users/{uid}/people/{id}`，只有本人能存取。
- 登入狀態由 Firebase Authentication 保留在瀏覽器。帳本必須等驗證完成才顯示，切換帳號或登出時同步清除頁面上的私人資料。
- 共享邀請以已驗證的 Google 信箱辨識對方，接受後才將對方 UID 加入 `sharedDebts` 的成員。轉換既有虛擬人物及解除共享時，以 Firestore 交易更新金額與關聯。上線共享功能前，同步發佈新版 `firestore.rules`。
- 發送修改前執行 `npm run check`。首次使用此檢出目錄時設定 `git config core.hooksPath .githooks`，讓每次推送自動檢查即將推送的版本。
- Lint 和格式規則沿用 VS Code 使用者全域設定。所有文字檔維持 LF。
- 功能修改後執行 `npm run build`。Firebase Web 設定放在本機 `.env.local` 或 Cloudflare 的建置變數。
- PWA 的 Service Worker 由 Vite 建置產生。離線快取限本專案的靜態資源，帳款與登入請求維持連線處理。用 `npm run preview` 驗證正式建置的安裝與離線行為。
