import { execFile, spawn } from "node:child_process";
import { access, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

// One long-lived Chrome keeps the ChatGPT session and Cloudflare clearance.
// Each call attaches over the local debugging port, reuses one worker tab, and
// detaches. On macOS that Chrome stays hidden and never takes focus.
// The tool never signs in, never reloads a check page, and never retries.
const profile = process.env.CHAT_TOOL_PROFILE
  ?? join(homedir(), ".local", "share", "chat-text-bridge", "profile");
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

export async function ask(page, prompt) {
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
        const notice = "ChatGPT needs a Cloudflare human check. Run chat-text --setup to show the window and tick it; waiting up to three minutes.";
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
    throw new Error("ChatGPT is signed out in the background Chrome. Sign in there yourself once (run chat-text --setup to open it). Agents must not sign in for the user. No prompt was sent.");
  }
  await selectChat(page);
  await composer.waitFor({ timeout: 15_000 });
  await setEffort(page);
  const finalReply = "[data-chatgpt-assistant-response][data-final-response]";
  const lastId = async () => page.locator(finalReply).last()
    .getAttribute("data-chatgpt-search-message-ids", { timeout: 1_000 }).catch(() => null);
  const before = await lastId();
  await composer.fill(prompt);
  await page.locator('[data-chatgpt-composer] button[type="submit"]').click({ timeout: 15_000 });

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
    console.log(JSON.stringify(await ask(page, prompt)));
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
