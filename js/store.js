// All app data lives in this browser's localStorage. Nothing is sent anywhere
// except the sentence text that goes to the Anthropic API.

const KEY = "juzi.v1";
const API_KEYS = { anthropic: "juzi.apiKey", openai: "juzi.openaiKey" };
const HISTORY_LIMIT = 500;

export const DEFAULTS = {
  settings: {
    model: "gpt-6-luna", // the cheapest; see MODELS in claude.js
    baseLevel: 0, // HSK level whose characters count as known (0 = none)
    knownRule: "reverse", // reverse | normal | both | any
    cutoff: 0.5, // Hanly progressPercent needed to count as known
    maxNewPct: 20, // maximum share of new characters in a sentence
    maxNewWordsPct: 50, // maximum share of new words in a sentence
    showPinyin: true, // pinyin printed above the reference answer
    hskScheme: "new", // new = HSK 3.0, old = HSK 2.0
    hskCap: 2, // 1-6, or 0 for no cap
    sessionLength: 10,
    weeklyGoal: 0, // practice days aimed for each week; 0 = no goal
    verdictModel: "strong", // who judges which of two correct wordings is more natural: strong | same | off
    wordsOpen: false, // show the reference's words and pinyin without a tap
    appearance: "auto", // auto | light | dark
    spotFirst: true, // find the change yourself before the explanation
    grammar: "", // pattern text, "" = any
    theme: "", // one theme, or "" for a random mix
  },
  settingsAt: 0, // when the settings last changed (for sync)
  onboarded: false, // first-run setup finished or skipped
  hanly: null, // { importedAt, fileName, entries: { key: progressPercent } }
  extraKnown: "", // characters the user marked as known in this app
  extraWords: [], // words the user marked as known in this app
  log: [], // compact line per rated attempt: { t, sc, r, th, h, g, c, w, rv, iv }
  knownLog: [], // [{ t, chars, words }] when the known counts change
  phrasings: [], // wordings the reference used and the learner did not, to bring back: [{ text, what, at }]
  disputes: [], // grades the learner disagreed with: [{ t, english, reference, answer, before, after }]
  weak: [], // words and patterns recently got wrong: [{ text, at }]
  reviews: [], // low-scoring sentences scheduled to come back
  history: [], // newest first
};

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const data = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULTS),
      ...data,
      settings: { ...DEFAULTS.settings, ...(data.settings || {}) },
    };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export const state = read();

// Called after every save, for sync.
const saveListeners = new Set();
export const onSave = (fn) => saveListeners.add(fn);
let savedSettings = JSON.stringify(state.settings);

export function save() {
  if (state.history.length > HISTORY_LIMIT) state.history.length = HISTORY_LIMIT;
  // Note when the settings last changed, so two devices can tell whose are newer.
  const settingsNow = JSON.stringify(state.settings);
  if (settingsNow !== savedSettings) {
    savedSettings = settingsNow;
    state.settingsAt = Date.now();
  }
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    saveListeners.forEach((fn) => fn());
    return true;
  } catch {
    return false;
  }
}

export function getApiKey(provider = "anthropic") {
  try {
    return localStorage.getItem(API_KEYS[provider]) || "";
  } catch {
    return "";
  }
}

// Removes spaces, line breaks and invisible characters that come along when a
// key is pasted, and reports characters a key can never contain.
export function cleanApiKey(value) {
  const key = String(value || "").replace(/[\s\u200B-\u200D\uFEFF\u00A0]/g, "").replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
  const bad = [...new Set([...key].filter((c) => !/[A-Za-z0-9_\-.]/.test(c)))];
  return { key, bad };
}

export function setApiKey(value, provider = "anthropic") {
  try {
    if (value) localStorage.setItem(API_KEYS[provider], value);
    else localStorage.removeItem(API_KEYS[provider]);
  } catch {
    /* storage unavailable */
  }
}

// Replaces everything with a merged copy from sync, without counting it as a local change.
export function replaceState(next) {
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, structuredClone(DEFAULTS), next, { settings: { ...DEFAULTS.settings, ...(next.settings || {}) } });
  savedSettings = JSON.stringify(state.settings);
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage unavailable */
  }
}

// Backup deliberately leaves the API keys out.
export function exportData() {
  return JSON.stringify({ app: "juzi", version: 1, exportedAt: new Date().toISOString(), data: state }, null, 1);
}

export function importData(text) {
  const parsed = JSON.parse(text);
  if (parsed?.app !== "juzi" || typeof parsed.data !== "object") {
    throw new Error("This is not a backup file from this app.");
  }
  const d = parsed.data;
  Object.assign(state, structuredClone(DEFAULTS), d, {
    settings: { ...DEFAULTS.settings, ...(d.settings || {}) },
    onboarded: true,
  });
  save();
}

export function resetAll() {
  Object.assign(state, structuredClone(DEFAULTS));
  save();
}
