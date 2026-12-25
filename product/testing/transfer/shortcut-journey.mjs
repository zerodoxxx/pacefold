// Fictional loopback SSH and browser journey for guided iPhone sync.
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";

const dir = await mkdtemp(join(tmpdir(), "pacefold-sync-test-"));
const env = { ...process.env, OPENAI_API_KEY: "" };
let server, chrome, socket, seq = 0;
const pending = new Map(), replies = new Map();

function waitOutput(child, stream, re, description) {
  return new Promise((ok, fail) => {
    let out = "";
    const timer = setTimeout(
      () => done(Error("Timeout " + description)),
      30000,
    );
    const done = (err, val) => {
      clearTimeout(timer);
      child[stream].off("data", data);
      child.off("exit", exit);
      err ? fail(err) : ok(val);
    };
    const data = (chunk) => {
      out += chunk;
      const m = out.match(re);
      if (m) done(null, m[0]);
    };
    const exit = (code) => done(Error(description + " exited " + code));
    child[stream].on("data", data);
    child.once("exit", exit);
  });
}
const command = (method, params = {}, sessionId) =>
  new Promise((ok, fail) => {
    const id = ++seq;
    pending.set(id, { ok, fail });
    socket.send(
      JSON.stringify({
        id,
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }),
    );
  });
let sid;
const send = (method, params = {}) => command(method, params, sid);
async function evaluate(fn, ...args) {
  const r = await send("Runtime.evaluate", {
    expression: `(${fn})(...${JSON.stringify(args)})`,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw Error(
      r.exceptionDetails.exception?.description || r.exceptionDetails.text,
    );
  }
  return r.result.value;
}
async function until(fn, label, ...args) {
  return evaluate(
    (source, inputs, label) =>
      new Promise((ok, fail) => {
        const f = Function("return (" + source + ")")();
        let timeout;
        let observer;
        const check = () => {
          try {
            if (f(...inputs)) {
              observer?.disconnect();
              clearTimeout(timeout);
              ok(true);
            }
          } catch (e) {
            observer?.disconnect();
            clearTimeout(timeout);
            fail(e);
          }
        };
        observer = new MutationObserver(check);
        observer.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
        timeout = setTimeout(() => {
          observer.disconnect();
          fail(Error("timeout " + label));
        }, 20000);
        check();
      }),
    fn.toString(),
    args,
    label,
  );
}
async function click(label) {
  await evaluate((label) => {
    const el = [...document.querySelectorAll("button,a")].find((x) =>
      x.textContent.trim() === label && !x.hidden
    );
    if (!el) throw Error("missing button " + label);
    el.click();
  }, label);
}
// An action that cannot be undone asks in a row in the page.
async function answer(label) {
  await evaluate((label) => {
    const el = [...document.querySelectorAll(".pf-confirm button")].find((x) => x.textContent.trim() === label);
    if (!el) throw Error("missing confirm button " + label);
    el.click();
  }, label);
}
async function escape() {
  const key = { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}
// Tab and Enter go through CDP key events, so the browser's own focus and activation rules decide the result.
async function tabUntil(text) {
  for (let i = 0; i < 300; i++) {
    if (await evaluate((text) => document.activeElement?.tagName === "SUMMARY" && document.activeElement.textContent.trim() === text, text)) return;
    const key = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 };
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...key });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  }
  throw Error("Tab did not reach " + text);
}
async function pressEnter() {
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...key, text: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}
function phone(action, data) {
  return new Promise((ok, fail) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      replies.delete(id);
      fail(Error("fake phone timeout"));
    }, 15000);
    replies.set(id, (result) => {
      clearTimeout(timer);
      result.error ? fail(Error(result.error)) : ok(result);
    });
    server.stdin.write(JSON.stringify({ id, action, data }) + "\n");
  });
}
try {
  const key = join(dir, "fictional-key");
  execFileSync("/usr/bin/ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-f",
    key,
  ], { stdio: "ignore" });
  execFileSync("/usr/bin/ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-f",
    key + "-wrong",
  ], { stdio: "ignore" });
  server = spawn("python3", [
    "-u",
    "-B",
    resolve("product/testing/transfer/shortcut_fixture.py"),
    join(dir, "journal.sqlite3"),
    key,
  ], { cwd: process.cwd(), env, stdio: ["pipe", "pipe", "pipe"] });
  let lines = "";
  server.stdout.on("data", (chunk) => {
    lines += chunk.toString();
    let n;
    while ((n = lines.indexOf("\n")) >= 0) {
      const line = lines.slice(0, n);
      lines = lines.slice(n + 1);
      if (line.startsWith("TEST_RESULT ")) {
        const result = JSON.parse(line.slice(12));
        replies.get(result.id)?.(result);
        replies.delete(result.id);
      }
    }
  });
  const url = await waitOutput(
    server,
    "stdout",
    /http:\/\/127\.0\.0\.1:\d+\//,
    "server",
  );
  const profile = join(dir, "profile");
  const chromeArgs = [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "--remote-debugging-port=0",
    `--user-data-dir=${profile}`,
    "about:blank",
  ];
  assert(
    chromeArgs.includes("--use-mock-keychain") &&
      chromeArgs.includes(`--user-data-dir=${profile}`),
  );
  chrome = spawn(
    process.env.CHROME_BIN ||
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    chromeArgs,
    { env, stdio: ["ignore", "ignore", "pipe"] },
  );
  const endpoint = await waitOutput(chrome, "stderr", /ws:\/\/\S+/, "Chrome");
  chrome.stderr.on("data", (chunk) => {
    if (/keychain.*(prompt|dialog)/i.test(chunk.toString())) {
      chrome.kill();
      process.exitCode = 1;
      console.error("Keychain prompt detected");
    }
  });
  socket = new WebSocket(endpoint);
  await new Promise((ok, fail) => {
    socket.onopen = ok;
    socket.onerror = fail;
  });
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      msg.error ? p.fail(Error(msg.error.message)) : p.ok(msg.result);
    }
  };
  const { targetId } = await command("Target.createTarget", {
    url: "about:blank",
  });
  ({ sessionId: sid } = await command("Target.attachToTarget", {
    targetId,
    flatten: true,
  }));
  await send("Runtime.enable");
  await send("Page.enable");
  await command("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dir, eventsEnabled: true });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await send("Page.navigate", { url });
  await until(
    () =>
      [...document.querySelectorAll("button,a")].some((e) =>
        e.textContent.trim() === "Phone import"
      ),
    "navigation",
  );
  await click("Phone import");
  await until(
    () => document.body.innerText.includes("Set up iPhone sync"),
    "setup",
  );
  await until(() => document.querySelector('.shortcut-guide .shortcut-option-links'), 'shortcut guide');
  const visibleDownloads = await evaluate(() => ['/sync-pacefold.shortcut', '/sync-health.shortcut', '/sync-activity.shortcut', '/share-strong.shortcut'].every(path => {
    return [...document.querySelectorAll(`a[href="${path}"]`)].some(link =>
      link.checkVisibility() && link.getBoundingClientRect().width > 0);
  }));
  assert.equal(visibleDownloads, true, "All four Shortcut downloads are visible before setup");
  const exportGuideText = [
    "Before you set up Health sync",
    "Start with a full Apple Health export. Searching years of history in a Shortcut can take a very long time or make it appear stuck.",
    "On your iPhone, open Health, tap your profile picture or initials, then choose Export All Health Data.",
    "AirDrop the ZIP privately to this Mac.",
    "Keep the ZIP intact. Unzip a separate copy and keep export.xml.",
    "Stop Pacefold, then open Choose Pacefold Exports.command and select export.xml for this session.",
    "Check that Imported history on this page shows your Apple Health dates.",
    "Pacefold reads supported daily summaries from export.xml and never changes the file. Don’t use Choose a JSON file for this export.",
  ];
  const exportGuide = () => evaluate(() => {
    const host = document.querySelector(".shortcut-guide [data-export-guide]");
    const details = host.querySelector("details");
    return {
      form: details ? "disclosure" : "callout",
      open: details ? details.open : true,
      summary: details?.querySelector("summary").textContent ?? null,
      text: [...host.querySelectorAll("strong,p,li")].map((node) => node.textContent),
      aboveSetup: host.nextElementSibling.matches("[data-shortcuts]"),
    };
  });
  assert.deepEqual(await exportGuide(), { form: "callout", open: true, summary: null, text: exportGuideText, aboveSetup: true }, "export guide is open before any catch-up date");
  assert.equal(await evaluate(() => document.querySelector("[data-catch-up]").childElementCount), 0, "no catch-up line without a date");
  assert.equal(await evaluate(() => document.body.innerText.includes("Choose a JSON file")), true, "JSON import stays available");
  const replacementGuide = await evaluate(() => {
    const guide = document.querySelector(".shortcut-guide");
    return {
      callout: guide.textContent.includes("Already using Pacefold shortcuts?") && guide.textContent.includes("Install the replacement Health or Activity shortcut on your iPhone once. Use your existing Mac name, account, port and SSH key. Reapply any custom list in the first Text action."),
      links: [...guide.querySelectorAll(":scope > .shortcut-option-links a")].map((link) => ({
        href: link.getAttribute("href"),
        label: link.getAttribute("aria-label"),
        updated: link.querySelector(":scope > span")?.textContent === "Updated",
      })),
      summaries: [...guide.querySelectorAll(":scope > details > summary")].map((summary) => summary.textContent.trim()),
      paragraphs: [...guide.querySelectorAll("p")].map((p) => p.textContent.trim()),
      bodies: Object.fromEntries([...guide.querySelectorAll(":scope > details")].map((details) => [details.querySelector(":scope > summary").textContent.trim(), details.querySelector(":scope > p")?.textContent.trim()])),
    };
  });
  assert.equal(replacementGuide.callout, true, "replacement callout is shown above the downloads");
  assert.deepEqual(replacementGuide.links, [
    { href: "/sync-health.shortcut", label: "Download Health shortcut, updated replacement, experimental", updated: true },
    { href: "/sync-activity.shortcut", label: "Download Activity shortcut, updated replacement", updated: true },
    { href: "/share-strong.shortcut", label: "Download Share Strong to Pacefold", updated: false },
    { href: "/sync-pacefold.shortcut", label: "Download Sync Pacefold for steps", updated: false },
  ], "Health and Activity are marked Updated and keep their hrefs");
  assert.ok(replacementGuide.summaries.includes("How Health and Activity read your iPhone data"), "Health and Activity disclosure is present");
  assert.ok(replacementGuide.summaries.includes("If “No Samples Found” appears"), "No Samples Found disclosure is present");
  assert.ok(replacementGuide.paragraphs.includes("Health and Activity shortcuts installed before this version, including the two-day version, can’t catch up. Download Health or Activity again."), "replacement callout explains the catch-up reinstall");
  assert.equal(replacementGuide.bodies["How Health and Activity read your iPhone data"], "Health and Activity each resume from their own last saved day, or from a newer export.xml date, and run through today. The first day is checked again so late readings can be reviewed. A day counts as saved only after you accept its readings. A valid recorded zero stays zero. Adding a measurement later doesn’t fill in earlier days.", "Health and Activity disclosure body describes catching up");
  assert.equal(replacementGuide.bodies["If “No Samples Found” appears"], "If iOS shows No Samples Found for a measurement your iPhone doesn’t record, remove that measurement, such as Exercise Minutes, from the first Text action and run again. The checklist here is for Sync Pacefold Health only.", "No Samples Found disclosure body names the unrecorded measurement");
  const disclosureOpen = (text) => evaluate((text) => [...document.querySelectorAll(".shortcut-guide > details")].find((details) => details.querySelector(":scope > summary").textContent.trim() === text).open, text);
  for (const text of ["How Health and Activity read your iPhone data", "If “No Samples Found” appears"]) {
    await tabUntil(text);
    await pressEnter();
    assert.equal(await disclosureOpen(text), true, `Enter opens ${text}`);
    await pressEnter();
    assert.equal(await disclosureOpen(text), false, `Enter closes ${text}`);
  }
  const unavailableShortcuts = await evaluate(async () => {
    const {mount} = await import('/transfer/index.js');
    const host = document.createElement('div');
    document.body.append(host);
    const cleanup = mount(host, {get: () => ({}), history: {apple:{}, strong:{}}, go() {}});
    const paths = ['/sync-pacefold.shortcut', '/sync-health.shortcut', '/sync-activity.shortcut', '/share-strong.shortcut'];
    const visible = paths.every(path => host.querySelector(`a[href="${path}"]`)?.checkVisibility());
    const help = host.querySelector('[data-shortcuts]')?.textContent || '';
    cleanup(); host.remove();
    return {visible, help};
  });
  assert.equal(unavailableShortcuts.visible, true, "Downloads remain available when receiver is off");
  assert.match(unavailableShortcuts.help, /receiver is unavailable/i);
  const pairingUnavailable = await evaluate(() => {
    const pair = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Pair your iPhone');
    if (!pair || !pair.getBoundingClientRect().width) throw Error('Pair your iPhone is not visible');
    pair.focus(); pair.click();
    return {expanded: pair.getAttribute('aria-expanded'), text: document.querySelector('[data-phone-setup]')?.innerText};
  });
  assert.equal(pairingUnavailable.expanded, 'true');
  assert.match(pairingUnavailable.text, /sync-address/);
  await escape();
  assert.deepEqual(await evaluate(() => ({hidden: document.querySelector('[data-phone-setup]').hidden, focus: document.activeElement.textContent, expanded: document.activeElement.getAttribute('aria-expanded')})),
    {hidden: true, focus: 'Pair your iPhone', expanded: 'false'}, 'Escape closes pairing steps and returns focus');
  const pairingActive = await evaluate(async () => {
    const {mountSync} = await import('/phone-sync.js');
    const host = document.createElement('div');
    host.innerHTML = '<h1>Phone import</h1><section data-phone-pairing></section>';
    document.body.append(host);
    let action = '';
    const render = mountSync(host, {action: value => { action = value; }, poll() {}, choose() {}});
    render({message:'', lastSync:null, paired:false, qr:null, hasPending:false, changes:[]});
    const pair = [...host.querySelectorAll('button')].find(b => b.textContent.trim() === 'Pair your iPhone');
    pair.click();
    const result = {action, placeholders:host.querySelectorAll('[data-phone-pairing]').length};
    host.remove();
    return result;
  });
  assert.deepEqual(pairingActive, {action:'pair', placeholders:0});
  // A wrong bulk action or a stale list would send the wrong Health measurements to the iPhone.
  await click('Choose Health measurements');
  const selectionChecks = await evaluate(() => {
    const panel = document.querySelector('.shortcut-measurements');
    const output = panel.querySelector('textarea');
    const named = text => [...panel.querySelectorAll('button')].find(item => item.textContent === text);
    const filter = panel.querySelector('input[type=search]');
    const state = () => ({count: panel.querySelector('.pf-checklist__count').textContent, text: output.value, disabled: named('Copy selection').disabled});
    const opened = {dialogs: document.querySelectorAll('dialog').length, visible: panel.checkVisibility(), focused: document.activeElement === filter};
    const total = panel.querySelectorAll('input[type=checkbox]').length;
    const initial = state();
    named('Select all').click();
    const all = state();
    named('Clear').click();
    const none = state();
    named('Defaults').click();
    const restored = state();
    const toggle = name => {
      [...panel.querySelectorAll('label')].find(item => item.textContent === name).querySelector('input').click();
      return state();
    };
    const single = ['Swimming Distance', 'Sleep', 'Swimming Distance', 'Sleep'].map(toggle);
    filter.value = 'swim'; filter.dispatchEvent(new Event('input', {bubbles: true}));
    named('Select all').click();
    const filtered = state();
    return {opened, total, initial, all, none, restored, single, filtered};
  });
  const defaultSelection = 'Steps, Resting Heart Rate, Heart Rate Variability, Active Calories, Walking + Running Distance';
  const {total} = selectionChecks;
  assert.deepEqual(selectionChecks.opened, {dialogs: 0, visible: true, focused: true});
  assert.deepEqual(selectionChecks.initial, {count: `5 of ${total} selected`, text: defaultSelection, disabled: false});
  assert.equal(selectionChecks.all.count, `${total} of ${total} selected`);
  assert.equal(selectionChecks.all.text.split(', ').length, total);
  assert.deepEqual(selectionChecks.none, {count: `0 of ${total} selected`, text: '', disabled: true});
  assert.deepEqual(selectionChecks.restored, selectionChecks.initial);
  // Ticking two single measurements, then unticking each, changes only that entry.
  assert.deepEqual(selectionChecks.single, [
    {count: `6 of ${total} selected`, text: `${defaultSelection}, Swimming Distance`, disabled: false},
    {count: `7 of ${total} selected`, text: `${defaultSelection}, Swimming Distance, Sleep`, disabled: false},
    {count: `6 of ${total} selected`, text: `${defaultSelection}, Sleep`, disabled: false},
    selectionChecks.initial,
  ]);
  assert.match(selectionChecks.filtered.text, /Swimming Distance/);
  assert(Number.parseInt(selectionChecks.filtered.count, 10) < total, 'Select all acts on the filtered choices only');
  // The first Escape empties the filter, the second closes the panel.
  await escape();
  await escape();
  assert.deepEqual(await evaluate(() => ({hidden: document.querySelector('.shortcut-measurements').hidden, focus: document.activeElement.textContent})),
    {hidden: true, focus: 'Choose Health measurements'}, 'Escape closes the measurements and returns focus');
  if (process.env.PACEFOLD_TEST_SCREENSHOTS === '1') {
    await click('Choose Health measurements');
    await evaluate(() => document.querySelector('.shortcut-measurements').scrollIntoView());
    await writeFile('/tmp/pf-health-picker-narrow.png', Buffer.from((await send('Page.captureScreenshot', {format:'png'})).data, 'base64'));
    await send('Emulation.setDeviceMetricsOverride', {width:1280,height:880,deviceScaleFactor:1,mobile:false});
    await evaluate(() => document.querySelector('.shortcut-measurements').scrollIntoView());
    await writeFile('/tmp/pf-health-picker-desktop.png', Buffer.from((await send('Page.captureScreenshot', {format:'png'})).data, 'base64'));
    await send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  }
  await send('Page.reload');
  await until(() => document.querySelector('.shortcut-measurements textarea'), 'measurement reset');
  assert.equal(await evaluate(() => document.querySelector('.shortcut-measurements textarea').value), selectionChecks.initial.text);
  const pageBeforeSetup = await evaluate(() => {
    document.querySelector('.shortcut-setup button').scrollIntoView({block:'center'});
    return {scroll:window.scrollY, guide:document.querySelector('.shortcut-guide').getBoundingClientRect().top};
  });
  await click("Set up iPhone sync");
  await until(
    () => document.body.innerText.includes("Step 1 of 4"),
    "first setup step",
  );
  const pageDuringSetup = await evaluate(() => ({scroll:window.scrollY, guide:document.querySelector('.shortcut-guide').getBoundingClientRect().top}));
  assert.deepEqual(pageDuringSetup, pageBeforeSetup, "Opening setup leaves the page in place");
  const visibleDetails = () => [...document.querySelectorAll(".shortcut-step:not([hidden]) .shortcut-value")]
    .map((row) => row.innerText);
  assert.match((await evaluate(visibleDetails)).join(" "), /Pacefold-Mac\.local/);
  assert.match((await evaluate(visibleDetails)).join(" "), /person/);
  await click("Close setup");
  const pageAfterSetup = await evaluate(() => ({scroll:window.scrollY, guide:document.querySelector('.shortcut-guide').getBoundingClientRect().top}));
  assert.deepEqual(pageAfterSetup, pageBeforeSetup, "Closing setup leaves the page in place");
  await click("Set up iPhone sync");
  await escape();
  assert.deepEqual(await evaluate(() => ({hidden: document.querySelector('.shortcut-wizard').hidden, focus: document.activeElement.textContent})),
    {hidden: true, focus: 'Set up iPhone sync'}, 'Escape closes setup and returns focus');
  await until(
    () =>
      [...document.querySelectorAll("button")].some((e) =>
        e.textContent === "Set up iPhone sync" && !e.hidden
      ),
    "cancel setup",
  );
  const untouched = await evaluate(async () => {
    const r = await fetch("/api/bootstrap", { headers: { "X-Pacefold": "1" } });
    return (await r.json()).modules.transfer || null;
  });
  assert.equal(untouched, null, "cancel leaves journal unchanged");
  assert.equal(
    (await phone("status")).running,
    false,
    "cancel leaves receiver stopped",
  );
  await click("Set up iPhone sync");
  if (process.env.PACEFOLD_TEST_SCREENSHOTS === "1") {
    await writeFile(
      "/tmp/pf-ssh-narrow.png",
      Buffer.from(
        (await send("Page.captureScreenshot", { format: "png" })).data,
        "base64",
      ),
    );
    await send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 880,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await writeFile(
      "/tmp/pf-ssh-desktop.png",
      Buffer.from(
        (await send("Page.captureScreenshot", { format: "png" })).data,
        "base64",
      ),
    );
    await send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
  }
  const wizardLinks = await evaluate(() => [...document.querySelectorAll(".shortcut-wizard .shortcut-step:not([hidden]) a.shortcut-download")].map((link) => ({
    href: link.getAttribute("href"),
    download: link.getAttribute("download"),
    label: link.getAttribute("aria-label"),
    updated: link.querySelector(":scope > span")?.textContent === "Updated",
  })));
  assert.deepEqual(wizardLinks, [
    { href: "/sync-activity.shortcut", download: "Sync Pacefold Activity.shortcut", label: "Download Activity shortcut, updated replacement", updated: true },
    { href: "/sync-health.shortcut", download: "Sync Pacefold Health.shortcut", label: "Download Health shortcut, updated replacement, experimental", updated: true },
  ], "guided setup Step 1 offers the latest Activity and Health shortcuts");
  let downloadResolve;
  const downloaded = new Promise((resolve) => { downloadResolve = resolve; });
  const previousMessage = socket.onmessage;
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "Browser.downloadProgress" && message.params.state === "completed") downloadResolve();
    previousMessage(event);
  };
  await evaluate(() => document.querySelector('.shortcut-wizard a[href="/sync-activity.shortcut"]').click());
  await until(() => document.body.innerText.includes("Step 2 of 4"), "download advances setup");
  await Promise.race([downloaded, new Promise((_, reject) => setTimeout(() => reject(Error("download timed out")), 10000))]);
  socket.onmessage = previousMessage;
  const downloadedActivity = await readFile(join(dir, "Sync Pacefold Activity.shortcut"));
  assert.equal(downloadedActivity.subarray(0, 4).toString(), "AEA1");
  assert.deepEqual(downloadedActivity, await readFile(resolve("apple/Shortcuts/Signed/Sync Pacefold Activity.shortcut")), "wizard downloads the latest signed Activity shortcut");
  await click("Back");
  await until(() => document.body.innerText.includes("Step 1 of 4"), "back to download");
  await click("Continue");
  assert.match((await evaluate(visibleDetails)).join(" "), /Pacefold-Mac\.local/);
  assert.match((await evaluate(visibleDetails)).join(" "), /person/);
  const portPresentation = await evaluate(async () => {
    const {mountShortcutSetup} = await import('/shortcut-setup.js');
    const host = document.createElement('div');
    document.body.append(host);
    const app = {state:{}, action(){}, poll(){}, choose(){}, confirmFirst(){}};
    const render = mountShortcutSetup(host, app);
    host.querySelector('button').click();
    const state = {host:'Pacefold-Mac.local',user:'person',port:8744};
    render(state);
    const first = host.querySelector('.shortcut-step:not([hidden])').innerText;
    [...host.querySelectorAll('button')].find(button => button.textContent === 'Continue').click();
    const step = () => host.querySelector('.shortcut-step:not([hidden])').innerText;
    const normal = step();
    const normalRows = [...host.querySelectorAll('.shortcut-step:not([hidden]) .shortcut-value')].map(row => row.querySelector('dt').textContent);
    render({...state,port:9876});
    const custom = step();
    host.remove();
    return {first,normal,normalRows,custom};
  });
  assert.match(portPresentation.first, /Host/);
  assert.match(portPresentation.first, /User/);
  assert.deepEqual(portPresentation.normalRows, ['Host (Mac local name)', 'User (Mac account name)']);
  assert.match(portPresentation.normal, /8744 is already set/i);
  assert.match(portPresentation.custom, /9876/);
  assert.match(portPresentation.custom, /Run Script over SSH/);
  await click("Continue");
  const pub = (await phone("public")).key;
  await evaluate((value) => {
    const key = document.querySelector("#shortcut-public-key");
    key.value = value;
    key.dispatchEvent(new Event("input", { bubbles: true }));
  }, pub);
  await click("Allow this iPhone");
  await until(
    () => document.body.innerText.includes("Mac fingerprint:"),
    "host identity",
  );
  await until(() => document.querySelector("[data-export-guide] details"), "export guide folds away");
  assert.deepEqual(await exportGuide(), { form: "disclosure", open: false, summary: "How to start with a full Apple Health export", text: exportGuideText, aboveSetup: true }, "export guide is a closed disclosure once a date exists");
  const catchUp = () => evaluate(() => {
    const host = document.querySelector("[data-catch-up]");
    return { lines: [...host.children].map((line) => line.textContent), aboveDownloads: host.nextElementSibling.matches(".shortcut-option-links") };
  });
  const [exportDay, firstDay, latestDay] = await evaluate(async () => {
    const { formatDay } = await import("/ui.js");
    return ["2020-01-01", "2020-01-02", "2020-01-03"].map((day) => formatDay(day));
  });
  assert.deepEqual(await catchUp(), { lines: [`Health catches up from ${exportDay} through today.`, `Activity catches up from ${exportDay} through today.`], aboveDownloads: true });
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const date = yesterday.toLocaleDateString("en-CA");
  const data = { version: 1, days: [{ date, steps: 5000 }], events: [] };
  assert.notEqual(
    (await phone("wrong-key", data)).exit,
    0,
    "unknown key rejected",
  );
  const sent = await phone("arbitrary", data);
  assert.equal(sent.exit, 0, "fictional SSH delivery");
  assert(!sent.output.includes("UNRESTRICTED"), "requested command ignored");
  await click("Check connection");
  await until(
    () => document.body.innerText.includes("Check your first reading"),
    "first comparison",
  );
  const before = await evaluate(async () => {
    const r = await fetch("/api/bootstrap", { headers: { "X-Pacefold": "1" } });
    return (await r.json()).modules.transfer || null;
  });
  assert.equal(before, null, "first reading waits for confirmation");
  await click("Discard reading");
  await answer("Cancel");
  assert.equal(await evaluate(() => !document.querySelector('.pf-confirm') && document.querySelector('.shortcut-review').innerText.includes('Check your first reading')), true, "Cancel keeps the pending reading");
  await click("Discard reading");
  await answer("Discard");
  await until(
    () => !document.body.innerText.includes("Check your first reading"),
    "discard completed",
  );
  const discarded = await evaluate(async () => {
    const r = await fetch("/api/bootstrap", { headers: { "X-Pacefold": "1" } });
    return (await r.json()).modules.transfer || null;
  });
  assert.equal(discarded, null, "discard leaves journal unchanged");
  assert.equal(
    (await phone("send", data)).exit,
    0,
    "resubmit discarded reading",
  );
  await click("Check connection");
  await until(
    () => document.body.innerText.includes("Check your first reading"),
    "resubmission still requires confirmation",
  );
  const resubmitted = await evaluate(async () => {
    const r = await fetch("/api/bootstrap", { headers: { "X-Pacefold": "1" } });
    return (await r.json()).modules.transfer || null;
  });
  assert.equal(resubmitted, null, "resubmission remains unsaved");
  await click("Matches Health");
  await until(
    () =>
      document.body.innerText.includes("Phone data is up to date on this Mac."),
    "first save",
  );
  assert.match((await phone("send", data)).output, /applied/i, "duplicate");
  // A catch-up sends several days at once. Each date must show only what arrived for it, including a real zero.
  const phoneDate = new Date().toLocaleDateString("en-CA");
  assert.equal((await phone("send-raw", `Pacefold Health Range 1\nhealth\n${phoneDate}\n`)).output, "2020-01-01|2019-12-31");
  const catchUpDays = `Pacefold Health 2\nhealth\n2020-01-01\n${phoneDate}\nsteps|2020-01-02|4000|count\nsteps|2020-01-03|4100|count\nactiveEnergyKcal|2020-01-03|0|kcal\n`;
  assert.match((await phone("send-raw", catchUpDays)).output, /received/i, "catch-up submitted");
  await until(() => document.body.innerText.includes("Check your first readings"), "multi-day comparison");
  const comparison = await evaluate(() => {
    const review = document.querySelector(".shortcut-review");
    return {
      text: review.innerText,
      days: [...review.querySelectorAll("[data-day]")].map((group) => ({ label: group.querySelector("strong").textContent, rows: [...group.querySelectorAll("li")].map((row) => row.textContent) })),
      steps: [4000, 4100].map((count) => `Steps ${count.toLocaleString()}`),
      narrow: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  assert.match(comparison.text, /Compare these readings with Health on your iPhone\. Each date shows only the values Pacefold received\./);
  assert.deepEqual(comparison.days, [
    { label: firstDay, rows: [comparison.steps[0]] },
    { label: latestDay, rows: [comparison.steps[1], "Active energy 0 kcal"] },
  ], "each date lists only its own readings");
  assert.equal(comparison.narrow, true, "multi-day comparison fits a narrow screen");
  await click("Discard readings");
  assert.match(await evaluate(() => document.querySelector(".pf-confirm").innerText), /Discard these pending readings\?/);
  await answer("Cancel");
  await click("Matches Health");
  await until(
    (line) => !document.querySelector(".shortcut-review").innerText.includes("Check your first readings") && document.querySelector("[data-catch-up]").innerText.includes(line),
    "multi-day save advances Health",
    `Health catches up from ${latestDay} through today.`,
  );
  assert.deepEqual((await catchUp()).lines, [`Health catches up from ${latestDay} through today.`, `Activity catches up from ${exportDay} through today.`]);
  // The first readings of newly enabled metrics need their own comparison.
  const health = `Pacefold Health 1\n${date}\nsteps|5000|count\nactiveEnergyKcal|218|kcal\nrestingHeartRateBpm|55|bpm\nwalkingRunningKm|1|unsupported\n`;
  assert.match((await phone("send-raw", health)).output, /received/i, "health submitted");
  await until(() => document.body.innerText.includes("Check your first reading"), "new metric comparison");
  const pendingHealth = await evaluate(async (date) => {
    const r = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    return (await r.json()).modules.transfer.data.days.find(day => day.date === date);
  }, date);
  assert.equal(pendingHealth.steps, 5000);
  assert.equal(pendingHealth.activeEnergyKcal, undefined, "new reading not saved before review");
  assert.match(await evaluate(() => document.querySelector('.shortcut-review').innerText), /218.*kcal/i);
  assert.match(await evaluate(() => document.querySelector('.shortcut-review').innerText), /55.*bpm/i);
  assert.match(await evaluate(() => document.querySelector('.shortcut-review').innerText), /Steps.*5,?000/i, "known fields included in comparison");
  assert.match(await evaluate(() => document.querySelector('.shortcut-setup').innerText), /1 measurements? could not be read or used/i);
  assert.equal(pendingHealth.walkingRunningKm, undefined, "unsupported unit remains unknown");
  const coverage = await evaluate(() => {
    const details = document.querySelector('.shortcut-health-coverage');
    details.open = true;
    return details.innerText;
  });
  assert.match(coverage, /Included[\s\S]*Active energy[\s\S]*Resting heart rate|Included[\s\S]*Resting heart rate[\s\S]*Active energy/i);
  assert.match(coverage, /Unavailable or not requested[\s\S]*Walking and running distance/i);
  if (process.env.PACEFOLD_TEST_SCREENSHOTS === "1") {
    await writeFile('/tmp/pf-health-narrow.png', Buffer.from((await send('Page.captureScreenshot', {format:'png'})).data, 'base64'));
    await send('Emulation.setDeviceMetricsOverride', {width:1280,height:880,deviceScaleFactor:1,mobile:false});
    await writeFile('/tmp/pf-health-desktop.png', Buffer.from((await send('Page.captureScreenshot', {format:'png'})).data, 'base64'));
    await send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  }
  await click("Matches Health");
  await until(() => document.body.innerText.includes("Phone data is up to date on this Mac."), "new metrics saved");
  const approvedHealth = await evaluate(async (date) => {
    const r = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    return (await r.json()).modules.transfer.data.days.find(day => day.date === date);
  }, date);
  assert.equal(approvedHealth.steps, 5000);
  assert.equal(approvedHealth.activeEnergyKcal, 218);
  assert.equal(approvedHealth.restingHeartRateBpm, 55);
  const correctedHealth = `Pacefold Health 1\n${date}\nactiveEnergyKcal|250|kcal\nrestingHeartRateBpm|55|bpm\n`;
  assert.match((await phone("send-raw", correctedHealth)).output, /received/i);
  await until(() => document.body.innerText.includes("Choose which reading to keep"), "health correction review");
  const beforeCorrection = await evaluate(async (date) => {
    const r = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    return (await r.json()).modules.transfer.data.days.find(day => day.date === date);
  }, date);
  assert.equal(beforeCorrection.activeEnergyKcal, 218, "correction waits for choice");
  await click("Use iPhone reading");
  await until(() => document.body.innerText.includes("Phone data is up to date on this Mac."), "health correction saved");
  const today = new Date().toLocaleDateString("en-CA");
  const newDay = {
    version: 1,
    days: [{ date: today, steps: 3000 }],
    events: [],
  };
  assert.equal((await phone("send", newDay)).exit, 0);
  await evaluate(() =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(Error("new day did not save"));
      }, 15000);
      const observer = new MutationObserver(async () => {
        const r = await fetch("/api/bootstrap", {
          headers: { "X-Pacefold": "1" },
        });
        if ((await r.json()).modules.transfer?.data.days.length === 4) {
          clearTimeout(timer);
          observer.disconnect();
          resolve();
        }
      });
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    })
  );
  const changed = { version: 1, days: [{ date, steps: 6000 }], events: [] };
  assert.equal((await phone("send", changed)).exit, 0);
  await until(
    () => document.body.innerText.includes("Choose which reading to keep"),
    "conflict",
  );
  await click("Use iPhone reading");
  await until(
    () =>
      document.body.innerText.includes("Phone data is up to date on this Mac."),
    "changed count saved",
  );
  const csv = `Date,Workout Name,Exercise Name,Set Order,Weight,Reps,Notes\n${date} 09:00:00,PRIVATE_WORKOUT_SENTINEL,Example squat,1,60,8,PRIVATE_NOTE_SENTINEL\n`;
  assert.match((await phone("send-raw", csv)).output, /received/i, "Strong submitted");
  await until(() => document.body.innerText.includes("Review Strong workouts"), "Strong preview");
  const pendingInbox = await readFile(join(dir, 'journal.sqlite3.shortcut-sync', 'state.json'), 'utf8');
  assert(!pendingInbox.includes('PRIVATE_NOTE_SENTINEL'), 'notes excluded from pending receiver state');
  assert(!pendingInbox.includes('PRIVATE_WORKOUT_SENTINEL'), 'workout names excluded from pending receiver state');
  assert.match(await evaluate(() => document.querySelector('.shortcut-review').innerText), /Example squat/);
  const beforeStrong = await evaluate(async () => {
    const r = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    return (await r.json()).modules.transfer.data;
  });
  assert.equal(beforeStrong.strongSessions?.length || 0, 0, "Strong waits for consent");
  await click("Add Strong workouts");
  await until(() => document.body.innerText.includes("Phone data is up to date on this Mac."), "Strong saved");
  assert.match((await phone("send-raw", csv)).output, /applied/i, "Strong duplicate skipped");
  const correctedCsv = `Date,Workout Name,Exercise Name,Set Order,Weight,Reps,Notes\n${date} 09:00:00,PRIVATE_WORKOUT_SENTINEL,Example squat,1,65,8,PRIVATE_NOTE_SENTINEL\n`;
  assert.match((await phone("send-raw", correctedCsv)).output, /received/i);
  await until(() => document.body.innerText.includes("Review Strong workouts"), "changed Strong preview");
  const oldStrong = await evaluate(async () => {
    const r = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    return (await r.json()).modules.transfer.data.strongSessions;
  });
  assert.equal(oldStrong[0].sets[0].load, 60, "changed Strong waits for preview");
  await click("Add Strong workouts");
  await until(() => document.body.innerText.includes("Choose which reading to keep"), "Strong conflict choice");
  await click("Use iPhone reading");
  await until(() => document.body.innerText.includes("Phone data is up to date on this Mac."), "Strong change saved");
  await send("Page.reload");
  await until(
    () => document.body.innerText.includes("Remove iPhone connection"),
    "reload",
  );
  const saved = await evaluate(async (date) => {
    const r = await fetch("/api/bootstrap", { headers: { "X-Pacefold": "1" } });
    return (await r.json()).modules.transfer.data.days.find((day) =>
      day.date === date
    ).steps;
  }, date);
  assert.equal(saved, 6000, "reading persists");
  const fullJournal = await evaluate(async () => {
    const r = await fetch('/api/bootstrap', {headers:{'X-Pacefold':'1'}});
    return (await r.json()).modules.transfer.data;
  });
  assert.equal(fullJournal.strongSessions.length, 1);
  assert.equal(fullJournal.strongSessions[0].sets[0].exercise, 'Example squat');
  assert.equal(fullJournal.strongSessions[0].sets[0].load, 65);
  assert.equal(fullJournal.days.find(day => day.date === date).activeEnergyKcal, 250);
  assert(!JSON.stringify(fullJournal).includes('PRIVATE_NOTE_SENTINEL'), 'notes excluded from journal');
  assert(!JSON.stringify(fullJournal).includes('PRIVATE_WORKOUT_SENTINEL'), 'workout names excluded from journal');
  const inboxFile = await readFile(join(dir, 'journal.sqlite3.shortcut-sync', 'state.json'), 'utf8');
  assert(!inboxFile.includes('PRIVATE_NOTE_SENTINEL'), 'notes excluded from receiver state');
  for (const filename of ['journal.sqlite3', 'journal.sqlite3-wal']) {
    let bytes;
    try { bytes = await readFile(join(dir, filename)); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    assert(!bytes.includes(Buffer.from('PRIVATE_NOTE_SENTINEL')), 'notes excluded from journal files');
    assert(!bytes.includes(Buffer.from('PRIVATE_WORKOUT_SENTINEL')), 'workout names excluded from journal files');
  }
  await click('Training');
  await until(() => document.querySelector('.pf-training-deep-dive'), 'training view');
  await evaluate(() => { document.querySelector('.pf-training-deep-dive').open = true; });
  await until(() => document.body.innerText.includes('Example squat'), 'Strong visible in Training');
  assert.equal(await evaluate(() => [...document.querySelectorAll('.pf-training select option')].filter(option => option.value === 'Example squat').length), 1, 'Strong exercise listed once');
  await click('Phone import');
  await until(() => document.body.innerText.includes('Remove iPhone connection'), 'return to phone import');
  assert.equal(
    await evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    "narrow layout",
  );
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
  });
  await send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Tab",
    code: "Tab",
    windowsVirtualKeyCode: 9,
  });
  assert.equal(
    await evaluate(() => document.activeElement !== document.body),
    true,
    "keyboard focus",
  );
  await click("Remove iPhone connection");
  await answer("Remove connection");
  await until(
    () => document.body.innerText.includes("Set up iPhone sync"),
    "revoke",
  );
  assert.equal(
    (await phone("status")).running,
    false,
    "receiver stops after revocation",
  );
  assert.notEqual(
    (await phone("send", data)).exit,
    0,
    "revoked key cannot submit",
  );
  console.log(
    "PASS fictional guided SSH setup, Health comparison, Strong preview, privacy, conflicts, reload and revocation",
  );
} catch (e) {
  console.error("FAIL", e.message);
  process.exitCode = 1;
} finally {
  socket?.close();
  chrome?.kill();
  server?.kill();
  chrome?.stderr?.destroy();
  server?.stdin?.destroy();
  server?.stdout?.destroy();
  server?.stderr?.destroy();
  await rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
