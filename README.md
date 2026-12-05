# RO Survivors 網頁版

RO Survivors 是一款受《Ragnarok Online》啟發的生存動作遊戲。選擇職業、迎戰一波波怪物，並在升級時挑選技能。這個版本可直接在瀏覽器用訪客模式單機遊玩，免安裝、免註冊。

**[開始遊戲（原專案網頁版）](https://unknown-ai-game.github.io/ro-survivors-github-page/)**

## 遊玩方式

1. 開啟網頁後等素材載入，按「開始遊戲」，選擇職業並建立角色。
2. 進入普隆德拉的噴泉廣場，靠近遠征隊長並與他交談。
3. 選擇第一關「普隆德拉原野」，按「出發」並確認難度。
4. 戰鬥中攻擊和技能會自動施放。移動角色避開怪物，升級時選擇要新增或強化的技能。

電腦可用 `WASD`、方向鍵或點擊地面移動，靠近 NPC 後按空白鍵交談。手機可用觸控搖桿移動。

## 存檔

角色和進度會儲存在瀏覽器的本機儲存空間（Local Storage）。重開機後，用同一個瀏覽器設定檔開啟相同網址即可繼續遊玩。存檔會在清除網站資料時移除，換瀏覽器或裝置時也會使用各自的存檔。

## Fork 後發布自己的網頁版

用 GitHub 網頁介面就能完成。這個儲存庫已包含部署工作流程，訪客模式會直接在你的 Pages 網址運作。

### 1. 建立自己的 fork

1. 在右上角按 **Fork**。在 **Owner** 選自己的帳號，**Repository name** 可保留原名或改名。
2. 保留 **Copy the main branch only** 即可，然後按 **Create fork**。接下來都在左上角顯示你帳號名稱的那份儲存庫操作。

![GitHub 儲存庫右上角的 Fork 按鈕](https://docs.github.com/assets/cb-34352/images/help/repository/fork-button.png)

### 2. 設定 GitHub Pages

1. 在你的 fork 上方按 **Settings**，再從左側選單點 **Pages**。
2. 在 **Build and deployment** 底下打開 **Source** 選單，選 **GitHub Actions**。
3. 如果 GitHub 顯示工作流程範本，直接到下一步使用儲存庫已附的部署流程。 [GitHub Pages 設定說明](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site#publishing-with-a-custom-github-actions-workflow)

![GitHub 儲存庫上方的 Settings 分頁](https://github.com/user-attachments/assets/d8148cc3-a834-4b39-905b-039ae3b50829)

### 3. 執行第一次部署

1. 在你的 fork 上方按 **Actions**。如果 GitHub 跳出啟用工作流程的提示，按畫面上的啟用按鈕。
2. 在左側選 **Deploy RO Survivors to GitHub Pages**，再按列表上方的 **Run workflow**。
3. 在 **Branch** 選你的預設分支，通常是 `main`，再按彈出選單中的綠色 **Run workflow**。
4. 點開新出現的執行紀錄，等 **deploy** 出現綠色勾勾。 [手動執行工作流程說明](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

![GitHub Actions 工作流程頁面的 Run workflow 按鈕](https://github.com/user-attachments/assets/b7becc22-3672-4d46-9baa-934d7260cc50)

### 4. 開啟自己的遊戲網址

部署成功後，回到 **Settings → Pages**，按 **Visit site**。如果沿用原儲存庫名稱，網址通常會是 `https://你的帳號.github.io/ro-survivors-github-page/`。改名後，網址最後一段會使用新的儲存庫名稱。 [查看已發布網站的說明](https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site#viewing-your-published-site)

![GitHub Pages 發布成功後的網站網址和 Visit site 按鈕](https://github.com/user-attachments/assets/61e44a0a-001b-435a-8226-959319f3d812)

以後把遊戲檔案的更新推到預設分支，就會自動重新部署。如果原本就有一份較舊的 fork，可以先在 fork 首頁用 **Sync fork** 更新，再執行第一次部署。 [同步 fork 的說明](https://docs.github.com/en/pull-requests/how-tos/work-with-forks/syncing-a-fork)

### 部署卡住時

- **找不到 Run workflow**。先確認在自己的 fork 裡，Actions 已啟用，而且點進了 **Deploy RO Survivors to GitHub Pages** 的頁面。
- **部署顯示 Skipped**。回到 **Run workflow**，選預設分支再執行一次。
- **部署失敗**。在 **Actions** 點進最新的執行紀錄，展開 **deploy** 查看失敗步驟，並確認 **Settings → Pages → Source** 已選 **GitHub Actions**。
- **部署成功但網站暫時顯示 404**。等幾分鐘後，從 **Settings → Pages → Visit site** 再開一次。

[Fork 說明](https://docs.github.com/en/pull-requests/how-tos/work-with-forks/fork-a-repo)
