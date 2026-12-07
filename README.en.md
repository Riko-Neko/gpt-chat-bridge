# gpt-chat-bridge

[國語](README.md) · [粵語](README.zh-HK.md) · **English**

Let coding agents such as Codex and Claude Code ask ordinary ChatGPT (the web **Chat** tab) on your own ChatGPT subscription, and get the reply back as Markdown text.

Codex CLI signed in with a ChatGPT account cannot reach the Chat tab's model: `chat-latest` is reported as not supported. This tool opens ordinary Chat in a background Chrome that you have signed in to, asks on the agent's behalf, and reads the answer back. It suits drafting, rewriting, synthesis, critique, or a second opinion.

## Let your agent install it

Send your agent this sentence:

> Install https://github.com/Riko-Neko/gpt-chat-bridge by following the steps in its AGENTS.md.

The agent then does the following:

- clones the repository to `~/.local/share/gpt-chat-bridge/app`;
- runs `install.sh`, which sets up the dependencies, the `gpt-chat` command, the skill and the MCP server;
- confirms the state with `gpt-chat --check`.

The only thing you do yourself is **sign in the first time**:

1. Run `gpt-chat --setup`.
2. In the Chrome window that opens, sign in to ChatGPT and select ordinary Chat.
3. Leave that Chrome running in the background.

The agent does not, and must not, sign in for you.

## Features

- **MCP tool `gpt_chat(prompt, conversation_id=None, files=None)` and a `gpt-chat` command.** The command works right after install, without restarting the agent.
- **Follow-ups.** Each reply ends with `[conversation_id: …]`. Pass that ID back to continue the same chat; ChatGPT sees the earlier turns.
- **Attachments.** Up to 10 local files, each up to 50 MB: images, PDFs, documents, code or data. Uploads go through the page itself, so no system file dialog opens. Nothing is sent until every attachment has finished processing; if any is rejected, does not finish, or the count does not match, nothing is sent at all. A file that stalls in "processing" is removed and uploaded again once. Obvious credentials and private keys (such as `~/.ssh`, `.env`, `*.pem`) are refused.
- **Reads the reply only after it is complete.** The tool waits until ChatGPT marks the turn complete and shows the final reply, never cutting it off at a fixed time. It waits up to about 380 s per reply.
- **Markdown output.**
  - Writing blocks and code blocks come from ChatGPT's own copy text.
  - Headings, list numbering, tables, links and math are rebuilt from the page structure.
  - UI labels and buttons are skipped.
- **High intelligence by default.** The level is switched to High before sending. If the switch cannot be confirmed, nothing is sent.
- **Queuing.** Calls that arrive together wait in turn and share one tab.

## How it works

### One long-lived background Chrome

- It uses a dedicated profile, `~/.local/share/gpt-chat-bridge/profile`.
- It starts on the first call or on `--setup`, then stays running so your sign-in and Cloudflare clearance persist.
- Each call attaches over the local debugging port (`127.0.0.1:9333`) and detaches when done. Chrome itself keeps running.

### Stays out of your way

Window handling follows [Oracle](https://github.com/steipete/oracle):

- Chrome launches with `--no-startup-window`, and its tab is created in the background.
- The window is parked off-screen with focus emulation on, so the page keeps rendering and clicks land reliably.
- If Chrome takes focus during a call, focus goes straight back to the app you were using.

### Never signs in on its own

- The tool never signs in, never reloads a check page, and never retries, because repeated sign-ins trip Cloudflare's risk checks.
- If ChatGPT is signed out, the call fails with an error and nothing is sent.
- On a Cloudflare human check, macOS shows a notification only. Run `gpt-chat --setup` and tick the box; the waiting call continues for up to three minutes.

## Manual install

You need:

- macOS (Linux is experimental and needs a desktop session);
- Google Chrome, installed by you;
- Node.js 20+ and [uv](https://docs.astral.sh/uv/) (`brew install node uv`).

```sh
git clone https://github.com/Riko-Neko/gpt-chat-bridge.git ~/.local/share/gpt-chat-bridge/app
~/.local/share/gpt-chat-bridge/app/install.sh
gpt-chat --setup        # first time only: sign in yourself in the window that opens
```

`install.sh` detects Codex and Claude Code:

- **Codex:** it writes a marked `[mcp_servers.gpt_chat]` block with `tool_timeout_sec = 660` to `~/.codex/config.toml`, and backs up the previous file as `config.toml.gpt-chat-bridge.bak`.
- **Claude Code:** it registers the server with `claude mcp add --scope user`.
- **Skill:** it copies the skill to `~/.codex/skills/gpt-chat` and `~/.claude/skills/gpt-chat`.

Options: `--no-codex`, `--no-claude`, `--no-skill`, `--no-mcp`.

The installer is safe to re-run. To update:

```sh
git -C ~/.local/share/gpt-chat-bridge/app pull --ff-only && ~/.local/share/gpt-chat-bridge/app/install.sh
```

Restart the agent afterwards so it loads the MCP tool and the skill.

## Usage

```sh
gpt-chat --check                                                # background Chrome and sign-in state; sends nothing
printf '%s\n' 'Reply with exactly OK.' | gpt-chat --stdin       # new chat
printf '%s\n' 'Continue from there.' | gpt-chat --stdin --conversation <ID>   # follow-up
printf '%s\n' 'Summarize this report.' | gpt-chat --stdin --file report.pdf --file chart.png   # attachments (repeatable)
```

The reply goes to stdout and `conversation_id` to stderr. Over MCP, `files` must be absolute paths.

## Configuration (environment variables)

| Variable | Effect |
| --- | --- |
| `CHAT_TOOL_EFFORT` | Intelligence level: `high` (default), `medium`, `low`, or `keep` (leave it alone) |
| `CHAT_TOOL_WINDOW` | `offscreen` (default). `hidden` (macOS only) also hides Chrome with Cmd+H: fully invisible, but a hidden window is not rendered and can swallow clicks |
| `CHAT_TOOL_SHOW` | `1` keeps the window visible |
| `CHAT_TOOL_PORT` | Debugging port, default `9333` |
| `CHAT_TOOL_PROFILE` | Browser profile directory |
| `CHAT_TOOL_CHROME_PATH` | Chrome or Chromium executable |
| `CHAT_TOOL_NODE` | node executable (the installer sets it for the MCP server) |

## Limitations and caveats

- **A sliver of the window shows in a screen corner.** macOS will not let a window leave the screen entirely, so a corner of about 40×106 px stays at the bottom right, behind other windows. `CHAT_TOOL_WINDOW=hidden` removes it, with the trade-off noted in the table above.
- **No true headless mode.** Headless Chrome stays stuck on Cloudflare's "Just a moment…" page, and Oracle has the same problem. This tool does no disguising or bypassing.
- **Depends on ChatGPT's page structure.** A redesign can break the selectors. The tool then fails with an error instead of sending blindly.
- **Attachments are uploaded to OpenAI.** Attach only files you are willing to share; formats, sizes and daily upload limits depend on your ChatGPT plan.
- **Chats stay in your history.** Each new chat appears in your ChatGPT history.
- **Some rich widgets extract poorly.** Data cards, for example, may come out as loose numbers or large headings.
- **The debugging port is a security exposure.** It listens on 127.0.0.1 only, but any local process can use it to control this signed-in Chrome.
- **Terms of service.** Automating the website and extracting output programmatically may breach [OpenAI's Terms of Use](https://openai.com/policies/row-terms-of-use/) and put your account at risk; judge this for yourself. This project is not affiliated with OpenAI.

## Uninstall

```sh
~/.local/share/gpt-chat-bridge/app/install.sh --uninstall
```

This removes the command link, the skills and the MCP registrations, but keeps the browser profile, which holds your sign-in. Delete `~/.local/share/gpt-chat-bridge` yourself if you no longer need it.

## Developers

- [Riko-Neko](https://github.com/Riko-Neko): project owner and maintainer
- Claude (Anthropic, via Claude Code): browser bridge, background window handling, installer and docs
- Codex (OpenAI): first implementation and the original MCP tool

## Credits

The window hiding and focus handling follow [steipete/oracle](https://github.com/steipete/oracle).

## License

MIT
