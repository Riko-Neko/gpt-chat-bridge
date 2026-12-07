# Instructions for agents

You were probably given this repository's link and asked to install it. Follow these steps; they need no input from the user except step 4.

## 1. Check requirements

- macOS (Linux is experimental and needs a desktop session).
- Google Chrome installed by the user. Do not download or install Chrome yourself; ask the user if it is missing.
- Node.js 20+ and npm, and [uv](https://docs.astral.sh/uv/). If one is missing, tell the user the install command (on macOS: `brew install node uv`) and ask before installing.
- The user has a ChatGPT account (a paid plan gives the higher intelligence levels).

## 2. Clone to a stable place

```sh
git clone https://github.com/Riko-Neko/gpt-chat-bridge.git ~/.local/share/gpt-chat-bridge/app
```

The install points at this directory, so do not clone it into a temporary folder. If it already exists, update it instead: `git -C ~/.local/share/gpt-chat-bridge/app pull --ff-only`.

## 3. Run the installer

```sh
~/.local/share/gpt-chat-bridge/app/install.sh
```

The installer is safe to re-run, and does the following:

- Runs `npm ci` and warms the Python dependencies with uv.
- Links `~/.local/bin/gpt-chat`.
- Copies the `gpt-chat` skill into `~/.codex/skills/` and `~/.claude/skills/`, for whichever of those agents exist.
- Registers the MCP server `gpt_chat`:
  - **Codex:** adds a marked block to `~/.codex/config.toml` with `tool_timeout_sec = 660` and backs up the previous file next to it.
  - **Claude Code:** registers it at user scope with `claude mcp add`.

Options: `--no-codex`, `--no-claude`, `--no-skill`, `--no-mcp`, `--uninstall`.

## 4. Sign-in (the user does this, once)

Run `gpt-chat --check`.

- **If it reports `signed in`:** you are done.
- **Otherwise:** ask the user to run `gpt-chat --setup` in their terminal. Chrome opens, and they sign in to ChatGPT, select the ordinary **Chat** tab and leave Chrome running. **Never sign in, enter passwords or solve checks for the user.**

## 5. Verify and use

```sh
printf '%s\n' 'Reply with exactly OK.' | gpt-chat --stdin
```

Allow a timeout of at least 450 seconds (660 with attachments). The MCP tool appears after the agent restarts. Until then, use the command. Read `skills/gpt-chat/SKILL.md` for how to use it well.
