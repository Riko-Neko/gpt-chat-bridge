import { execFile, spawn } from "node:child_process";
import { access, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

// One long-lived Chrome keeps the ChatGPT session and Cloudflare clearance.
// Each call attaches over the local debugging port, reuses one worker tab, and
// detaches. On macOS that Chrome stays hidden and never takes focus.
// The tool never signs in, never reloads a check page, and never retries.
const profile = process.env.CHAT_TOOL_PROFILE
  ?? join(homedir(), ".local", "share", "gpt-chat-bridge", "profile");
const chrome = process.env.CHAT_TOOL_CHROME_PATH;
const port = Number(process.env.CHAT_TOOL_PORT ?? 9333);
const endpoint = `http://127.0.0.1:${port}`;
const home = "https://chatgpt.com/";
const mode = process.argv[2];
const chatName = /^(Chat|聊天|对话|對話)$/i;
const workName = /^(Work|工作)$/i;
const challengeTitle = /^(Just a moment|请稍候|請稍候)/i;
// The background Chrome stays out of sight unless CHAT_TOOL_SHOW=1.
// "offscreen" (default) parks its window past the screen edge, as Oracle does, so
// the page keeps rendering normally. macOS keeps a thin edge of it on screen.
// "hidden" (macOS) also hides the app with Cmd+H: fully invisible, but a hidden
// window is not composited, which Oracle reports can swallow clicks.
const keepVisible = process.env.CHAT_TOOL_SHOW === "1";
const windowMode = keepVisible ? "visible" : (process.env.CHAT_TOOL_WINDOW ?? "offscreen").trim().toLowerCase();
// Intelligence level to select before sending; "keep" leaves the picker alone.
const effort = (process.env.CHAT_TOOL_EFFORT ?? "high").trim().toLowerCase();
const conversationId = /^[A-Za-z0-9-]{8,64}$/;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const mac = process.platform === "darwin";
const lockPath = join(dirname(resolve(profile)), "send.lock");

function run(file, args) {
  return new Promise((done) => execFile(file, args, { timeout: 10_000, maxBuffer: 16 << 20 },
    (error, out) => done(error ? "" : String(out).trim())));
}

// macOS app control through AppKit; needs no extra permissions.
const jxa = (code) => run("osascript", ["-l", "JavaScript", "-e", `ObjC.import("AppKit"); ${code}`]);
const appByPid = (pid) => `$.NSRunningApplication.runningApplicationWithProcessIdentifier(${Number(pid)})`;

async function chromePid() {
  const flag = `--user-data-dir=${resolve(profile)}`;
  const line = (await run("ps", ["-axo", "pid=,command="])).split("\n")
    .find((entry) => entry.includes(flag) && !entry.includes("--type="));
  return line ? Number(line.trim().split(/\s+/)[0]) : null;
}

async function hideChrome() {
  if (!mac || windowMode !== "hidden") return;
  const pid = await chromePid();
  if (pid) await jxa(`${appByPid(pid)}.hide`);
}

async function showChrome() {
  const pid = await chromePid();
  if (pid) await jxa(`const app = ${appByPid(pid)}; app.unhide; app.activateWithOptions(3)`);
}

// While a call runs, give focus back to the app you were last using if Chrome
// ever takes it, and in "hidden" mode keep Chrome hidden.
let hidingPaused = false; // Set while a human check needs the window.

function keepHidden(pid) {
  if (!mac || keepVisible || !pid) return () => {};
  let active = true;
  let previous = 0;
  (async () => {
    while (active) {
      if (hidingPaused) {
        await sleep(500);
        continue;
      }
      const state = await jxa(`const app = ${appByPid(pid)}; `
        + "[app.hidden, $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier].join()");
      const [hidden, front] = state.split(",");
      if (windowMode === "hidden" && hidden === "false") await jxa(`${appByPid(pid)}.hide`);
      if (Number(front) === pid) {
        if (previous) await jxa(`${appByPid(previous)}.activateWithOptions(2)`);
      } else if (Number(front)) {
        previous = Number(front);
      }
      await sleep(150);
    }
  })();
  return () => { active = false; };
}

async function notify(text) {
  if (mac) await run("osascript", ["-e", `display notification ${JSON.stringify(text)} with title "GPT Chat CLI"`]);
}

// Calls share one worker tab, so they queue. A lock left by a dead process is ignored.
async function acquireLock() {
  const deadline = Date.now() + 400_000;
  for (;;) {
    try {
      await writeFile(lockPath, String(process.pid), { flag: "wx" });
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    const holder = Number(await readFile(lockPath, "utf8").catch(() => ""));
    let alive = !holder; // An empty lock is being written right now.
    if (holder) {
      try {
        process.kill(holder, 0);
        alive = true;
      } catch (error) {
        alive = error.code === "EPERM";
      }
    }
    if (!alive) {
      await unlink(lockPath).catch(() => {});
      continue;
    }
    if (Date.now() > deadline) throw new Error("Another chat call is still running. No prompt was sent.");
    await sleep(1_000);
  }
}

async function releaseLock() {
  if (await readFile(lockPath, "utf8").catch(() => "") === String(process.pid)) {
    await unlink(lockPath).catch(() => {});
  }
}

async function findChrome() {
  const candidates = chrome ? [resolve(chrome)] : [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean).flatMap((directory) =>
      ["google-chrome", "google-chrome-stable", "chromium"].map((name) => join(directory, name))),
  ];
  for (const executable of candidates) {
    try {
      await access(executable, constants.X_OK);
      return executable;
    } catch {
      // Continue searching local installations.
    }
  }
  throw new Error("Chrome is missing. Install it yourself or set CHAT_TOOL_CHROME_PATH.");
}

async function running() {
  try {
    const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1_500) });
    return response.ok;
  } catch {
    return false;
  }
}

// Start the background Chrome only if it is not already up. Returns true if started now.
async function ensureChrome(onLaunch = () => {}) {
  if (await running()) return false;
  const executablePath = await findChrome();
  await mkdir(profile, { mode: 0o700, recursive: true });
  const child = spawn(executablePath, [
    `--user-data-dir=${resolve(profile)}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    // A hidden or minimized window must keep running page timers so replies finish.
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    // No startup window: a cold launch then neither flashes nor takes focus.
    // The worker tab is created in the background and parked off-screen.
    ...(keepVisible ? [] : ["--no-startup-window"]),
    "--window-size=1280,800",
  ], { detached: true, stdio: "ignore" });
  let exited = false;
  child.once("exit", () => { exited = true; });
  await new Promise((done, fail) => {
    child.once("spawn", done);
    child.once("error", fail);
  });
  child.unref();
  onLaunch(child.pid);
  for (let i = 0; i < 60; i += 1) {
    if (await running()) return true;
    if (exited) break;
    await sleep(500);
  }
  throw new Error(
    "Chrome did not open its control port. If this profile is already open in a Chrome started "
    + "without the tool, quit that Chrome (Cmd+Q) and retry.",
  );
}

async function windowOf(page) {
  const session = await page.context().newCDPSession(page);
  const { windowId, bounds } = await session.send("Browser.getWindowForTarget");
  return { session, windowId, bounds };
}

// Keep the page acting like a focused tab even though its window is in the
// background, so trusted clicks land (Oracle's focus emulation). Returns the
// session, which must stay open for the emulation to hold.
async function focusEmulation(page) {
  try {
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    return session;
  } catch {
    return null;
  }
}

// Move the window past the bottom-right screen edge (macOS clamps it to a thin edge).
async function parkWindow(page) {
  if (keepVisible) return;
  try {
    const { session, windowId, bounds } = await windowOf(page);
    if (bounds.windowState !== "normal") {
      await session.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    }
    await session.send("Browser.setWindowBounds", {
      windowId, bounds: { left: 32_000, top: 32_000, width: 1280, height: 800 },
    });
    await session.detach();
  } catch {
    // Window placement is cosmetic; never fail a call over it.
  }
  await hideChrome();
}

async function showWindow(page) {
  try {
    const { session, windowId, bounds } = await windowOf(page);
    if (bounds.windowState !== "normal") {
      await session.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    }
    await session.send("Browser.setWindowBounds", {
      windowId, bounds: { left: 80, top: 80, width: 1280, height: 800 },
    });
    await session.detach();
    await page.bringToFront();
  } catch {
    // Window placement is cosmetic; never fail a call over it.
  }
  if (mac) await showChrome();
}

// Reuse one tab. Creating one opens a background window that is then parked.
async function workerPage(browser) {
  const context = browser.contexts()[0];
  const pages = context.pages().filter((page) => !page.url().startsWith("devtools://"));
  const existing = pages.find((page) => page.url().startsWith(home)) ?? pages[0];
  if (existing) return existing;
  const session = await browser.newBrowserCDPSession();
  const created = context.waitForEvent("page");
  await session.send("Target.createTarget", { url: "about:blank", background: true });
  const page = await created;
  await parkWindow(page);
  return page;
}

async function selectChat(page) {
  // The Chat / Work switch above the composer: buttons carrying aria-selected.
  const toggle = page.locator("button[aria-selected]");
  const chat = toggle.filter({ hasText: chatName }).first();
  if (await chat.isVisible() && (await chat.getAttribute("aria-selected")) !== "true") {
    await chat.click();
  }
  if (await toggle.and(page.locator('[aria-selected="true"]')).filter({ hasText: workName }).count() > 0) {
    throw new Error("The page still shows Work as selected. Switch to ordinary Chat in the background Chrome.");
  }
}

async function setEffort(page) {
  if (!effort || effort === "keep") return;
  const picker = page.locator('[data-chatgpt-composer] [data-composer-model-picker] button').first();
  const ready = picker.and(page.locator(':not([aria-disabled="true"])'));
  await ready.waitFor({ timeout: 20_000 });
  const current = async () => ((await picker.getAttribute("data-selected-reasoning-effort")) ?? "").toLowerCase();
  if (await current() === effort) return;
  await picker.click();
  const slider = page.locator("[data-reasoning-slider]").first();
  await slider.waitFor({ timeout: 10_000 });
  await slider.focus();
  // The slider has a few stops; step right, then left, until the picker reports the level.
  for (const key of ["ArrowRight", "ArrowLeft"]) {
    for (let i = 0; i < 4 && await current() !== effort; i += 1) {
      await page.keyboard.press(key);
      await page.waitForTimeout(300);
    }
    if (await current() === effort) break;
  }
  await page.keyboard.press("Escape");
  const now = await current();
  if (now !== effort) {
    throw new Error(`Could not set intelligence to "${effort}" (picker shows "${now || "unknown"}"). No prompt was sent.`);
  }
}

// Runs inside the page (self-contained): turns rendered replies back into
// Markdown. Rich blocks such as writing blocks carry ChatGPT's own Markdown
// copy text; UI labels and buttons are skipped.
export function markdownOf(nodes) {
  const skip = (el) => el.getAttribute("aria-hidden") === "true"
    || ["BUTTON", "SVG", "svg", "STYLE", "SCRIPT", "NOSCRIPT", "TEXTAREA", "INPUT"].includes(el.tagName);
  const tex = (el) => el.querySelector("annotation[encoding='application/x-tex']")?.textContent ?? "";
  const kids = (node) => [...node.childNodes].map(inline).join("");
  function inline(node) {
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1 || skip(node)) return "";
    if (node.hasAttribute("data-chatgpt-copy-code")) {
      const lang = node.querySelector("[data-language]")?.getAttribute("data-language") ?? "";
      return `\n\n\`\`\`${lang}\n${node.getAttribute("data-chatgpt-copy-code").replace(/\n$/, "")}\n\`\`\`\n\n`;
    }
    if (node.hasAttribute("data-markdown-copy-text")) {
      return `\n\n${node.getAttribute("data-markdown-copy-text").trim()}\n\n`;
    }
    if (node.classList.contains("katex-display")) return `\n\n$$\n${tex(node)}\n$$\n\n`;
    if (node.classList.contains("katex")) return `$${tex(node)}$`;
    switch (node.tagName) {
      case "BR": return "\n";
      case "STRONG": case "B": return `**${kids(node)}**`;
      case "EM": case "I": return `*${kids(node)}*`;
      case "DEL": case "S": return `~~${kids(node)}~~`;
      case "CODE": return `\`${node.textContent}\``;
      case "A": {
        const text = kids(node);
        const href = node.getAttribute("href");
        return href && !href.startsWith("#") && text.trim() !== href ? `[${text}](${href})` : text;
      }
      default: return block(node) ?? kids(node);
    }
  }
  function list(node, depth) {
    const ordered = node.tagName === "OL";
    let n = Number(node.getAttribute("start") ?? 1);
    const pad = "   ".repeat(depth);
    return [...node.children].filter((li) => li.tagName === "LI").map((li) => {
      const marker = ordered ? `${n++}. ` : "- ";
      const nested = [];
      const own = [...li.childNodes].map((child) => {
        if (child.nodeType === 1 && (child.tagName === "UL" || child.tagName === "OL")) {
          nested.push(list(child, depth + 1));
          return "";
        }
        return inline(child);
      }).join("").trim().replace(/\n{2,}/g, "\n").replace(/\n/g, `\n${pad}   `);
      return `${pad}${marker}${own}${nested.length ? `\n${nested.join("\n")}` : ""}`;
    }).join("\n");
  }
  function block(node) {
    const tag = node.tagName;
    if (/^H[1-6]$/.test(tag)) {
      return `\n\n${"#".repeat(Number(tag[1]))} ${kids(node).trim().replace(/^\*\*(.+)\*\*$/, "$1")}\n\n`;
    }
    if (tag === "P") return `\n\n${kids(node).trim()}\n\n`;
    if (tag === "UL" || tag === "OL") return `\n\n${list(node, 0)}\n\n`;
    if (tag === "HR") return "\n\n---\n\n";
    if (tag === "BLOCKQUOTE") {
      return `\n\n${kids(node).trim().split("\n").map((line) => `> ${line}`).join("\n")}\n\n`;
    }
    if (tag === "PRE") {
      const code = node.querySelector("code") ?? node;
      const lang = (String(code.className).match(/language-([\w+#-]+)/) ?? [])[1] ?? "";
      return `\n\n\`\`\`${lang}\n${code.textContent.replace(/\n$/, "")}\n\`\`\`\n\n`;
    }
    if (tag === "TABLE") {
      const rows = [...node.querySelectorAll("tr")].map((tr) =>
        `| ${[...tr.children].map((cell) => kids(cell).trim().replace(/\|/g, "\\|")).join(" | ")} |`);
      if (rows.length) rows.splice(1, 0, `|${" --- |".repeat(rows[0].split(" | ").length)}`);
      return `\n\n${rows.join("\n")}\n\n`;
    }
    return null;
  }
  return nodes.map((node) => inline(node));
}

function sessionMarkers(page) {
  const login = page.getByRole("button", { name: /^(Log in|Sign in|登录|登入)$/i })
    .or(page.getByRole("link", { name: /^(Log in|Sign in|登录|登入)$/i })).first();
  const account = page.getByRole("button", { name: /^(Open profile menu|打开个人资料菜单|開啟個人資料選單)$/i })
    .or(page.locator('[data-testid="accounts-profile-button"], [data-testid="profile-button"]')).first();
  return { login, account };
}

// Attachments go through the composer's own hidden file input, so no system file
// dialog opens. ChatGPT drops some files silently (an empty file, for one) and
// renames duplicates, so success is judged by count. A file is ready once its
// "processing" status is gone; ChatGPT's own send button must be enabled too
// (ChatGPT holds a sent message until processing ends). Processing sometimes
// stalls on one file, so a file still processing after 30 s is re-added once.
// Call this after the prompt is in the composer.
async function clearAttachments(page) {
  await page.locator("[data-chatgpt-composer] [data-composer-attachments] button[aria-label]:not([aria-keyshortcuts])")
    .evaluateAll((buttons) => buttons.forEach((button) => button.click())).catch(() => {});
}

// Typed newlines can submit: when ChatGPT has restored a draft, a newline typed
// into the composer acts as Enter. A paste inserts newlines as text, so the
// prompt goes in as one paste and is checked before anything is sent.
async function writePrompt(page, box, prompt) {
  await box.fill("");
  await box.evaluate((node, text) => {
    node.focus();
    const data = new DataTransfer();
    data.setData("text/plain", text);
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, prompt);
  await page.waitForTimeout(300);
  const flat = (text) => text.replace(/\s+/g, "");
  if (flat(await box.innerText().catch(() => "")) !== flat(prompt)) {
    await clearPrompt(page);
    throw new Error("Could not place the prompt in the ChatGPT composer. No prompt was sent.");
  }
}

// Empty the prompt box after a failed attempt so no stale draft lingers.
async function clearPrompt(page) {
  const box = page.locator('[data-chatgpt-composer] [role="textbox"][contenteditable="true"]').first();
  await box.fill("").catch(() => {});
  if ((await box.innerText().catch(() => "")).trim()) {
    await box.press("ControlOrMeta+a").catch(() => {});
    await box.press("Backspace").catch(() => {});
  }
}

async function attach(page, files) {
  const composer = page.locator("[data-chatgpt-composer]").first();
  const area = composer.locator("[data-composer-attachments]");
  const submit = composer.locator('button[type="submit"]');
  const clear = () => clearAttachments(page);
  if (!files.length) return;
  const megabytes = (await Promise.all(files.map(async (file) => (await stat(file)).size)))
    .reduce((sum, size) => sum + size, 0) / 2 ** 20;
  const started = Date.now();
  const deadline = started + Math.min(180_000, 90_000 + megabytes * 3_000);
  let reAdded = false;
  let lastAdded = started;
  const fail = async (reason) => {
    const notices = await page.locator('[data-sonner-toast], [role="alert"]')
      .evaluateAll((nodes) => nodes.map((node) => node.textContent.trim()).filter(Boolean)).catch(() => []);
    await clear();
    await clearPrompt(page);
    throw new Error(`${reason}${notices.length ? ` ChatGPT said: ${notices.join(" / ")}` : ""} No prompt was sent.`);
  };
  await composer.locator('input[type="file"]:not([accept])').first().setInputFiles(files);
  let readyChecks = 0;
  for (;;) {
    const { tiles, busy } = await area.evaluate((node) => ({
      tiles: node.querySelectorAll("button[aria-label]:not([aria-keyshortcuts])").length,
      busy: [...node.querySelectorAll('[role="status"]')].map((status) => status.getAttribute("aria-label") || "a file"),
    })).catch(() => ({ tiles: 0, busy: [] }));
    // Ready only when the count matches, nothing is processing, and send stays enabled.
    readyChecks = tiles === files.length && !busy.length && await submit.isEnabled().catch(() => false)
      ? readyChecks + 1 : 0;
    if (readyChecks >= 3) return;
    if (tiles > files.length) await fail("Unexpected extra attachments appeared in the composer.");
    if (busy.length && !reAdded && Date.now() - started > 30_000) {
      reAdded = true;
      // Remove each stalled tile (its status names the original file) and add it again.
      const names = await area.evaluate((node, known) => {
        const removed = [];
        for (const status of node.querySelectorAll('[role="status"]')) {
          const name = known.find((file) => (status.getAttribute("aria-label") || "").includes(file));
          let tile = status.parentElement;
          while (tile && tile !== node && !tile.querySelector("button[aria-label]:not([aria-keyshortcuts])")) {
            tile = tile.parentElement;
          }
          if (!name || !tile || tile === node) continue;
          tile.querySelector("button[aria-label]:not([aria-keyshortcuts])").click();
          removed.push(name);
        }
        return removed;
      }, files.map((file) => basename(file))).catch(() => []);
      const again = names.map((name) => files.find((file) => basename(file) === name)).filter(Boolean);
      if (again.length) {
        await page.waitForTimeout(800);
        await composer.locator('input[type="file"]:not([accept])').first().setInputFiles(again);
        lastAdded = Date.now();
      }
    }
    if (tiles < files.length && !busy.length && Date.now() - lastAdded > 8_000) {
      await fail(`ChatGPT accepted ${tiles} of ${files.length} files (unsupported, empty or over the limit).`);
    }
    if (Date.now() > deadline) {
      await fail(`The attachments did not finish uploading in time${busy.length ? ` (still: ${busy.join(", ")})` : ""}.`);
    }
    await page.waitForTimeout(500);
  }
}

export async function ask(page, prompt, files = []) {
  const { login, account } = sessionMarkers(page);
  const composer = page.locator('[data-chatgpt-composer] [role="textbox"][contenteditable="true"]').first();
  const ready = account.or(login).first();
  const deadline = Date.now() + 30_000;
  let challengeSince = 0;
  while (!(await ready.isVisible())) {
    if (challengeTitle.test(await page.title().catch(() => ""))) {
      // Cloudflare's "Just a moment" page usually passes by itself. Give it time,
      // then ask the person. Never reload or retry.
      challengeSince ||= Date.now();
      if (Date.now() - challengeSince > 15_000) {
        const notice = "ChatGPT needs a Cloudflare human check. Run gpt-chat --setup to show the window and tick it; waiting up to three minutes.";
        hidingPaused = true;
        if (mac && !keepVisible) await notify(notice);
        else await showWindow(page);
        console.error(notice);
        try {
          await ready.waitFor({ state: "visible", timeout: 180_000 });
        } catch {
          throw new Error("The Cloudflare check in the background Chrome was not completed within three minutes. No prompt was sent.");
        }
        hidingPaused = false;
        await parkWindow(page);
        break;
      }
    } else if (Date.now() > deadline) {
      throw new Error(`ChatGPT did not load (page title: "${await page.title().catch(() => "")}"). No prompt was sent.`);
    }
    await page.waitForTimeout(500);
  }
  if (!(await account.isVisible())) {
    // Never sign in automatically: repeated sign-ins trip Cloudflare's risk checks.
    throw new Error("ChatGPT is signed out in the background Chrome. Sign in there yourself once (run gpt-chat --setup to open it). Agents must not sign in for the user. No prompt was sent.");
  }
  await selectChat(page);
  await composer.waitFor({ timeout: 15_000 });
  await setEffort(page);
  const finalReply = "[data-chatgpt-assistant-response][data-final-response]";
  const lastId = async () => page.locator(finalReply).last()
    .getAttribute("data-chatgpt-search-message-ids", { timeout: 1_000 }).catch(() => null);
  const before = await lastId();
  // Anything sent before the click below would be premature; watch for it.
  let early = false;
  const watch = (request) => {
    if (request.method() === "POST" && /\/backend-api\/(f\/)?conversation(\?|$)/.test(request.url())) early = true;
  };
  page.on("request", watch);
  // Leftover draft attachments would be sent along, so clear them every time.
  await clearAttachments(page);
  try {
    await writePrompt(page, composer, prompt.trimEnd());
    await attach(page, files);
  } finally {
    page.off("request", watch);
  }
  if (early) {
    throw new Error("ChatGPT sent the message before the tool clicked Send, so attachments or text may be"
      + " incomplete. Check the latest chat in ChatGPT before retrying.");
  }
  await page.locator('[data-chatgpt-composer] button[type="submit"]').click({ timeout: 15_000 });
  // ChatGPT empties the composer once it accepts the message. If it does not, the
  // click was swallowed or ChatGPT is holding the message; clear it and stop.
  const sentBy = Date.now() + 30_000;
  while ((await composer.innerText().catch(() => "")).trim()) {
    if (Date.now() > sentBy) {
      await clearAttachments(page);
      await clearPrompt(page);
      throw new Error("ChatGPT did not accept the message (it stayed in the composer). No prompt was sent.");
    }
    await page.waitForTimeout(500);
  }

  // Only a finalized, new assistant turn is returned. A long pause is not completion.
  const finished = page.locator('[data-talvt-turn-state="complete"]')
    .filter({ has: page.locator(finalReply) }).last();
  const deadline2 = Date.now() + 380_000;
  for (;;) {
    if (await finished.count() > 0) {
      const id = await finished.locator(finalReply).last().getAttribute("data-chatgpt-search-message-ids");
      if (id !== before) break;
    }
    if (Date.now() > deadline2) throw new Error("No finished reply within the time limit.");
    await page.waitForTimeout(1_000);
  }
  const reply = finished.locator(finalReply).last();
  const prose = reply.locator('[data-markdown-text-style="assistant-message"]');
  const source = await prose.count() ? prose : reply;
  const answer = (await source.evaluateAll(markdownOf)).join("\n\n").replace(/\n{3,}/g, "\n\n").trim()
    || (await source.allInnerTexts()).join("\n\n").trim();
  if (!answer) throw new Error("Chat completed without readable text.");
  const conversation = page.url().match(/\/c\/([A-Za-z0-9-]+)/)?.[1] ?? null;
  return { reply: answer, conversation };
}

async function main() {
  if (mode === "check") {
    await findChrome();
    if (!(await running())) {
      console.log("Chrome found; the background Chrome is not running yet (the first call or --setup starts it).");
      return;
    }
    // Read the sign-in state from an open ChatGPT tab only; never navigate here.
    const browser = await chromium.connectOverCDP(endpoint);
    let state = "unknown (no ChatGPT tab is open yet; run --setup once)";
    try {
      const page = browser.contexts()[0]?.pages().find((open) => open.url().startsWith(home));
      if (page) {
        const { login, account } = sessionMarkers(page);
        state = await account.isVisible() ? "signed in"
          : await login.isVisible() ? "signed out (run --setup and sign in yourself)"
          : challengeTitle.test(await page.title()) ? "waiting on a Cloudflare check (run --setup)"
          : "unknown (page still loading)";
      }
    } finally {
      await browser.close().catch(() => {});
    }
    console.log(`Background Chrome is running on port ${port}. ChatGPT: ${state}.`);
    return;
  }
  if (mode === "setup") {
    await ensureChrome();
    const browser = await chromium.connectOverCDP(endpoint);
    try {
      const context = browser.contexts()[0];
      const page = await workerPage(browser);
      if (!page.url().startsWith(home)) await page.goto(home, { waitUntil: "domcontentloaded" });
      await showWindow(page);
    } finally {
      await browser.close().catch(() => {});
    }
    console.log("Background Chrome is shown. Sign in once if needed and select Chat. Leave it running; the next call moves it out of sight again.");
    return;
  }
  if (mode !== "send") throw new Error("Expected check, setup, or send.");

  let prompt = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) prompt += chunk;
  if (!prompt.trim()) throw new Error("A nonempty text prompt is required.");
  const resume = process.argv[3];
  if (resume && !conversationId.test(resume)) throw new Error("The conversation ID is malformed.");
  // chat-tool.py validates and passes attachment paths as a JSON list.
  const files = JSON.parse(process.env.CHAT_TOOL_FILES || "[]");
  if (!Array.isArray(files) || files.some((file) => typeof file !== "string" || !isAbsolute(file))) {
    throw new Error("Attachments must be a list of absolute file paths. No prompt was sent.");
  }
  for (const file of files) {
    if (!(await stat(file).catch(() => null))?.isFile()) throw new Error(`Not a readable file: ${file}. No prompt was sent.`);
  }

  await acquireLock();
  let browser;
  let stopHiding = () => {};
  try {
    let launched = false;
    await ensureChrome((pid) => { launched = true; stopHiding = keepHidden(pid); });
    if (!launched) stopHiding = keepHidden(await chromePid());
    browser = await chromium.connectOverCDP(endpoint);
    const page = await workerPage(browser);
    await parkWindow(page);
    const emulation = await focusEmulation(page);
    await page.goto(resume ? `${home}c/${resume}` : home, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (resume && !page.url().includes(resume)) {
      throw new Error(`Conversation ${resume} was not found in this account. No prompt was sent.`);
    }
    console.log(JSON.stringify(await ask(page, prompt, files)));
    await emulation?.detach().catch(() => {});
  } finally {
    // Detaches only; the background Chrome, its tab and session stay alive.
    await browser?.close().catch(() => {});
    stopHiding();
    await hideChrome();
    await releaseLock();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(String(error.message).split("\n")[0]);
    process.exitCode = 1;
  });
}
