# /// script
# requires-python = ">=3.11"
# dependencies = ["mcp==1.30.0"]
# ///
"""Expose ordinary ChatGPT writing as a single text tool."""

import argparse
import asyncio
import json
import os
from pathlib import Path
import signal
import sys

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

mcp = FastMCP("chat-text-bridge")
TIMEOUT_SECONDS = 420


async def ask_chat(
    prompt: str,
    *,
    check: bool = False,
    setup: bool = False,
    interactive: bool = False,
    conversation_id: str | None = None,
) -> str | dict:
    if not prompt.strip():
        raise ValueError("Provide a nonempty text prompt.")

    mode = "check" if check else "setup" if setup else "send"
    script = Path(__file__).with_name("chat-browser.mjs").resolve()
    env = {
        name: os.environ[name]
        for name in (
            "HOME", "PATH", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR",
            "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS",
            "CHAT_TOOL_PROFILE", "CHAT_TOOL_CHROME_PATH", "CHAT_TOOL_PORT",
            "CHAT_TOOL_SHOW", "CHAT_TOOL_EFFORT", "CHAT_TOOL_WINDOW",
        )
        if name in os.environ
    }
    try:
        process = await asyncio.create_subprocess_exec(
            os.environ.get("CHAT_TOOL_NODE") or "node", str(script), mode, *([conversation_id] if conversation_id else []),
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            # The terminal sees browser notices live; MCP calls get them in the error.
            stderr=None if interactive else asyncio.subprocess.PIPE,
            start_new_session=True,
            env=env,
        )
    except FileNotFoundError as error:
        raise RuntimeError("Install Node.js 20+ and put node on PATH, or set CHAT_TOOL_NODE.") from error
    try:
        stdout, stderr = await asyncio.wait_for(
            process.communicate(prompt.encode("utf-8")), timeout=TIMEOUT_SECONDS
        )
    except (TimeoutError, asyncio.CancelledError) as error:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await process.wait()
        if isinstance(error, TimeoutError):
            raise RuntimeError("Chat timed out. Check the background Chrome before retrying.") from error
        raise
    if process.returncode:
        detail = (stderr or b"").decode("utf-8", errors="replace").strip()
        if "ERR_MODULE_NOT_FOUND" in detail:
            raise RuntimeError("Run ./install.sh (or npm ci) in the project directory to install playwright-core.")
        raise RuntimeError(detail or "Browser operation failed. See the browser message above.")
    output = stdout.decode("utf-8").rstrip("\n")
    if mode != "send":
        return output
    try:
        return json.loads(output)
    except json.JSONDecodeError as error:
        raise RuntimeError(f"Unexpected browser output: {output[:200]}") from error


@mcp.tool(
    structured_output=False,
    annotations=ToolAnnotations(
        title="Ask ordinary ChatGPT",
        readOnlyHint=False,
        destructiveHint=False,
        idempotentHint=False,
        openWorldHint=True,
    ),
)
async def chat_text(prompt: str, conversation_id: str | None = None) -> str:
    """Send text to ordinary ChatGPT and return its reply as text.

    Without conversation_id this starts a fresh chat. The reply ends with a line
    "[conversation_id: ...]"; pass that ID back to continue the same chat with a
    follow-up (ChatGPT then sees the earlier turns). Give a self-contained task
    with selected evidence and constraints. Use this for drafting, synthesis, or
    critique. The workflow agent handles research, files, execution, and
    checking. Do not include secrets in the prompt.
    """
    result = await ask_chat(prompt, conversation_id=conversation_id)
    footer = f"\n\n[conversation_id: {result['conversation']}]" if result.get("conversation") else ""
    return result["reply"] + footer


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--stdin", action="store_true", help="Read one prompt and print the reply.")
    mode.add_argument("--check", action="store_true", help="Check dependencies and the background Chrome.")
    mode.add_argument("--setup", action="store_true", help="Start or show the background Chrome for manual sign-in.")
    parser.add_argument("--conversation", metavar="ID", help="With --stdin, continue this conversation.")
    args = parser.parse_args()
    if args.conversation and not args.stdin:
        parser.error("--conversation needs --stdin")
    if args.stdin or args.check or args.setup:
        prompt = sys.stdin.read() if args.stdin else "Reply with exactly OK."
        try:
            result = asyncio.run(ask_chat(
                prompt, check=args.check, setup=args.setup, interactive=True,
                conversation_id=args.conversation,
            ))
            if isinstance(result, dict):
                print(result["reply"])
                if result.get("conversation"):
                    # stderr keeps stdout clean for piping the reply.
                    print(f"conversation_id: {result['conversation']}", file=sys.stderr)
            else:
                print(result)
        except (RuntimeError, ValueError) as error:
            parser.exit(1, f"chat-text: {error}\n")
    else:
        mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
