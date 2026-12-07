---
name: chat-text
description: Ask ordinary ChatGPT (the web Chat tab, on the user's own ChatGPT subscription) for drafting, rewriting, synthesis, critique or a second opinion, and get its reply back as Markdown. Use when the user asks to "ask ChatGPT", "let GPT write/review this", or wants ChatGPT Chat's writing rather than your own. Supports multi-turn follow-ups in the same chat. Installed by chat-text-bridge.
---

# chat-text: ask ordinary ChatGPT

chat-text-bridge drives a long-lived background Chrome that is signed in to chatgpt.com with the user's own account. Each call opens (or continues) a normal ChatGPT **Chat** conversation at the **High** intelligence level, waits until ChatGPT marks the reply complete, and returns it as Markdown.

## How to call it

Prefer the MCP tool when it is loaded:

- `chat_text(prompt, conversation_id=None)`. The reply ends with a line `[conversation_id: …]`.

Otherwise use the command (works right after install, no restart needed):

```sh
printf '%s\n' "$PROMPT" | chat-text --stdin                         # new chat
printf '%s\n' "$PROMPT" | chat-text --stdin --conversation "$ID"     # continue that chat
```

The reply goes to stdout; `conversation_id: …` goes to stderr. If `chat-text` is not on PATH, call `<install dir>/bin/chat-text`.

- **Allow a long timeout.** A reply can take several minutes; the tool waits up to about 7 minutes. Run the command with a shell timeout of at least 450 seconds (or in the background) and do not cut it off early.
- **One call at a time.** Concurrent calls queue behind each other; do not fan out many parallel calls.
- **Continuing a chat.** Pass the `conversation_id` from the previous reply to keep the context. Without it, each call starts a fresh chat.

## Writing the prompt

- Make the prompt self-contained: ChatGPT sees only what you send (and earlier turns of the same conversation). Include the material, constraints, audience, language and the output format you want.
- Never include secrets, credentials, tokens or private data the user has not agreed to share with ChatGPT.
- You stay responsible for research, file edits, running code and checking facts. Treat the reply as a draft or opinion, and verify it before relying on it.

## When it fails

- `signed out`: tell the user to run `chat-text --setup` and sign in themselves in the window that opens. **Never sign in, type passwords, or retry sign-in for the user**: repeated sign-ins trip Cloudflare's risk checks.
- `Cloudflare` / human check: tell the user. They run `chat-text --setup` and tick the box; the waiting call continues for up to three minutes. Do not retry in a loop.
- `Could not set intelligence` or `Work is selected`: ChatGPT's page changed or the account is on Work; report the message to the user. No prompt was sent.
- Timeout: check `chat-text --check`, then ask the user before trying again.
- `chat-text --check` reports whether the background Chrome is running and whether ChatGPT is signed in, without sending anything.
