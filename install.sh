#!/usr/bin/env bash
# Install or update chat-text-bridge for coding agents. Safe to re-run.
#   ./install.sh              install the CLI, the skill and the MCP server for every agent found
#   ./install.sh --uninstall  remove them again (the browser profile is kept)
# The tool never signs in to ChatGPT. The person signs in once with `chat-text --setup`.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
server="chat_text"
skill="chat-text"
begin="# >>> chat-text-bridge (managed by install.sh; re-run it to update)"
end="# <<< chat-text-bridge"
bin_dir="${CHAT_TOOL_BIN_DIR:-$HOME/.local/bin}"
codex_home="${CODEX_HOME:-$HOME/.codex}"
claude_home="$HOME/.claude"
want_codex=auto want_claude=auto want_skill=1 want_mcp=1 uninstall=0

usage() {
  cat <<'EOF'
Usage: ./install.sh [options]
  --codex / --no-codex     force or skip Codex (default: auto-detect)
  --claude / --no-claude   force or skip Claude Code (default: auto-detect)
  --no-skill               do not install the agent skill
  --no-mcp                 do not register the MCP server
  --uninstall              remove the CLI link, skills and MCP registrations
EOF
}

for arg in "$@"; do
  case "$arg" in
    --codex) want_codex=1 ;;
    --no-codex) want_codex=0 ;;
    --claude) want_claude=1 ;;
    --no-claude) want_claude=0 ;;
    --no-skill) want_skill=0 ;;
    --no-mcp) want_mcp=0 ;;
    --uninstall) uninstall=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }

codex_bin="$(command -v codex || true)"
for candidate in \
  "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex" \
  "/Applications/Codex.app/Contents/Resources/codex"; do
  [ -z "$codex_bin" ] && [ -x "$candidate" ] && codex_bin="$candidate"
done
claude_bin="$(command -v claude || true)"

if [ "$want_codex" = auto ]; then
  if [ -d "$codex_home" ] || [ -n "$codex_bin" ]; then want_codex=1; else want_codex=0; fi
fi
if [ "$want_claude" = auto ]; then
  if [ -d "$claude_home" ] || [ -n "$claude_bin" ]; then want_claude=1; else want_claude=0; fi
fi

ours() { [ -f "$1/SKILL.md" ] && grep -q "chat-text-bridge" "$1/SKILL.md"; }

skill_dirs() {
  [ "$want_codex" = 1 ] && printf '%s\n' "$codex_home/skills/$skill"
  [ "$want_claude" = 1 ] && printf '%s\n' "$claude_home/skills/$skill"
  return 0
}

# Edit the managed block in Codex's config.toml; validate before keeping it.
codex_config() {
  local action="$1" config="$codex_home/config.toml"
  mkdir -p "$codex_home"
  [ -f "$config" ] || : > "$config"
  "$uv_bin" run --quiet --no-project --python '>=3.11' python - "$action" "$config" \
    "$begin" "$end" "$server" "$uv_bin" "$root/chat-tool.py" "${node_bin:-}" <<'PY'
import json, shutil, sys, tomllib
from pathlib import Path

action, config, begin, end, server, uv, script, node = sys.argv[1:9]
path = Path(config)
text = path.read_text()
lines = text.splitlines(keepends=True)
if begin.strip() in (line.strip() for line in lines):
    start = next(i for i, line in enumerate(lines) if line.strip() == begin.strip())
    stop = next((i for i in range(start, len(lines)) if lines[i].strip() == end.strip()), None)
    if stop is None:
        sys.exit(f"{config}: found the chat-text-bridge start marker without its end marker; fix it by hand.")
    del lines[start:stop + 1]
    while start < len(lines) and not lines[start].strip():
        del lines[start]
    text = "".join(lines)
elif action == "remove":
    print(f"no managed MCP block in {config}; nothing to remove.")
    sys.exit(0)
elif action == "add" and server in tomllib.loads(text).get("mcp_servers", {}):
    print(f"skip: {config} already has [mcp_servers.{server}] not managed by install.sh; left unchanged.")
    sys.exit(0)
if action == "add":
    q = json.dumps
    block = [
        begin,
        f"[mcp_servers.{server}]",
        f"command = {q(uv)}",
        f"args = [\"run\", \"--quiet\", \"--script\", {q(script)}]",
        "startup_timeout_sec = 60",
        # Replies can take minutes; Codex's default tool timeout is far shorter.
        "tool_timeout_sec = 440",
    ]
    if node:
        block += ["", f"[mcp_servers.{server}.env]", f"CHAT_TOOL_NODE = {q(node)}"]
    block.append(end)
    text = text.rstrip("\n") + ("\n\n" if text.strip() else "") + "\n".join(block) + "\n"
tomllib.loads(text)  # Refuse to write a config Codex could not read.
shutil.copy2(path, path.with_name(path.name + ".chat-text-bridge.bak"))
path.write_text(text)
print(f"{'registered' if action == 'add' else 'removed'} MCP server {server} in {config}")
PY
}

uv_bin="${CHAT_TOOL_UV:-$(command -v uv || true)}"

if [ "$uninstall" = 1 ]; then
  link="$bin_dir/chat-text"
  if [ -L "$link" ] && [ "$(readlink "$link")" = "$root/bin/chat-text" ]; then rm "$link"; say "removed $link"; fi
  while IFS= read -r dir; do
    if ours "$dir"; then rm -rf "$dir"; say "removed $dir"; fi
  done < <(skill_dirs)
  if [ "$want_codex" = 1 ] && [ -f "$codex_home/config.toml" ]; then
    [ -n "$uv_bin" ] && codex_config remove || warn "uv missing; remove [mcp_servers.$server] from $codex_home/config.toml by hand."
  fi
  if [ "$want_claude" = 1 ] && [ -n "$claude_bin" ]; then
    "$claude_bin" mcp remove --scope user "$server" >/dev/null 2>&1 && say "removed MCP server $server from Claude Code" || true
  fi
  say "Done. The signed-in browser profile is kept in ~/.local/share/chat-text-bridge; delete it yourself if you no longer need it."
  exit 0
fi

case "$(uname -s)" in
  Darwin) ;;
  Linux) warn "Linux is experimental: Chrome needs a desktop session, and the window is not hidden." ;;
  *) die "only macOS (and experimentally Linux) is supported." ;;
esac

node_bin="$(command -v node || true)"
[ -n "$node_bin" ] || die "Node.js 20+ is required (macOS: brew install node)."
node_major="$("$node_bin" -p 'process.versions.node.split(".")[0]')"
[ "$node_major" -ge 20 ] || die "Node.js 20+ is required; found $("$node_bin" --version)."
command -v npm >/dev/null || die "npm is required (it ships with Node.js)."
[ -n "$uv_bin" ] || die "uv is required (macOS: brew install uv; see https://docs.astral.sh/uv/)."

chrome_found=""
for candidate in "${CHAT_TOOL_CHROME_PATH:-}" \
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  "/Applications/Chromium.app/Contents/MacOS/Chromium" \
  "$(command -v google-chrome || true)" "$(command -v google-chrome-stable || true)" "$(command -v chromium || true)"; do
  if [ -n "$candidate" ] && [ -x "$candidate" ]; then chrome_found="$candidate"; break; fi
done
[ -n "$chrome_found" ] || die "Google Chrome is required. Install it yourself, or set CHAT_TOOL_CHROME_PATH."

say "Installing dependencies in $root"
(cd "$root" && npm ci --omit=dev --no-audit --no-fund --loglevel=error)
"$uv_bin" run --quiet --script "$root/chat-tool.py" --help >/dev/null

mkdir -p "$bin_dir"
link="$bin_dir/chat-text"
if [ -e "$link" ] && [ ! -L "$link" ]; then
  warn "$link exists and is not a link; left unchanged. Run $root/bin/chat-text directly."
else
  ln -sfn "$root/bin/chat-text" "$link"
  say "linked $link"
fi
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) warn "$bin_dir is not on PATH; add it, or call $root/bin/chat-text." ;;
esac

if [ "$want_skill" = 1 ]; then
  while IFS= read -r dir; do
    if [ -e "$dir" ] && ! ours "$dir"; then warn "$dir exists and is not ours; left unchanged."; continue; fi
    rm -rf "$dir"
    mkdir -p "$(dirname "$dir")"
    cp -R "$root/skills/$skill" "$dir"
    say "installed skill $dir"
  done < <(skill_dirs)
fi

if [ "$want_mcp" = 1 ]; then
  [ "$want_codex" = 1 ] && codex_config add
  if [ "$want_claude" = 1 ]; then
    if [ -n "$claude_bin" ]; then
      "$claude_bin" mcp remove --scope user "$server" >/dev/null 2>&1 || true
      "$claude_bin" mcp add --scope user "$server" -e "CHAT_TOOL_NODE=$node_bin" -- \
        "$uv_bin" run --quiet --script "$root/chat-tool.py" >/dev/null
      say "registered MCP server $server in Claude Code (user scope)"
    else
      warn "claude CLI not found; Claude Code gets the skill only (the skill uses the chat-text command)."
    fi
  fi
fi

say ""
"$root/bin/chat-text" --check || true
cat <<EOF

Installed. Next steps:
  1. Restart the agent (Codex / Claude Code) so it loads the skill and the MCP server.
     Until then, agents can already use the command: printf '%s\n' 'Reply OK.' | chat-text --stdin
  2. If ChatGPT is not signed in yet, the PERSON runs: chat-text --setup
     and signs in once in the window that opens. Agents must never sign in for the user.
EOF
