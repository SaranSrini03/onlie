// sidebar.js - AI-powered command interpreter (Ultra mode)

// Small storage helper (browser.storage / chrome.storage fallback)
const Storage = (function () {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      return {
        async get(k) { return new Promise(r => chrome.storage.local.get(k, r)); },
        async set(obj) { return new Promise(r => chrome.storage.local.set(obj, r)); },
        async remove(k) { return new Promise(r => chrome.storage.local.remove(k, r)); }
      };
    }
    if (typeof browser !== 'undefined' && browser.storage && browser.storage.local) {
      return browser.storage.local;
    }
  } catch (e) { /* fallback */ }
  return {
    async get(k) { return { [k]: localStorage.getItem(k) }; },
    async set(obj) { Object.keys(obj).forEach(k => localStorage.setItem(k, obj[k])); },
    async remove(k) { localStorage.removeItem(k); }
  };
})();

const API_BASE = 'https://generativelanguage.googleapis.com/v1';
const PREFERRED_MODELS = [
  'models/gemini-2.5-flash',
  'models/gemini-2.5-flash-lite',
  'models/gemini-2.0-flash',
  'models/gemini-2.0-flash-lite',
  'models/gemini-2.5-pro'
];

const apikeyInput = document.getElementById('apikey');
const saveKeyBtn = document.getElementById('saveKey');
const useAICheck = document.getElementById('useAI');
const inputEl = document.getElementById('input');
const sendBtn = document.getElementById('send');
const logEl = document.getElementById('log');

function log(msg, cls) {
  const d = document.createElement('div');
  d.className = 'line';
  if (cls) d.classList.add(cls);
  d.textContent = msg;
  logEl.appendChild(d);
  logEl.scrollTop = logEl.scrollHeight;
}

// storage helpers for key/model
async function getApiKey() {
  const obj = await Storage.get('gemini_api_key');
  return obj && obj['gemini_api_key'] ? obj['gemini_api_key'] : null;
}
async function saveApiKey(key) {
  await Storage.set({ 'gemini_api_key': key });
}
async function getSavedModel() {
  const obj = await Storage.get('working_model');
  return obj && obj['working_model'] ? obj['working_model'] : null;
}
async function saveWorkingModel(m) {
  await Storage.set({ 'working_model': m });
}
async function removeApiKey() {
  await Storage.remove('gemini_api_key');
  await Storage.remove('working_model');
}

// ------------------- model discovery -------------------
async function fetchModelsList(apiKey) {
  const res = await fetch(`${API_BASE}/models?key=${encodeURIComponent(apiKey)}`);
  const json = await res.json();
  if (json.error) throw new Error(json.error.message || 'Failed to fetch models');
  if (!json.models) throw new Error('No models returned');
  return json.models.map(m => m.name);
}

async function detectBestModel(apiKey) {
  const available = await fetchModelsList(apiKey);
  for (const pref of PREFERRED_MODELS) if (available.includes(pref)) return pref;
  // fallback heuristics
  const flash = available.find(n => /flash/i.test(n));
  if (flash) return flash;
  const pro = available.find(n => /pro/i.test(n));
  if (pro) return pro;
  throw new Error('No compatible model found');
}

// ------------------- generate content (single-shot prompt expecting JSON array) -------------------
async function askGeminiForActions(apiKey, modelName, userText) {
  // Merge system instruction + actual user request into one user role
  const systemInstruction = `You are a browser-assistant that receives a single user instruction (in plain English).
Return a JSON array (no extra text) where each element is an action object.
Allowed action types and schemas:
1) { "type":"open_url", "url":"https://...", "active": true }
2) { "type":"open_youtube" }
3) { "type":"open_new_tab" }
4) { "type":"search", "query":"..." }
5) { "type":"reload_tab", "tabId": <tabId optional> }
6) { "type":"close_tab", "tabId": <tabId> }
7) { "type":"switch_tab", "tabId": <tabId> }
8) { "type":"scroll", "tabId": <tabId>, "amount": 500 }
9) { "type":"click", "tabId": <tabId>, "selector":"CSS selector" }
10) { "type":"screenshot", "tabId": <tabId> }
Only use allowed types. If ambiguous, return { "type": "prompt_user", "message": "..." }.
Output must be valid JSON array only — no commentary, no markdown, no extra text.`;

  const combined = `INSTRUCTIONS:\n${systemInstruction}\n\nUSER: ${userText}\n\nReturn only a JSON array of actions.`;

  const body = {
    contents: [
      // single user role
      { role: "user", parts: [{ text: combined }] }
    ],
    generationConfig: { maxOutputTokens: 512, temperature: 0.0 }
  };

  const url = `${API_BASE}/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  const json = await res.json();
  if (json.error) throw new Error(json.error.message || 'Gemini error');

  const text =
    json.candidates?.[0]?.content?.parts?.[0]?.text ||
    json.output?.[0]?.content?.[0]?.text;

  if (!text) throw new Error('No response from model');

  // try parse, strip code fences if needed
  let parsed;
  try { parsed = JSON.parse(text); }
  catch (e) {
    const cleaned = text.replace(/^\s*```(?:json)?\s*/, "").replace(/\s*```\s*$/, "").trim();
    try { parsed = JSON.parse(cleaned); }
    catch (e2) {
      throw new Error("Failed to parse JSON from model response: " + e2.message + " | raw: " + text.substring(0,300));
    }
  }

  if (!Array.isArray(parsed)) throw new Error("Model did not return an array of actions");
  return parsed;
}


// ------------------- main flow when user clicks Run -------------------
async function onRun() {
  const text = (inputEl.value || "").trim();
  if (!text) return;
  log("USER: " + text, "user");

  // get api key
  let key = await getApiKey();
  if (!key) {
    log("No API key found — please paste it in the box and click Save Key.", "warn");
    return;
  }

  // get or detect model
  let model = await getSavedModel();
  if (!model) {
    try {
      log("Detecting best model for your key...", "info");
      model = await detectBestModel(key);
      await saveWorkingModel(model);
      log("Using model: " + model, "info");
    } catch (e) {
      log("Model detection failed: " + e.message, "error");
      return;
    }
  }

  // If AI toggle off -> fallback to simple rule-based local parsing (fast)
  const useAI = useAICheck.checked;
  let actions = null;

  if (!useAI) {
    // Very simple: map keywords to a single action
    const t = text.toLowerCase();
    if (t.includes("open youtube")) actions = [{ type: "open_youtube" }];
    else if (t.startsWith("search ")) actions = [{ type: "search", query: t.replace(/^search\s+/, "") }];
    else if (t.includes("open a new tab") || t.includes("new tab")) actions = [{ type: "open_new_tab" }];
    else { log("Unknown command (local). Try enabling AI.", "warn"); return; }
  } else {
    try {
      log("Asking AI to convert to actions...", "info");
      actions = await askGeminiForActions(key, model, text);
      log("AI returned " + actions.length + " action(s).", "info");
    } catch (e) {
      log("AI failed: " + e.message, "error");
      // if model parse failed, try to clear cached model and prompt user to re-save key
      await Storage.remove('working_model');
      return;
    }
  }

  // Validate action objects minimally
  if (!Array.isArray(actions) || actions.length === 0) {
    log("No actions to execute.", "warn");
    return;
  }

  // Send actions to background to execute
  try {
    const resp = await browser.runtime.sendMessage({ kind: "execute_actions", actions });
    log("Execution result: " + (resp && resp.ok ? "ok" : JSON.stringify(resp)), "info");

    // If any action returned a screenshot dataUrl, show a small preview
    if (Array.isArray(resp.results)) {
      for (const r of resp.results) {
        if (r.result && typeof r.result === "string" && r.result.startsWith("data:image/")) {
          const img = new Image();
          img.src = r.result;
          img.style.maxWidth = "100%";
          img.style.marginTop = "8px";
          logEl.appendChild(img);
        }
      }
    }
  } catch (e) {
    log("Failed to send actions to background: " + e.message, "error");
  }
}

// ------------------- wiring UI -------------------
sendBtn.addEventListener('click', () => {
  onRun();
  inputEl.value = "";
});
inputEl.addEventListener('keypress', (e) => {
  if (e.key === 'Enter') {
    onRun();
    inputEl.value = "";
  }
});

saveKeyBtn.addEventListener('click', async () => {
  const raw = apikeyInput.value && apikeyInput.value.trim();
  if (!raw) { log("Paste your API key before saving.", "warn"); return; }
  await saveApiKey(raw);
  // detect model immediately
  try {
    const model = await detectBestModel(raw);
    await saveWorkingModel(model);
    log("API key saved. Best model: " + model, "info");
    apikeyInput.value = "";
  } catch (e) {
    log("Failed to detect model for that key: " + e.message, "error");
  }
});

// On load: show saved key status
(async function init() {
  const k = await getApiKey();
  if (k) {
    log("API key present (saved).", "info");
    apikeyInput.placeholder = "Key saved (kept locally)";
  } else {
    apikeyInput.placeholder = "Paste Gemini API key here";
  }
  const model = await getSavedModel();
  if (model) log("Cached model: " + model, "info");
})();
