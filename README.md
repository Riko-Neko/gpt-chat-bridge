# gpt-chat-bridge

**國語** · [粵語](README.zh-HK.md) · [English](README.en.md)

讓 Codex、Claude Code 等寫程式的 agent 用你自己的 ChatGPT 訂閱，呼叫網頁版的一般 ChatGPT（Chat 分頁），並把回覆以 Markdown 文字取回。

用 ChatGPT 帳號登入的 Codex CLI 叫不到 Chat 分頁的模型（`chat-latest` 會回報 not supported）。這個工具在背景用一個你已登入的 Chrome 開啟一般 Chat，替 agent 提問並讀回答覆。適合起草、改寫、彙整、評論，或需要「第二意見」的情境。

## 讓 agent 自行安裝

把下面這句話傳給你的 agent：

> 安裝 https://github.com/Riko-Neko/gpt-chat-bridge ，依照儲存庫裡 AGENTS.md 的步驟進行。

Agent 會自行完成以下幾步：
- clone 到 `~/.local/share/gpt-chat-bridge/app`；
- 執行 `install.sh`，裝好相依套件、`gpt-chat` 指令、技能（skill）和 MCP 伺服器；
- 用 `gpt-chat --check` 確認狀態。

唯一需要你親自做的是**第一次登入**：執行 `gpt-chat --setup`，在跳出的 Chrome 裡登入 ChatGPT、選好一般 Chat，然後讓它留在背景執行。Agent 不會、也不應該替你登入。

## 功能

- **MCP 工具 `gpt_chat(prompt, conversation_id=None, files=None)`，同時提供 `gpt-chat` 指令。** 裝好後不必重新啟動 agent，就能直接使用指令。
- **接續對話。** 回覆結尾附上 `[conversation_id: …]`，把它傳回去就會在同一個對話裡繼續，ChatGPT 看得到先前的內容。
- **附件。** 最多 10 個本機檔案，每個不超過 50 MB，例如圖片、PDF、文件、程式碼或資料檔。上傳時不會跳出系統的檔案選擇視窗。必須所有附件都處理完成才會送出：任何一個被拒、處理不完或數量不符，就整則不送。偶爾有檔案卡在「處理中」，會自動移除並重傳一次。明顯的憑證和私鑰（例如 `~/.ssh`、`.env`、`*.pem`）一律拒絕上傳。
- **完整輸出後才讀取。** 等 ChatGPT 把這一輪標記為完成、出現最終回覆後才讀取，不是固定時間截取。每次最長等待約 380 秒。
- **回傳 Markdown。** 寫作區塊和程式碼區塊採用 ChatGPT 自己「複製」按鈕的那份原文；標題、清單編號、表格、連結和公式由頁面結構還原，介面標籤和按鈕會略過。
- **預設 High 智慧等級。** 送出前會切換到 High；如果無法確認已切換，就不送出。
- **同時呼叫會排隊。** 同時到達的呼叫會依序處理，共用一個分頁。

## 運作方式

- **一個常駐背景的 Chrome。** 使用專用設定檔 `~/.local/share/gpt-chat-bridge/profile`，第一次呼叫或 `--setup` 時啟動，之後一直維持登入和 Cloudflare 驗證狀態。每次呼叫只透過本機除錯連接埠（`127.0.0.1:9333`）連線，用完就中斷，Chrome 本身不會結束。
- **不打擾你。** 視窗處理沿用 [Oracle](https://github.com/steipete/oracle) 的做法：
  - 以 `--no-startup-window` 啟動，在背景建立分頁；
  - 視窗移到螢幕外，並開啟焦點模擬，頁面照常繪製、點擊確實送達；
  - 呼叫期間如果 Chrome 搶到焦點，會立刻把焦點還給你正在用的 App。
- **絕不自動登入。** 工具絕不自動登入、絕不重新載入驗證頁、絕不重試，因為反覆登入會觸發 Cloudflare 的風險控管。未登入時直接回報錯誤。遇到「請驗證您是真人」時，macOS 上只會發出系統通知；你執行 `gpt-chat --setup` 勾選即可，工具最多等待三分鐘。

## 手動安裝

需要：
- macOS（Linux 為實驗性支援，需要桌面工作階段）；
- 自行安裝的 Google Chrome；
- Node.js 20+ 和 [uv](https://docs.astral.sh/uv/)（`brew install node uv`）。

```sh
git clone https://github.com/Riko-Neko/gpt-chat-bridge.git ~/.local/share/gpt-chat-bridge/app
~/.local/share/gpt-chat-bridge/app/install.sh
gpt-chat --setup        # 第一次：在跳出的視窗裡親自登入
```

`install.sh` 會自動偵測 Codex 和 Claude Code：
- **Codex：** 在 `~/.codex/config.toml` 寫入帶標記的 `[mcp_servers.gpt_chat]`，並設定 `tool_timeout_sec = 660`。原檔案會備份為 `config.toml.gpt-chat-bridge.bak`。
- **Claude Code：** 用 `claude mcp add --scope user` 註冊。
- **技能：** 複製到 `~/.codex/skills/gpt-chat` 和 `~/.claude/skills/gpt-chat`。

可選參數：`--no-codex`、`--no-claude`、`--no-skill`、`--no-mcp`。

安裝腳本可以重複執行，更新時這樣做：

```sh
git -C ~/.local/share/gpt-chat-bridge/app pull --ff-only && ~/.local/share/gpt-chat-bridge/app/install.sh
```

裝好後要重新啟動 agent，它才會載入 MCP 工具和技能。

## 使用方式

```sh
gpt-chat --check                                                  # 背景 Chrome 和登入狀態，不會送出任何內容
printf '%s\n' '只回覆 OK。' | gpt-chat --stdin                     # 新對話
printf '%s\n' '接著上一則繼續。' | gpt-chat --stdin --conversation <ID>   # 接續對話
printf '%s\n' '總結這份報告。' | gpt-chat --stdin --file report.pdf --file chart.png   # 附件（可重複）
```

回覆寫到 stdout，`conversation_id` 寫到 stderr。透過 MCP 傳附件時，`files` 必須是絕對路徑。

## 設定（環境變數）

| 變數 | 作用 |
| --- | --- |
| `CHAT_TOOL_EFFORT` | 智慧等級：`high`（預設）、`medium`、`low`，或 `keep`（不變更） |
| `CHAT_TOOL_WINDOW` | `offscreen`（預設）；`hidden`（僅限 macOS，再用 Cmd+H 隱藏，完全看不到，但隱藏的視窗不會繪製，點擊可能失效） |
| `CHAT_TOOL_SHOW` | 設為 `1` 時保持視窗可見 |
| `CHAT_TOOL_PORT` | 除錯連接埠，預設 `9333` |
| `CHAT_TOOL_PROFILE` | 瀏覽器設定檔目錄 |
| `CHAT_TOOL_CHROME_PATH` | 指定 Chrome 或 Chromium 執行檔 |
| `CHAT_TOOL_NODE` | 指定 node 執行檔（安裝腳本會為 MCP 自動設定） |

## 限制與注意事項

- **螢幕角落會露出一小塊。** macOS 不允許視窗完全移出螢幕，右下角會留下約 40×106 像素的一角，壓在其他視窗後面。想完全看不到，可以用 `CHAT_TOOL_WINDOW=hidden`，代價見上表。
- **不支援真正的無頭模式。** 無頭 Chrome 會卡在 Cloudflare 的「請稍候…」頁面，無法通過，Oracle 也一樣。本工具不做任何偽裝或規避。
- **依賴網頁結構。** ChatGPT 改版後，選擇器可能失效，這時工具會回報錯誤，不會亂送。
- **附件會上傳到 OpenAI。** 只附上你願意分享的檔案；格式、大小和每日上傳額度由你的 ChatGPT 方案決定。
- **會留下對話紀錄。** 每個新對話都會出現在你的 ChatGPT 歷史紀錄裡。
- **少數互動元件排版不理想。** 例如資料卡片，可能被擷取成零散的數字或大標題。
- **除錯連接埠有安全疑慮。** 除錯連接埠只監聽 127.0.0.1，但本機任何程序都能透過它控制這個已登入的 Chrome。
- **條款風險。** 自動操作網頁、以程式擷取輸出，可能違反 [OpenAI 服務條款](https://openai.com/policies/row-terms-of-use/)，並帶來帳號風險，請自行評估。本專案與 OpenAI 無關。

## 解除安裝

```sh
~/.local/share/gpt-chat-bridge/app/install.sh --uninstall
```

解除安裝會移除指令連結、技能和 MCP 註冊，但保留瀏覽器設定檔（也就是登入狀態）。如果不再需要，請自行刪除 `~/.local/share/gpt-chat-bridge`。

## 開發者

- [Riko-Neko](https://github.com/Riko-Neko)：專案發起與維護
- Claude（Anthropic，透過 Claude Code）：瀏覽器橋接、背景視窗處理、安裝程式與文件
- Codex（OpenAI）：初版實作與 MCP 工具雛形

## 致謝

視窗隱藏和焦點處理參考了 [steipete/oracle](https://github.com/steipete/oracle)。

## 授權

MIT
