# gpt-chat-bridge

[國語](README.md) · **粵語** · [English](README.en.md)

畀 Codex、Claude Code 呢啲寫程式嘅 agent 用你自己嘅 ChatGPT 訂閱，去問網頁版嘅普通 ChatGPT（Chat 分頁），再將回覆以 Markdown 文字攞返嚟。

用 ChatGPT 帳戶登入嘅 Codex CLI 叫唔到 Chat 分頁嗰個模型（`chat-latest` 會報 not supported）。呢個工具喺背景用一個你已經登入咗嘅 Chrome 開普通 Chat，幫 agent 發問同讀返答覆。啱用嚟起稿、改寫、歸納、批評，或者想要個「第二意見」嘅時候。

## 叫 agent 自己裝

將下面呢句發畀你嘅 agent：

> 安裝 https://github.com/Riko-Neko/gpt-chat-bridge ，跟住 repo 入面 AGENTS.md 嘅步驟做。

Agent 會自己做晒以下幾步：
- clone 去 `~/.local/share/gpt-chat-bridge/app`；
- 行 `install.sh`，裝好依賴、`gpt-chat` 指令、技能（skill）同 MCP 服務；
- 用 `gpt-chat --check` 確認狀態。

唯一要你親手做嘅係**第一次登入**：行 `gpt-chat --setup`，喺彈出嚟嘅 Chrome 登入 ChatGPT、揀返普通 Chat，跟住由佢喺背景一直開住。Agent 唔會、亦都唔應該幫你登入。

## 功能

- **MCP 工具 `gpt_chat(prompt, conversation_id=None, files=None)`，另外有 `gpt-chat` 指令。** 裝完唔使重啟 agent，已經可以直接用指令。
- **續傾。** 回覆尾會附 `[conversation_id: …]`，將佢傳返去就喺同一個對話度繼續，ChatGPT 睇得到之前講過嘅嘢。
- **附件。** 最多 10 個本機檔案，每個唔超過 50 MB，例如圖片、PDF、文件、程式碼或者數據檔。上載時唔會彈出系統揀檔案嘅視窗。一定要所有附件都處理完先會發送：任何一個被拒、處理唔完或者數量唔啱，成段都唔會發。間中有檔案卡喺「處理中」，會自動移除再上載一次。明顯嘅憑證同私鑰（例如 `~/.ssh`、`.env`、`*.pem`）一律拒絕上載。
- **成個答完先讀。** 等 ChatGPT 將嗰輪標記做完成、出咗最終回覆先讀，唔係定時截取。每次最長等大約 380 秒。
- **輸出 Markdown。** 寫作區塊同程式碼區塊用 ChatGPT 自己「複製」掣嗰份原文；標題、清單編號、表格、連結同公式會由頁面結構還原，介面標籤同按鈕會略過。
- **預設 High 智能檔位。** 發送之前會轉去 High；確認唔到檔位轉咗，就唔會發。
- **同時嚟嘅 call 會排隊。** 大家共用一個分頁。

## 點樣運作

- **一個長駐背景嘅 Chrome。** 用專用設定檔 `~/.local/share/gpt-chat-bridge/profile`，第一次 call 或者 `--setup` 嗰陣開，之後一直保持登入同 Cloudflare 驗證狀態。每次 call 只係經本機除錯埠（`127.0.0.1:9333`）連入去，用完就斷開，Chrome 本身唔會閂。
- **唔會阻住你做嘢。** 視窗處理跟 [Oracle](https://github.com/steipete/oracle) 嘅做法：
  - 用 `--no-startup-window` 開，喺背景開分頁；
  - 視窗搬去畫面外，再開焦點模擬，頁面照常繪製、撳掣穩陣送到；
  - call 嘅期間如果 Chrome 搶咗焦點，即刻還返畀你用緊嘅 app。
- **永遠唔會自動登入。** 工具永遠唔會自動登入、唔會重載驗證頁、唔會重試，因為不斷登入會觸發 Cloudflare 風控。未登入就直接報錯。遇到「請驗證你係真人」嗰陣，macOS 上只會出系統通知；你行 `gpt-chat --setup` 剔返個格就得，工具最多等三分鐘。

## 手動安裝

需要：
- macOS（Linux 屬實驗性質，要有桌面環境）；
- 你自己裝嘅 Google Chrome；
- Node.js 20+ 同 [uv](https://docs.astral.sh/uv/)（`brew install node uv`）。

```sh
git clone https://github.com/Riko-Neko/gpt-chat-bridge.git ~/.local/share/gpt-chat-bridge/app
~/.local/share/gpt-chat-bridge/app/install.sh
gpt-chat --setup        # 第一次：喺彈出嚟嘅視窗親手登入
```

`install.sh` 會自動認出 Codex 同 Claude Code：
- **Codex：** 喺 `~/.codex/config.toml` 寫入有標記嘅 `[mcp_servers.gpt_chat]`，並設 `tool_timeout_sec = 660`。原本個檔會備份做 `config.toml.gpt-chat-bridge.bak`。
- **Claude Code：** 用 `claude mcp add --scope user` 登記。
- **技能：** 複製去 `~/.codex/skills/gpt-chat` 同 `~/.claude/skills/gpt-chat`。

可選參數：`--no-codex`、`--no-claude`、`--no-skill`、`--no-mcp`。

個腳本可以重複行，更新嗰陣咁做：

```sh
git -C ~/.local/share/gpt-chat-bridge/app pull --ff-only && ~/.local/share/gpt-chat-bridge/app/install.sh
```

裝完要重啟 agent，佢先會載入 MCP 工具同技能。

## 用法

```sh
gpt-chat --check                                                   # 背景 Chrome 同登入狀態，乜都唔會發
printf '%s\n' '淨係覆 OK。' | gpt-chat --stdin                       # 開新對話
printf '%s\n' '接住上一條繼續。' | gpt-chat --stdin --conversation <ID>   # 續傾
printf '%s\n' '總結呢份報告。' | gpt-chat --stdin --file report.pdf --file chart.png   # 附件（可以重複）
```

回覆寫去 stdout，`conversation_id` 寫去 stderr。經 MCP 傳附件嗰陣，`files` 一定要係絕對路徑。

## 設定（環境變數）

| 變數 | 作用 |
| --- | --- |
| `CHAT_TOOL_EFFORT` | 智能檔位：`high`（預設）、`medium`、`low`，或者 `keep`（唔郁） |
| `CHAT_TOOL_WINDOW` | `offscreen`（預設）；`hidden`（只限 macOS，再用 Cmd+H 收埋，完全睇唔到，但收埋咗嘅視窗唔會繪製，撳掣可能冇反應） |
| `CHAT_TOOL_SHOW` | 設做 `1` 就保持視窗見到 |
| `CHAT_TOOL_PORT` | 除錯埠，預設 `9333` |
| `CHAT_TOOL_PROFILE` | 瀏覽器設定檔目錄 |
| `CHAT_TOOL_CHROME_PATH` | 指定 Chrome 或 Chromium 執行檔 |
| `CHAT_TOOL_NODE` | 指定 node 執行檔（安裝腳本會幫 MCP 自動設定） |

## 限制同注意事項

- **畫面角落會露出少少。** macOS 唔畀視窗完全離開畫面，右下角會留低大約 40×106 像素，壓喺其他視窗後面。想完全睇唔到，可以用 `CHAT_TOOL_WINDOW=hidden`，代價睇上面個表。
- **唔支援真正嘅無頭模式。** 無頭 Chrome 會卡喺 Cloudflare 嘅「請稍候…」頁，過唔到，Oracle 都係一樣。本工具唔會做任何偽裝或者繞過。
- **靠網頁結構運作。** ChatGPT 改版之後，選擇器可能會失效，到時工具會報錯，唔會亂發。
- **附件會上載去 OpenAI。** 只附你願意分享嘅檔案；格式、大小同每日上載額度由你嘅 ChatGPT 計劃決定。
- **會留低對話紀錄。** 每個新對話都會出現喺你嘅 ChatGPT 歷史度。
- **少數豐富元件排版唔理想。** 例如數據卡，可能會變成散開嘅數字或者大標題。
- **除錯埠有安全隱患。** 除錯埠只係聽 127.0.0.1，但本機任何程式都可以經佢控制呢個已登入嘅 Chrome。
- **條款風險。** 自動操作網頁、用程式抽取輸出，可能違反 [OpenAI 服務條款](https://openai.com/policies/row-terms-of-use/)，亦有帳戶風險，請自行評估。本項目同 OpenAI 冇關係。

## 解除安裝

```sh
~/.local/share/gpt-chat-bridge/app/install.sh --uninstall
```

解除安裝會移除指令連結、技能同 MCP 登記，但保留瀏覽器設定檔（即係登入狀態）。唔再需要嘅話，自己刪咗 `~/.local/share/gpt-chat-bridge`。

## 開發者

- [Riko-Neko](https://github.com/Riko-Neko)：發起同維護項目
- Claude（Anthropic，經 Claude Code）：瀏覽器橋接、背景視窗處理、安裝程式同文件
- Codex（OpenAI）：第一版實作同 MCP 工具雛形

## 鳴謝

視窗隱藏同焦點處理參考咗 [steipete/oracle](https://github.com/steipete/oracle)。

## 授權

MIT
