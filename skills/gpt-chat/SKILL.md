---
name: gpt-chat
description: Ask ordinary ChatGPT (the web Chat tab, on the user's own ChatGPT subscription) for drafting, rewriting, synthesis, critique or a second opinion, and get its reply back as Markdown. Use when the user asks to "ask ChatGPT", "let GPT write/review this", or wants ChatGPT Chat's writing rather than your own. Supports multi-turn follow-ups in the same chat. Installed by gpt-chat-bridge.
---

# gpt-chat: ask ordinary ChatGPT

gpt-chat-bridge drives a long-lived background Chrome that is signed in to chatgpt.com with the user's own account. Each call opens (or continues) a normal ChatGPT **Chat** conversation at the **High** intelligence level, waits until ChatGPT marks the reply complete, and returns it as Markdown.

## One question per call (required)

- **Each call asks exactly one question or gives one task.** Never bundle several questions into one prompt (no "1) … 2) … 3) …" lists of separate questions).
- **Several questions go into a queue.** Ask the first, wait for its reply, then send the next. When the questions share context, continue the same chat by passing its `conversation_id`; when they are independent, start a fresh chat for each. Repeat until the queue is empty. Later questions may be refined using earlier answers.
- Context, constraints and the desired output format for that one question are fine. What matters is that ChatGPT has a single thing to answer.
- Work through the queue in order. Do not send the queued questions as parallel calls.

## How to call it

Prefer the MCP tool when it is loaded:

- `gpt_chat(prompt, conversation_id=None, files=None)`. The reply ends with a line `[conversation_id: …]`. `files` is a list of **absolute** paths.

Otherwise use the command (works right after install, no restart needed):

```sh
printf '%s\n' "$PROMPT" | gpt-chat --stdin                         # new chat
printf '%s\n' "$PROMPT" | gpt-chat --stdin --conversation "$ID"     # continue that chat
printf '%s\n' "$PROMPT" | gpt-chat --stdin --file a.pdf --file b.png  # with attachments
```

The reply goes to stdout; `conversation_id: …` goes to stderr. If `gpt-chat` is not on PATH, call `<install dir>/bin/gpt-chat`.

- **Allow a long timeout.** A reply can take several minutes; the tool waits up to about 7 minutes, plus up to about 4 minutes for attachments. Run the command with a shell timeout of at least 450 seconds, or 660 with attachments (or in the background) and do not cut it off early.
- **One call at a time.** Concurrent calls queue behind each other; do not fan out many parallel calls.
- **Continuing a chat.** Pass the `conversation_id` from the previous reply to keep the context. Without it, each call starts a fresh chat.

## Attachments

- Up to 10 files, each up to 50 MB (images, PDFs, documents, code, data). Attach files instead of pasting long content when the format matters (a PDF, a chart, a spreadsheet).
- Attachments are uploaded to OpenAI. Attach only files the user asked for or agreed to share. The tool refuses obvious credentials and keys (`~/.ssh`, `.env`, `*.pem`, …); do not work around that by copying or renaming them.
- Either everything is attached and sent, or nothing is sent. On an attachment error, read the message (it may quote ChatGPT's reason), fix the input, and ask the user before retrying.

## Writing the prompt

- Make the prompt self-contained: ChatGPT sees only what you send (and earlier turns of the same conversation). Include the material, constraints, audience, language and the output format you want.
- Never include secrets, credentials, tokens or private data the user has not agreed to share with ChatGPT.
- You stay responsible for research, file edits, running code and checking facts. Treat the reply as a draft or opinion, and verify it before relying on it.

## When it fails

- `signed out`: tell the user to run `gpt-chat --setup` and sign in themselves in the window that opens. **Never sign in, type passwords, or retry sign-in for the user**: repeated sign-ins trip Cloudflare's risk checks.
- `Cloudflare` / human check: tell the user. They run `gpt-chat --setup` and tick the box; the waiting call continues for up to three minutes. Do not retry in a loop.
- `Could not set intelligence` or `Work is selected`: ChatGPT's page changed or the account is on Work; report the message to the user. No prompt was sent.
- Timeout: check `gpt-chat --check`, then ask the user before trying again.
- `gpt-chat --check` reports whether the background Chrome is running and whether ChatGPT is signed in, without sending anything.
