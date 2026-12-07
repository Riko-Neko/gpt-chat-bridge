# chat-text-bridge

**国语** · [粤语](README.zh-HK.md) · [English](README.en.md)

让 Codex、Claude Code 等编程 agent 用你自己的 ChatGPT 订阅，调用网页版普通 ChatGPT（Chat 标签页），并把回复以 Markdown 文本取回。

用 ChatGPT 账号登录的 Codex CLI 调不到 Chat 标签页的模型（`chat-latest` 会报 not supported）。这个工具在后台用一个你已登录的 Chrome 打开普通 Chat，替 agent 提问并读回答复。适合起草、改写、综合、批评，或者需要「第二意见」的场景。

## 让 agent 自己安装

把下面这句话发给你的 agent：

> 安装 https://github.com/Riko-Neko/chat-text-bridge ，按仓库里 AGENTS.md 的步骤做。

Agent 会自己完成以下几步：
- clone 到 `~/.local/share/chat-text-bridge/app`；
- 运行 `install.sh`，装好依赖、`chat-text` 命令、技能（skill）和 MCP 服务；
- 用 `chat-text --check` 确认状态。

唯一需要你亲手做的是**第一次登录**：运行 `chat-text --setup`，在弹出的 Chrome 里登录 ChatGPT、选好普通 Chat，然后让它留在后台运行。Agent 不会、也不应该替你登录。

## 功能

- **MCP 工具 `chat_text(prompt, conversation_id=None)`，同时提供 `chat-text` 命令。** 装完无需重启 agent，就可以直接用命令。
- **续聊。** 回复末尾附 `[conversation_id: …]`，把它传回去就在同一个对话里继续，ChatGPT 能看到前文。
- **完整输出后才读取。** 等 ChatGPT 把这一轮标记为完成、出现最终回复后才读，不按固定时间截取。单次最长等待约 380 秒。
- **返回 Markdown。** 写作块和代码块用 ChatGPT 自己"复制"按钮的那份原文；标题、列表编号、表格、链接和公式由页面结构还原，界面标签和按钮会被略过。
- **默认 High 智能档位。** 发送前会切到 High；如果无法确认档位已切换，就不发送。
- **并发排队。** 同时到达的调用会排队，共用一个标签页。

## 工作方式

- **一个常驻后台的 Chrome。** 使用专用配置 `~/.local/share/chat-text-bridge/profile`，第一次调用或 `--setup` 时启动，之后一直保持登录和 Cloudflare 验证状态。每次调用只通过本机调试端口（`127.0.0.1:9333`）接入，用完就断开，Chrome 本身不退出。
- **不打扰你。** 窗口处理沿用 [Oracle](https://github.com/steipete/oracle) 的做法：
  - 以 `--no-startup-window` 启动，在后台创建标签页；
  - 窗口移到屏幕外，并开启焦点模拟，页面照常渲染、点击可靠送达；
  - 调用期间如果 Chrome 抢到焦点，会立刻把焦点还给你正在用的应用。
- **从不自动登录。** 工具从不自动登录、从不重载验证页、从不重试，因为反复登录会触发 Cloudflare 风控。没登录就直接报错。遇到"请验证您是真人"时，macOS 上只发系统通知；你运行 `chat-text --setup` 勾选即可，工具最多等三分钟。

## 手动安装

需要：
- macOS（Linux 是实验性支持，需要桌面会话）；
- 自行安装的 Google Chrome；
- Node.js 20+ 和 [uv](https://docs.astral.sh/uv/)（`brew install node uv`）。

```sh
git clone https://github.com/Riko-Neko/chat-text-bridge.git ~/.local/share/chat-text-bridge/app
~/.local/share/chat-text-bridge/app/install.sh
chat-text --setup        # 第一次：在弹出的窗口里亲手登录
```

`install.sh` 会自动识别 Codex 和 Claude Code：
- **Codex：** 在 `~/.codex/config.toml` 写入带标记的 `[mcp_servers.chat_text]`，并设 `tool_timeout_sec = 440`。原文件会备份为 `config.toml.chat-text-bridge.bak`。
- **Claude Code：** 用 `claude mcp add --scope user` 注册。
- **技能：** 复制到 `~/.codex/skills/chat-text` 和 `~/.claude/skills/chat-text`。

可选参数：`--no-codex`、`--no-claude`、`--no-skill`、`--no-mcp`。

脚本可以重复运行，更新时这样做：

```sh
git -C ~/.local/share/chat-text-bridge/app pull --ff-only && ~/.local/share/chat-text-bridge/app/install.sh
```

装完要重启 agent，它才会加载 MCP 工具和技能。

## 使用

```sh
chat-text --check                                                  # 后台 Chrome 和登录状态，不发送任何东西
printf '%s\n' '只回复 OK。' | chat-text --stdin                     # 新对话
printf '%s\n' '接着上一条继续。' | chat-text --stdin --conversation <ID>   # 续聊
```

回复写到 stdout，`conversation_id` 写到 stderr。

## 配置（环境变量）

| 变量 | 作用 |
| --- | --- |
| `CHAT_TOOL_EFFORT` | 智能档位：`high`（默认）、`medium`、`low`，或 `keep`（不改动） |
| `CHAT_TOOL_WINDOW` | `offscreen`（默认）；`hidden`（仅 macOS，再用 Cmd+H 隐藏，完全看不见，但隐藏的窗口不渲染，可能吞掉点击） |
| `CHAT_TOOL_SHOW` | 设为 `1` 时保持窗口可见 |
| `CHAT_TOOL_PORT` | 调试端口，默认 `9333` |
| `CHAT_TOOL_PROFILE` | 浏览器配置目录 |
| `CHAT_TOOL_CHROME_PATH` | 指定 Chrome 或 Chromium 可执行文件 |
| `CHAT_TOOL_NODE` | 指定 node 可执行文件（安装脚本会为 MCP 自动设置） |

## 限制和注意

- **屏幕角落会露出一小块。** macOS 不允许窗口完全移出屏幕，右下角会留约 40×106 像素的一角，压在其他窗口后面。想完全看不见，可以用 `CHAT_TOOL_WINDOW=hidden`，代价见上表。
- **不支持真正的无头模式。** 无头 Chrome 会停在 Cloudflare 的「请稍候…」页，无法通过，Oracle 也一样。本工具不做任何伪装或绕过。
- **依赖网页结构。** ChatGPT 改版后，选择器可能失效，这时工具会报错，不会乱发。
- **会留下对话记录。** 每次新对话都会出现在你的 ChatGPT 历史里。
- **少数富组件排版不理想。** 例如数据卡片，可能被提取成散开的数字或大标题。
- **调试端口有安全隐患。** 调试端口只监听 127.0.0.1，但本机任何进程都能通过它控制这个已登录的 Chrome。
- **条款风险。** 自动操作网页、以程序方式提取输出，可能违反 [OpenAI 服务条款](https://openai.com/policies/row-terms-of-use/)，并带来账号风险，请自行评估。本项目与 OpenAI 无关。

## 卸载

```sh
~/.local/share/chat-text-bridge/app/install.sh --uninstall
```

卸载会移除命令链接、技能和 MCP 注册，但保留浏览器配置（即登录状态）。如果不再需要，手动删除 `~/.local/share/chat-text-bridge`。

## 致谢

窗口隐藏和焦点处理参考了 [steipete/oracle](https://github.com/steipete/oracle)。

## 许可证

MIT
