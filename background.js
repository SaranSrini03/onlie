// background.js (service worker)
// Listens for messages from sidebar and executes safe browser actions.

console.log("Background service worker started.");

// Helper: create a new tab
async function openUrl(url, active = true) {
  return browser.tabs.create({ url, active });
}

// Helper: search on Google
async function searchQuery(q) {
  const url = "https://www.google.com/search?q=" + encodeURIComponent(q);
  return openUrl(url, true);
}

// Helper: run a script in a tab (requires "scripting" permission and host_permissions)
async function runInTab(tabId, func, args = []) {
  try {
    // In Firefox MV3, scripting.executeScript works similarly
    const result = await browser.scripting.executeScript({
      target: { tabId },
      func,
      args
    });
    return result;
  } catch (e) {
    console.warn("runInTab failed:", e);
    throw e;
  }
}

// Simple screenshot (capture current tab visible area)
async function captureTab(tabId) {
  try {
    const tab = await browser.tabs.get(tabId);
    const winId = tab.windowId;
    const dataUrl = await browser.tabs.captureVisibleTab(winId);
    return dataUrl;
  } catch (e) {
    console.warn("captureTab failed:", e);
    throw e;
  }
}

// Switch to tab by id
async function switchToTab(tabId) {
  try {
    await browser.tabs.update(tabId, { active: true });
  } catch (e) {
    console.warn("switchToTab failed:", e);
  }
}

// Close tab
async function closeTab(tabId) {
  try {
    await browser.tabs.remove(tabId);
  } catch (e) {
    console.warn("closeTab failed:", e);
  }
}

// Execute a single action object
async function executeAction(action) {
  const t = action.type;
  try {
    if (t === "open_url") {
      return await openUrl(action.url, action.active !== false);
    }
    if (t === "open_youtube") {
      return await openUrl("https://www.youtube.com", true);
    }
    if (t === "open_new_tab") {
      return await openUrl("about:blank", true);
    }
    if (t === "search") {
      return await searchQuery(action.query || "");
    }
    if (t === "reload_tab") {
      const tabId = action.tabId;
      return await browser.tabs.reload(tabId);
    }
    if (t === "close_tab") {
      return await closeTab(action.tabId);
    }
    if (t === "switch_tab") {
      return await switchToTab(action.tabId);
    }
    if (t === "scroll") {
      // run scroll script inside tab
      return await runInTab(action.tabId, (amount, behavior) => {
        window.scrollBy({ top: amount || 500, left: 0, behavior: behavior || "smooth" });
        return true;
      }, [action.amount || 500, action.behavior || "smooth"]);
    }
    if (t === "click") {
      // click a selector in tab
      return await runInTab(action.tabId, (selector) => {
        const el = document.querySelector(selector);
        if (el) { el.click(); return true; }
        return false;
      }, [action.selector]);
    }
    if (t === "screenshot") {
      return await captureTab(action.tabId);
    }
    // unknown action
    console.warn("Unknown action type:", t);
    return null;
  } catch (e) {
    console.error("executeAction error for", action, e);
    return { error: String(e) };
  }
}

// Execute an array of actions sequentially (await each)
async function executeActionPlan(actions) {
  const results = [];
  for (const a of actions) {
    try {
      // small safety: ensure action has allowed structure
      if (!a || typeof a.type !== "string") {
        results.push({ error: "Invalid action format" });
        continue;
      }
      const r = await executeAction(a);
      results.push({ success: true, result: r });
      // small delay to avoid racing UI
      await new Promise(res => setTimeout(res, 200));
    } catch (e) {
      results.push({ error: String(e) });
    }
  }
  return results;
}

// Listen for messages from sidebar
browser.runtime.onMessage.addListener(async (msg, sender) => {
  // msg: { kind: 'execute_actions', actions: [...] }
  if (!msg || !msg.kind) return;
  if (msg.kind === "execute_actions") {
    try {
      const actions = msg.actions || [];
      const result = await executeActionPlan(actions);
      // optionally reply with results
      return Promise.resolve({ ok: true, results: result });
    } catch (e) {
      console.error("execute_actions failure", e);
      return Promise.resolve({ ok: false, error: String(e) });
    }
  }

  // direct command shortcuts
  if (msg.command === "open_youtube") {
    await openUrl("https://www.youtube.com");
    return;
  }
  if (msg.command === "open_new_tab") {
    await openUrl("about:blank");
    return;
  }
  if (msg.command === "search") {
    await searchQuery(msg.query || "");
    return;
  }
});
