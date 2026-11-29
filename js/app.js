import { state, save, getApiKey, setApiKey, cleanApiKey, exportData, importData, resetAll } from "./store.js";
import { parseHanly, buildKnown, isHan, hanChars, hskLevelOf, hskAllowed, isKnownWord, measure, measureWords } from "./known.js";
import { MODELS, DEFAULT_MODEL, PROVIDERS, providerOf, gradeAnswer, followUp, testConnection, MODULE_VERSION, compareWording, verdictModel } from "./claude.js";
import { buildSession, dueReviews, scheduleReview, recordAttempt, setLastRating, addWeak, easeWeak, countFitting, hskLabel, PASS_SCORE, RATINGS, previewInterval, intervalText, suggestRating, logAttempt, reviewsLeftToday, recordDispute, addPhrasings, easePhrasings, livePhrasings, updateHistoryGrade } from "./session.js";
import { GRAMMAR } from "../data/grammar.js";
import { MEANING_LABEL, ACCURACY_LABEL, NATURALNESS_LABEL, patternNotes, DIFFERENCE_TYPES, alignChars } from "./grading.js";
import { loadBank, bankReady, creditOf, fitting } from "./bank.js";
import { accountsEnabled, emailSignIn, status as syncStatus, initSync, onSyncChange, signInWithGoogle, sendEmailCode, verifyEmailCode, signOut, syncNow, deleteSynced } from "./sync.js";
import { weakAreas, recallRate, weeklyScores, breakdown, forecast, calendar, weekDays, sessionNotes, weeklyRecall, CATEGORY_LABELS as CATEGORIES } from "./insight.js";
import { THEMES, ALL_THEMES } from "../data/themes.js";

// Shown at the bottom of Settings, to tell which release a device is running.
const APP_VERSION = 31;

const main = document.getElementById("main");

// ---------- tiny DOM helper ----------

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

// Small line icons, drawn in the text colour.
const ICONS = {
  close: "M6 6l12 12M18 6L6 18",
  back: "M15 6l-6 6 6 6",
  down: "M6 9l6 6 6-6",
  up: "M6 15l6-6 6 6",
  speaker: "M11 5L6 9H3v6h3l5 4V5zM15.5 8.5a5 5 0 010 7",
};
function icon(name) {
  return svg("svg", { class: "icon", viewBox: "0 0 24 24", width: "22", height: "22", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    svg("path", { d: ICONS[name] }));
}

const scoreClass = (score) => (score >= PASS_SCORE ? "" : score >= 50 ? "mid" : "low");

// A saved model that is no longer offered falls back to the cheapest one.
if (!MODELS.some((m) => m.id === state.settings.model)) {
  state.settings.model = DEFAULT_MODEL;
  save();
}

// The provider (Anthropic or OpenAI) of the model currently selected.
const provider = () => providerOf(state.settings.model);
const providerName = () => PROVIDERS[provider()];
const keyHint = () => (provider() === "openai" ? "sk-…" : "sk-ant-…");
function modelPicker(id, onchange) {
  const select = h("select", { id, onchange },
    Object.entries(PROVIDERS).map(([key, name]) => h("optgroup", { label: name },
      MODELS.filter((m) => m.provider === key).map((m) => h("option", { value: m.id }, `${m.label} — ${m.price} per million tokens`)))));
  select.value = state.settings.model;
  return select;
}

// A styled file chooser: a button, with the chosen file's name beside it.
function filePicker(id, label, onFile) {
  const name = h("span", { class: "file-name muted small" });
  const input = h("input", { type: "file", id, accept: ".json,application/json", onchange: (e) => {
    const f = e.target.files[0];
    if (!f) return;
    name.textContent = f.name;
    onFile(f);
  } });
  return h("div", { class: "file" }, h("label", { class: "btn", for: id }, label), input, name);
}

// "I already know roughly HSK level N": marks that level's characters as known.
function levelPicker(onPick) {
  const s = state.settings;
  return h("div", { class: "segmented", role: "group", "aria-label": "Level you already know" },
    [[0, "None"], [1, "HSK 1"], [2, "HSK 2"], [3, "HSK 3"], [4, "HSK 4"], [5, "HSK 5"], [6, "HSK 6"]].map(([n, label]) =>
      h("button", { type: "button", "aria-pressed": String((s.baseLevel || 0) === n), onclick: () => { s.baseLevel = n; save(); onPick(); } }, label)));
}

// ---------- navigation ----------

// Three places: today's practice, progress (with the sentence history) and
// settings. During a session the navigation is hidden.
let view = "practice";
let progressTab = "overview"; // overview | sentences
let settingsTab = "practice"; // practice | know | ai | account | data | about
let known = buildKnown(state);

// Practice state for the session in progress (kept in memory only).
let P = { phase: "setup" };

function go(next) {
  view = next;
  render();
  window.scrollTo(0, 0);
}

document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => go(tab.dataset.view)));

// Light or dark: the device's setting unless one is chosen in Settings.
function applyTheme() {
  const choice = state.settings.appearance;
  if (choice === "light" || choice === "dark") document.documentElement.dataset.theme = choice;
  else delete document.documentElement.dataset.theme;
}

function render() {
  known = buildKnown(state);
  if (typeof trackKnown === "function") trackKnown();
  applyTheme();
  document.querySelectorAll(".tab").forEach((tab) => {
    if (tab.dataset.view === view) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  const inSession = view === "practice" && (!state.onboarded || ["loading", "answer", "grading", "feedback"].includes(P.phase));
  document.body.classList.toggle("in-session", inSession);
  const content = view === "progress" ? progressView() : view === "settings" ? settingsView() : practiceView();
  main.dataset.screen = view === "practice" ? (state.onboarded ? P.phase : "onboarding") : view;
  main.replaceChildren(...[content].flat().filter(Boolean));
}

// ---------- practice ----------

function practiceView() {
  switch (P.phase) {
    case "loading":
      return h("section", { class: "stage" }, h("div", { class: "loading", role: "status" }, h("div", { class: "brush" }), h("div", {}, P.message || "Choosing sentences…")));
    case "answer":
    case "grading":
      return answerView();
    case "feedback":
      return feedbackView();
    case "summary":
      return summaryView();
    default:
      return state.onboarded ? homeView() : onboardingView();
  }
}

// ---------- first-run set-up ----------

let obStep = 0;

// Three short steps; everything here can be changed later in Settings.
function onboardingView() {
  const s = state.settings;
  const finish = () => { state.onboarded = true; obStep = 0; flash = null; save(); render(); window.scrollTo(0, 0); };
  const step = (n) => { obStep = n; flash = null; render(); window.scrollTo(0, 0); };

  let title, lede, body;
  if (obStep === 0) {
    const file = filePicker("ob-hanly", "Choose file", async (f) => {
      try {
        state.hanly = { importedAt: Date.now(), fileName: f.name, entries: parseHanly(await f.text()) };
        save();
        note("ob-hanly", "ok", `Imported. ${buildKnown(state).hanlyCount} characters count as known.`);
      } catch (error) {
        note("ob-hanly", "error", error.message);
      }
    });
    title = "What do you already know?";
    lede = "Sentences are chosen to use mostly characters you know. You can change this later.";
    body = [
      h("div", { class: "field" },
        h("div", { class: "eyebrow" }, "I have finished"),
        levelPicker(() => render()),
        h("div", { class: "hint" }, s.baseLevel ? `About ${known.fromLevel.toLocaleString()} characters count as known.` : "Choose None if you are starting out, or if you only want to use a Hanly file.")),
      h("div", { class: "or" }, "or"),
      h("div", { class: "panel ob-hanly" },
        h("div", { class: "grow" },
          h("div", { class: "panel-title" }, "Bring your progress from Hanly"),
          h("div", { class: "muted small" }, "The learning progress export (.json). Uses the exact characters and words you have studied there.")),
        file),
      flashFor("ob-hanly"),
      state.hanly && !flashFor("ob-hanly") ? h("div", { class: "notice ok" }, `${state.hanly.fileName} is imported. ${known.hanlyCount} characters count as known.`) : null,
    ];
  } else if (obStep === 1) {
    const keyStatus = h("div", { class: "hint", role: "status" }, getApiKey(provider()) ? "Key saved on this device." : "No key saved yet.");
    const keyInput = h("input", { type: "password", id: "ob-key", autocomplete: "off", placeholder: keyHint(),
      // Updated in place (no re-render, no layout shift) so a tap on another control right after typing is not lost.
      onchange: (e) => {
        const { key, bad } = cleanApiKey(e.target.value);
        if (!key) return;
        if (bad.length) { keyStatus.textContent = `Not saved: a key cannot contain ${bad.slice(0, 5).join(" ")}. Paste it again.`; return; }
        setApiKey(key, provider());
        keyStatus.textContent = "Key saved on this device.";
      } });
    title = "Who grades your answers?";
    lede = "An AI model grades each answer and explains it, using your own OpenAI or Anthropic key. The key stays in this browser and is sent only to that provider.";
    body = [
      h("div", { class: "field" }, h("label", { for: "ob-model" }, "Model"), modelPicker("ob-model", (e) => { s.model = e.target.value; save(); render(); })),
      h("div", { class: "field" }, h("label", { for: "ob-key" }, `${providerName()} API key`), keyInput, keyStatus),
    ];
  } else {
    title = "How much should be new?";
    lede = "New characters and grammar come from the level you are studying and below.";
    body = [
      h("div", { class: "field" },
        h("div", { class: "eyebrow" }, "I am studying"),
        h("div", { class: "segmented", role: "group" },
          [1, 2, 3, 4, 5, 6].map((n) => h("button", { type: "button", "aria-pressed": String(s.hskCap === n), onclick: () => { s.hskCap = n; save(); render(); } }, `HSK ${n}`)))),
      h("div", { class: "field" }, hardSlider()),
    ];
  }

  return h("section", { class: "stage ob" },
    h("div", { class: "ob-head" },
      h("span", { class: "seal", "aria-hidden": "true" }, "句"),
      h("span", { class: "brand-name grow" }, "Juzi"),
      h("div", { class: "steps", role: "img", "aria-label": `Step ${obStep + 1} of 3` }, [0, 1, 2].map((n) => h("i", { class: n <= obStep ? "on" : "" })))),
    h("h1", {}, title),
    h("p", { class: "lede" }, lede),
    body,
    h("div", { class: "row ob-foot" },
      obStep > 0 ? h("button", { class: "btn", type: "button", onclick: () => step(obStep - 1) }, "Back") : h("button", { class: "btn quiet", type: "button", onclick: finish }, "Skip set-up"),
      h("span", { class: "grow" }),
      obStep < 2 ? h("button", { class: "btn primary big", type: "button", id: "ob-next", onclick: () => step(obStep + 1) }, "Continue")
        : h("button", { class: "btn primary big", type: "button", id: "ob-done", onclick: finish }, "Start practising")));
}

// ---------- home ----------

let adjustOpen = false; // whether the "This session" panel is showing

// One "how hard" control in place of two percentages. Each stop sets the
// largest share of new characters and of new words a sentence may have.
const HARD_STEPS = [
  { label: "Only what I know", chars: 0, words: 0 },
  { label: "A little new", chars: 20, words: 50 },
  { label: "Quite a lot new", chars: 40, words: 75 },
  { label: "Anything", chars: 100, words: 100 },
];
function hardSlider() {
  const s = state.settings;
  const exact = HARD_STEPS.findIndex((x) => x.chars === s.maxNewPct && x.words === s.maxNewWordsPct);
  const nearest = HARD_STEPS.reduce((best, x, k) => (Math.abs(x.chars - s.maxNewPct) < Math.abs(HARD_STEPS[best].chars - s.maxNewPct) ? k : best), 0);
  const label = h("span", { class: "muted" }, exact >= 0 ? HARD_STEPS[exact].label : "Custom");
  const detail = h("div", { class: "hint" });
  const describe = () => { detail.textContent = `${newPctText(s.maxNewPct)} new characters and ${newPctText(s.maxNewWordsPct)} new words per sentence${hskLabel() ? `, ${hskLabel()}` : ""}.`; };
  describe();
  return [
    h("div", { class: "row between" }, h("label", { for: "hard" }, "How hard"), label),
    h("input", { type: "range", id: "hard", min: "0", max: String(HARD_STEPS.length - 1), step: "1", value: String(exact >= 0 ? exact : nearest),
      oninput: (e) => { label.textContent = HARD_STEPS[Number(e.target.value)].label; },
      onchange: (e) => { const x = HARD_STEPS[Number(e.target.value)]; s.maxNewPct = x.chars; s.maxNewWordsPct = x.words; save(); render(); } }),
    h("div", { class: "row between muted small" }, h("span", {}, HARD_STEPS[0].label), h("span", {}, HARD_STEPS[HARD_STEPS.length - 1].label)),
    detail,
  ];
}

const newPctText = (pct) => (pct === 0 ? "no" : pct >= 100 ? "any" : `up to ${pct}%`);

function fitInfo() {
  const fit = countFitting();
  const text = fit == null ? "Loading the sentence bank…"
    : fit === 0 ? "No sentences in the bank fit these choices. Allow more new material, or change the theme or grammar."
      : `${fit.toLocaleString()} ${fit === 1 ? "sentence fits" : "sentences fit"} these choices.`;
  return { fit, text };
}

function homeView() {
  const s = state.settings;
  const due = dueReviews().length;
  const reviews = Math.min(Math.ceil(s.sessionLength * 0.5), due, reviewsLeftToday());
  const { fit, text: fitText } = fitInfo();
  const canStart = Boolean(getApiKey(provider())) && fit !== 0;
  const plan = reviews
    ? [`${s.sessionLength} sentences: `, h("b", {}, `${reviews} to review`), `, ${s.sessionLength - reviews} new.`]
    : `${s.sessionLength} new sentences.`;
  const choices = [s.theme || "Any theme", s.grammar || null, hskLabel() || "no HSK cap", `${newPctText(s.maxNewPct)} new characters`].filter(Boolean).join(" · ");

  const areas = weakAreas(state.log || []).slice(0, 2);
  const back = [...(state.weak || []), ...livePhrasings()];

  const left = h("div", { class: "home-main" },
    h("div", { class: "muted" }, new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" })),
    h("h1", {}, "Today's practice"),
    h("p", { class: "plan" }, plan),
    !getApiKey(provider()) && h("div", { class: "notice" }, `Add your ${providerName()} API key so your answers can be graded. `, h("button", { class: "linkish", type: "button", onclick: () => { settingsTab = "ai"; go("settings"); } }, "Open Settings")),
    !known.chars.size && h("div", { class: "notice" }, "The app does not know which characters you know yet. Choose your level or import a Hanly file. ", h("button", { class: "linkish", type: "button", onclick: () => { settingsTab = "know"; go("settings"); } }, "Open Settings")),
    P.error && h("div", { class: "notice error", role: "alert" }, P.error),
    h("button", { class: "btn primary wide huge", type: "button", id: "start", disabled: !canStart, onclick: () => startSession() }, "Start"),
    h("div", { class: "row choices" },
      h("span", { class: "muted small grow" }, choices),
      h("button", { class: "linkish", type: "button", id: "adjust", onclick: () => { adjustOpen = true; render(); } }, "Adjust")),
    h("p", { class: `small fit-line ${fit === 0 ? "warn" : "muted"}`, role: "status" }, fitText),
    h("div", { class: "grow" }),
    weekGoal(true));

  const right = h("div", { class: "home-side" },
    areas.length ? h("div", { class: "panel" },
      h("div", { class: "eyebrow" }, "Worth a focused session"),
      areas.map((a) => h("div", { class: "weak-row" },
        h("div", { class: "grow" },
          h("div", { class: `panel-title${a.kind === "word" || a.kind === "grammar" ? " hanzi" : ""}` }, a.label),
          h("div", { class: "muted small" }, a.detail)),
        h("button", { class: "btn", type: "button", disabled: !getApiKey(provider()), onclick: () => startSession(a) }, "Practise")))) : null,
    back.length ? h("div", { class: "panel" },
      h("div", { class: "eyebrow" }, "Coming back today"),
      h("div", { class: "back-words hanzi focus-line", lang: "zh-Hans" }, back.slice(0, 8).map((w) => h("span", {}, w.text))),
      h("div", { class: "row between" },
        h("span", { class: "muted small" }, "Wordings and words you missed, in new sentences."),
        h("button", { class: "linkish muted small", type: "button", onclick: () => { state.weak = []; state.phrasings = []; save(); render(); } }, "Clear"))) : null,
    !areas.length && !back.length ? h("div", { class: "panel muted" }, "After a few sessions, areas worth extra practice and the words you missed will show here.") : null);

  return [h("section", { class: "home" }, left, right), adjustOpen ? adjustPanel() : null];
}

// "This session": the choices behind the Start button.
function adjustPanel() {
  const s = state.settings;
  const set = (key, value) => { s[key] = value; save(); render(); };
  const close = () => { adjustOpen = false; render(); };

  const grammarOptions = [h("option", { value: "" }, "Any grammar")];
  for (let level = 1; level <= 6; level++) {
    if (s.hskCap && level > s.hskCap) break;
    const group = h("optgroup", { label: `HSK ${level}` });
    GRAMMAR.filter((g) => g.level === level).forEach((g) => group.append(h("option", { value: g.pattern }, `${g.pattern} — ${g.name}`)));
    grammarOptions.push(group);
  }
  const grammarSelect = h("select", { id: "grammar", onchange: (e) => set("grammar", e.target.value) }, grammarOptions);
  grammarSelect.value = s.grammar;
  if (grammarSelect.value !== s.grammar) { s.grammar = ""; grammarSelect.value = ""; save(); }

  const themeSelect = h("select", { id: "theme", onchange: (e) => set("theme", e.target.value) },
    h("option", { value: "" }, "Any theme"),
    THEMES.map((g) => h("optgroup", { label: g.group }, g.items.map((t) => h("option", { value: t }, t)))));
  themeSelect.value = ALL_THEMES.includes(s.theme) ? s.theme : "";

  const { fit, text: fitText } = fitInfo();
  return h("div", { class: "sheet-wrap" },
    h("button", { class: "sheet-shade", type: "button", "aria-label": "Close", onclick: close }),
    h("aside", { class: "sheet", "aria-label": "This session" },
      h("div", { class: "row between" }, h("h2", {}, "This session"), h("button", { class: "btn quiet", type: "button", id: "adjust-close", onclick: close }, "Close")),
      h("div", { class: "field" }, h("label", { for: "theme" }, "Theme"), themeSelect),
      h("div", { class: "field" }, h("label", { for: "grammar" }, "Grammar pattern"), grammarSelect),
      h("div", { class: "field" },
        h("div", { class: "label" }, "Sentences"),
        h("div", { class: "segmented", role: "group" },
          [5, 10, 15, 20].map((n) => h("button", { type: "button", "aria-pressed": String(s.sessionLength === n), onclick: () => set("sessionLength", n) }, String(n))))),
      h("div", { class: "field" }, hardSlider(),
        h("button", { class: "linkish muted small", type: "button", onclick: () => { adjustOpen = false; settingsTab = "practice"; go("settings"); } }, "Set each limit separately")),
      h("p", { class: `small ${fit === 0 ? "warn" : "muted"}`, role: "status" }, fitText),
      h("div", { class: "grow" }),
      h("button", { class: "btn primary wide big", type: "button", disabled: !getApiKey(provider()) || fit === 0, onclick: () => { adjustOpen = false; startSession(); } }, "Start")));
}

// The weekly goal: a number of practice days, Monday to Sunday. Nothing is
// lost when a week falls short; the dots just show the week so far.
function weekGoal(editable = false) {
  const goal = state.settings.weeklyGoal;
  if (!goal) {
    return editable ? h("p", { class: "muted small goal-off" },
      h("button", { class: "linkish", type: "button", onclick: () => { settingsTab = "practice"; go("settings"); } }, "Set a weekly goal"),
      " to see how your week is going.") : null;
  }
  const days = weekDays(state.log || []);
  const done = days.filter((d) => d.done).length;
  const left = days.filter((d) => !d.done && (d.today || d.future)).length;
  const text = done >= goal ? `Goal reached: ${done} of ${goal} days.`
    : done + left < goal ? `${done} of ${goal} days.`
      : `${done} of ${goal} days; ${goal - done} to go.`;
  return h("div", { class: "goal" },
    h("div", { class: "eyebrow" }, "This week"),
    h("div", { class: "row" },
      h("div", { class: "goal-days", role: "img", "aria-label": text },
        days.map((d, i) => h("span", { class: `goal-day${d.done ? " done" : ""}${d.today ? " today" : ""}` }, "MTWTFSS"[i]))),
      h("span", { class: "small" }, text)));
}

async function startSession(focus = null) {
  P = { phase: "loading", message: "Choosing sentences…" };
  render();
  try {
    const { items, notice } = await buildSession((message) => {
      P.message = message;
      if (view === "practice" && P.phase === "loading") render();
    }, focus);
    beginSession(items, notice);
  } catch (error) {
    P = { phase: "setup", error: error.message };
    render();
  }
}

function beginSession(items, notice = "") {
  P = { phase: "answer", items, index: 0, results: [], draft: "", hintLevel: 0, newShown: false, notice, startedAt: Date.now() };
  render();
  window.scrollTo(0, 0);
  focusAnswer();
}

function focusAnswer() {
  if (view === "practice" && P.phase === "answer") document.getElementById("answer")?.focus();
}

// The bar shown during a session: a way out, how far along, and the count.
function sessionBar() {
  const bar = h("i");
  bar.style.width = `${(P.index / P.items.length) * 100}%`;
  return h("div", { class: "progress" },
    h("button", { class: "icon-btn", type: "button", id: "end", "aria-label": "End session", title: "End session", onclick: endSession }, icon("close")),
    h("div", { class: "bar" }, bar),
    h("span", {}, `${P.index + 1} of ${P.items.length}`));
}

// What kind of sentence this is, in a few words.
function itemLine(item) {
  const parts = [
    item.tries ? "Again" : item.reviewId ? (item.variantOf ? "Review, new wording" : "Review") : "New",
    item.focus && `Focus: ${item.focus}`,
    item.back && `Coming back: ${item.back}`,
    item.theme,
    item.grammar,
  ].filter(Boolean);
  return h("div", { class: "tags muted small" }, parts.join(" · "));
}

// Words in the sentence the learner has not studied, without repeats.
function newWordsOf(item) {
  const seen = new Set();
  return (item.words || []).filter((w) => {
    if (!hanChars(w.text).length || isKnownWord(w.text, known) || seen.has(w.text)) return false;
    seen.add(w.text);
    return true;
  });
}

// Enter on its own submits; Shift+Enter makes a new line. Enter that confirms
// a pinyin candidate (composition) is left alone.
const isPlainEnter = (e) => e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;

function answerView() {
  const item = P.items[P.index];
  const grading = P.phase === "grading";
  const input = h("textarea", {
    id: "answer", class: "answer-input", lang: "zh-Hans", rows: "2", placeholder: "用中文写…",
    autocapitalize: "off", autocorrect: "off", spellcheck: "false", "aria-label": "Your Chinese translation", enterkeyhint: "done",
    disabled: grading, value: P.draft || "",
    oninput: (e) => { P.draft = e.target.value; check.disabled = !P.draft.trim(); },
    onkeydown: (e) => { if (isPlainEnter(e)) { e.preventDefault(); submitAnswer(); } },
  });
  const check = h("button", { class: "btn primary grow big", type: "button", id: "check", disabled: grading || !(P.draft || "").trim(), onclick: submitAnswer }, grading ? "Checking…" : "Check");

  // New words are given, so the sentence stays something you can produce.
  const fresh = newWordsOf(item);
  const showNew = P.newShown || item.overLimit;
  const newWords = fresh.length ? h("div", { class: "newwords" },
    showNew
      ? [h("div", { class: "newwords-title" }, item.overLimit ? "This sentence goes past your limit, so its new words are given:" : "New words in this sentence:"),
        h("ul", {}, fresh.map((w) => h("li", {}, h("span", { class: "hanzi nw", lang: "zh-Hans" }, w.text), h("span", { class: "muted" }, ` ${w.pinyin}`), w.gloss ? ` — ${w.gloss}` : "")))]
      : h("button", { class: "linkish muted", type: "button", onclick: () => { P.newShown = true; render(); focusAnswer(); } }, fresh.length === 1 ? "Show the 1 new word" : `Show the ${fresh.length} new words`)) : null;

  // Hints come in steps, the smallest help first; each stays on screen.
  const hints = hintsFor(item);
  const maxHint = hints.length;
  const hintBox = P.hintLevel ? h("div", { class: "panel hintline", role: "status" },
    h("div", { class: "eyebrow" }, `Hint ${P.hintLevel} of ${maxHint}`),
    hints.slice(0, P.hintLevel).map((x) => h("div", {}, x.node))) : null;

  return h("section", { class: "stage" },
    sessionBar(),
    h("div", { class: "stage-body" },
      itemLine(item),
      h("p", { class: "prompt" }, item.english),
      newWords,
      P.notice && P.index === 0 && h("div", { class: "notice" }, P.notice),
      P.error && h("div", { class: "notice error", role: "alert" }, P.error),
      h("div", { class: "field" }, input),
      hintBox,
      h("div", { class: "row" },
        h("button", { class: "btn big", type: "button", id: "hint", disabled: grading || P.hintLevel >= maxHint, onclick: () => { P.hintLevel += 1; render(); focusAnswer(); } }, P.hintLevel ? "Another hint" : "Hint"),
        check),
      h("button", { class: "linkish muted center", type: "button", id: "show", disabled: grading, onclick: skipAnswer }, "I don't know, show me")));
}

async function submitAnswer() {
  const answer = (P.draft || "").trim();
  if (!answer || P.phase !== "answer") return;
  const item = P.items[P.index];
  P.phase = "grading";
  P.error = "";
  render();
  try {
    const grade = await gradeAnswer({ model: state.settings.model, english: item.english, reference: item.chinese, answer, grammar: item.grammar, words: item.words });
    finishItem(item, answer, grade);
  } catch (error) {
    P.phase = "answer";
    P.error = error.message;
    render();
    focusAnswer();
  }
}

// The hint ladder for a sentence, from least to most help. `cap` is the best
// rating the app will suggest once that hint has been used.
function hintsFor(item) {
  const words = (item.words || []).filter((w) => hanChars(w.text).length);
  const label = (t) => h("span", { class: "muted" }, t);
  const zh = (t) => h("span", { class: "hanzi nw", lang: "zh-Hans" }, t);
  if (!words.length) return [{ cap: "hard", node: [label("Starts with: "), zh([...item.chinese][0]), "…"] }];
  const out = [];
  const name = item.grammar || (item.patterns || [])[0];
  const g = name && GRAMMAR.find((x) => x.pattern === name);
  out.push({ cap: "recalled", node: [label("Shape: "), `${words.length} ${words.length === 1 ? "word" : "words"}`, g ? [", using ", zh(g.pattern), ` (${g.name})`, g.structure ? [h("br"), label("Pattern: "), g.structure] : ""] : ""] });
  // One key word: a new word if there is one, otherwise the most advanced.
  const weight = (w) => (isKnownWord(w.text, known) ? 0 : 100) + Math.max(...hanChars(w.text).map((c) => hskLevelOf(c, state.settings.hskScheme) || 8)) * 10 + hanChars(w.text).length;
  const key = words.slice(1).filter((w) => w.gloss).sort((a, b) => weight(b) - weight(a))[0];
  if (key && words.length > 2) out.push({ cap: "recalled", node: [label("Key word: "), `${key.gloss} = `, zh(key.text), key.pinyin ? ` ${key.pinyin}` : ""] });
  out.push({ cap: "hard", node: [label("Starts with: "), zh(words[0].text), "…"] });
  out.push({ cap: "hard", node: [label("Pinyin: "), words.map((w) => w.pinyin).join(" ")] });
  return out;
}

function skipAnswer() {
  const item = P.items[P.index];
  finishItem(item, "", { score: 0, verdict: "Answer shown", corrected: "", strengths: [], issues: [], weak: [], note: "", skipped: true });
}

function finishItem(item, answer, grade) {
  recordAttempt(item, answer, grade);
  addWeak(grade.weak);
  // A hint means the sentence was not fully recalled, whatever the score.
  let suggested = suggestRating(grade);
  const order = RATINGS.map((r) => r.id);
  const cap = P.hintLevel ? hintsFor(item)[P.hintLevel - 1]?.cap || "hard" : "easy";
  if (order.indexOf(suggested) > order.indexOf(cap)) suggested = cap;
  const result = { item, answer, grade, rating: null, hints: P.hintLevel };
  P.results.push(result);
  P.current = { item, answer, grade, result, suggested, rated: false, thread: [], selected: -1, retry: null, spot: spotFor(answer, grade), historyId: state.history[0]?.id };
  startVerdict(P.current);
  P.phase = "feedback";
  P.error = "";
  render();
  window.scrollTo(0, 0);
}

// ---------- comparing two Chinese strings ----------

const squashText = (t) => String(t || "").replace(/\s+/g, "");
const hanOnly = (t) => hanChars(String(t || "")).join("");

// Marks which characters of `a` and `b` are shared (longest common
// subsequence). Punctuation is never marked as a difference.
function diffChars(a, b) {
  const x = [...squashText(a)];
  const y = [...squashText(b)];
  const m = x.length;
  const n = y.length;
  const t = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) t[i][j] = x[i] === y[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const sameX = new Array(m).fill(false);
  const sameY = new Array(n).fill(false);
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (x[i] === y[j]) { sameX[i++] = true; sameY[j++] = true; }
    else if (t[i + 1][j] >= t[i][j + 1]) i++;
    else j++;
  }
  const mark = (chars, same) => chars.map((ch, k) => ({ ch, same: same[k] || !isHan(ch) }));
  return [mark(x, sameX), mark(y, sameY)];
}

const diffLine = (marks, cls) => marks.map((c) => (c.same ? c.ch : h("span", { class: cls }, c.ch)));

// ---------- audio ----------

const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;
function speak(text, rate = 0.9) {
  if (!canSpeak) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "zh-CN";
  u.rate = rate;
  const voice = speechSynthesis.getVoices().find((v) => /^zh([-_](CN|Hans))?/i.test(v.lang));
  if (voice) u.voice = voice;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}

// The reference sentence, Hanly-style: pinyin above each word, words you know
// underlined, new words dotted. Tap a word for its meaning.
function referenceBlock(item, cur) {
  const listen = canSpeak ? [
    h("button", { class: "linkish muted small", type: "button", onclick: () => speak(item.chinese) }, "Listen"),
    h("button", { class: "linkish muted small", type: "button", onclick: () => speak(item.chinese, 0.6) }, "Slower"),
  ] : null;
  if (!item.words) return h("div", {}, h("p", { class: "line-zh", lang: "zh-Hans" }, item.chinese), listen);
  const showPinyin = state.settings.showPinyin;

  // The panel always takes up its space, so tapping a word moves nothing.
  const panel = h("div", { class: "gloss" });
  const fill = () => {
    const w = item.words[cur.selected];
    if (!w) {
      panel.classList.add("empty");
      panel.replaceChildren("Tap a word for its meaning.");
      return;
    }
    panel.classList.remove("empty");
    const word = hanChars(w.text).join("");
    const freshChars = [...new Set(hanChars(w.text).filter((c) => !known.chars.has(c)))];
    const parts = [h("div", { class: "gloss-main" }, h("span", { class: "py" }, w.pinyin || "—"), h("span", {}, w.gloss || ""))];
    const actions = [];
    if (!isKnownWord(w.text, known) && word.length > 1) {
      actions.push(h("button", { class: "btn", type: "button", onclick: () => markWordKnown(word) }, `I know ${word}`));
    }
    freshChars.forEach((c) => {
      const level = hskLevelOf(c, state.settings.hskScheme);
      actions.push(h("button", { class: "btn", type: "button", onclick: () => markKnown(c) }, `I know ${c}`, level ? h("span", { class: "muted" }, ` · HSK ${level === 7 ? "7-9" : level}`) : null));
    });
    if (actions.length) parts.push(h("div", { class: "row" }, actions));
    panel.replaceChildren(...parts);
  };
  const buttons = item.words.map((w, i) => {
    if (!hanChars(w.text).length) return h("span", { class: "word punct" }, showPinyin && h("span", { class: "py-top" }, " "), h("span", { class: "zh" }, w.text));
    return h("button", {
      class: `word ${isKnownWord(w.text, known) ? "known" : "new"}`, type: "button", "aria-pressed": String(cur.selected === i),
      onclick: () => {
        cur.selected = cur.selected === i ? -1 : i;
        buttons.forEach((b, j) => b.tagName === "BUTTON" && b.setAttribute("aria-pressed", String(j === cur.selected)));
        fill();
      },
    }, showPinyin && h("span", { class: "py-top", lang: "zh-Latn" }, w.pinyin || " "), h("span", { class: "zh" }, w.text));
  });
  fill();
  return h("div", {},
    h("div", { class: "words", lang: "zh-Hans" }, buttons),
    panel,
    h("div", { class: "row between ref-foot" },
      h("span", { class: "muted small" }, "Solid underline: words you know. Dotted: new words.", creditLine(item)),
      h("span", { class: "row" }, listen,
        h("button", { class: "linkish muted small", type: "button", onclick: () => { state.settings.showPinyin = !showPinyin; save(); render(); } }, showPinyin ? "Hide pinyin" : "Show pinyin"))));
}

// Credit for sentences taken from an open collection.
function creditLine(item) {
  const credit = item.src == null ? null : creditOf(item);
  if (!credit) return null;
  return [" Sentence: ", h("a", { href: credit.url, target: "_blank", rel: "noopener" }, credit.text), ` (${credit.licence}).`];
}

function markKnown(ch) {
  if (!known.chars.has(ch)) {
    state.extraKnown = (state.extraKnown || "") + ch;
    save();
  }
  render();
}

function markWordKnown(word) {
  if (!(state.extraWords || []).includes(word)) {
    state.extraWords = [...(state.extraWords || []), word];
    save();
  }
  render();
}

// ---------- comparing an answer with what it should have been ----------

// Where a quoted piece sits in a sentence's characters: [start, end) or null.
function pieceRange(sentence, piece) {
  const needle = hanOnly(piece);
  const k = needle ? hanOnly(sentence).indexOf(needle) : -1;
  return k < 0 ? null : [k, k + needle.length];
}

// Which of two correct wordings is more natural is asked separately, of a
// stronger model, with the two sentences shown blind as A and B. Its answer
// replaces the grader's own view; the feedback is shown meanwhile.
function startVerdict(cur) {
  const g = cur.grade;
  const { item, answer } = cur;
  const done = () => { if (!g.skipped) addPhrasings(g, item, answer); };
  const model = verdictModel(state.settings.verdictModel, state.settings.model);
  if (g.skipped || !g.referencePreference || !model || hanOnly(answer) === hanOnly(item.chinese)) return done();
  cur.verdict = "pending";
  compareWording({ model, english: item.english, reference: item.chinese, answer }).then((v) => {
    if (!v.preference || cur.grade !== g || g.referenceOverride) return;
    Object.assign(g, { referencePreference: v.preference, referenceStrength: v.strength, referenceComparison: v.reason || g.referenceComparison, referenceJudge: MODELS.find((m) => m.id === model)?.label || model });
    updateHistoryGrade(cur.historyId, g);
  }).catch(() => {}).finally(() => {
    cur.verdict = "done";
    if (cur.grade === g) done();
    // Redraw without losing a follow-up question that is being typed.
    if (P.current === cur && view === "practice" && P.phase === "feedback" && !cur.drill && !cur.retry && !(cur.spot && !cur.spot.done)) {
      const typed = document.getElementById("followup");
      const focused = document.activeElement === typed;
      if (typed?.value) cur.pending = typed.value;
      render();
      if (focused) document.getElementById("followup")?.focus();
    }
  });
}

// One sentence on which wording a native speaker would more likely use.
function referenceHeadline(g) {
  if (g.referenceOverride) return "You marked the reference as the better wording.";
  if (g.referencePreference === "reference") return g.referenceStrength === "slight" ? "The reference is slightly more usual." : "The reference sounds more natural.";
  if (g.referencePreference === "answer") return "Your wording is the more usual one.";
  return "Both are natural.";
}

// The pieces of a difference on one side, with where each starts. Entries
// saved by an earlier version hold a single quoted string instead.
function partsOf(side, sentence) {
  if (Array.isArray(side)) return side.map((x) => [x.i, x.i + hanOnly(x.t).length, x.t]);
  const r = side ? pieceRange(sentence, side) : null;
  return r ? [[r[0], r[1], side]] : [];
}

// One word for how an answer went.
function verdictOf(g, answered = true) {
  if (g.skipped || !answered) return { word: "Answer shown", tone: "none" };
  if (g.score >= PASS_SCORE && !(g.issues || []).length) return { word: "Correct", tone: "good" };
  return g.score >= 50 ? { word: "Nearly", tone: "mid" } : { word: "Not yet", tone: "low" };
}

// The answer set against what it should have been. Returns the line-up to
// show at the top and the cards that explain each piece:
//   fix    the answer above the corrected sentence, one card per mistake
//   ref    a correct answer above a differently worded reference, one card per difference
//   other  differs from the reference, but nothing was compared
//   same   matches the reference; shown  the answer was not attempted
function comparison(g, answer, item) {
  const reference = item.chinese;
  const changed = Boolean(answer && g.corrected) && hanOnly(g.corrected) !== hanOnly(answer);
  const differs = hanOnly(answer) !== hanOnly(reference);
  const mode = !answer ? "shown" : changed ? "fix" : differs && g.referencePreference ? "ref" : differs ? "other" : "same";
  const target = mode === "fix" ? g.corrected : reference;
  const listen = canSpeak ? h("button", { class: "icon-btn round", type: "button", "aria-label": "Listen", title: "Listen", onclick: () => speak(target) }, icon("speaker")) : null;

  if (mode === "shown" || mode === "same") {
    return { mode, target, cards: [], lineup: h("div", { class: "al-plain" }, h("p", { class: "line-zh", lang: "zh-Hans" }, reference), listen) };
  }
  if (mode === "other") {
    return { mode, target, cards: [], lineup: h("div", { class: "al-plain" },
      h("div", { class: "two-lines", lang: "zh-Hans" },
        h("div", {}, h("span", { class: "al-tag", lang: "en" }, "You"), h("span", { class: "muted" }, answer)),
        h("div", {}, h("span", { class: "al-tag", lang: "en" }, "Ref."), h("span", {}, reference))), listen) };
  }

  const fix = mode === "fix";
  const total = hanOnly(target).length;
  const segs = alignChars(answer, target, hanOnly(target) === hanOnly(reference) ? item.words : null);
  const data = fix
    ? (g.issues || []).map((i) => {
      const a = i.quote ? pieceRange(answer, i.quote) : null;
      let f = i.fix ? pieceRange(target, i.fix) : null;
      if (f && f[1] - f[0] >= total) f = null; // a fix that is the whole sentence points at nothing in particular
      return { type: CATEGORIES[i.category] || "Mistake", a: i.quote || "", b: i.fix || "", what: i.problem, ansParts: a ? [a] : [], refParts: f ? [f] : [] };
    })
    : (g.referenceDifferences || []).map((d) => {
      const ansParts = partsOf(d.ans, answer), refParts = partsOf(d.ref, reference);
      const side = (parts) => parts.map((r) => r[2]).join(" … ");
      return { type: DIFFERENCE_TYPES[d.type] || "Difference", a: side(ansParts), b: side(refParts), what: d.what, ansParts, refParts };
    });

  const overlaps = (parts, start, len) => Boolean(len) && parts.some((r) => start < r[1] && start + len > r[0]);
  const cols = segs.map((s) => h("span", { class: `al-col${s.same ? "" : " diff"}` },
    h("span", { class: `al-a${fix && !s.same && s.a ? " gone" : ""}` }, s.a || "·"), h("span", { class: "al-b" }, s.b || "·")));
  let selected = -1;
  const pair = (c) => {
    if (fix) {
      return [c.a ? h("span", { class: "diff-a gone" }, c.a) : h("span", { class: "diff-arrow", lang: "en" }, "add"),
        c.a && c.b ? h("span", { class: "diff-arrow", "aria-hidden": "true" }, "→") : null,
        c.b ? h("span", { class: "diff-b" }, c.b) : h("span", { class: "diff-arrow", lang: "en" }, "remove")];
    }
    // The same word in a different place reads better as "moved" than as 我 → 我.
    if (c.a && c.a === c.b) return [h("span", { class: "diff-b" }, c.b), h("span", { class: "diff-arrow", lang: "en" }, "moved")];
    return [c.a ? h("span", { class: "diff-a" }, c.a) : null, c.a ? h("span", { class: "diff-arrow", "aria-hidden": "true" }, "→") : null, h("span", { class: "diff-b" }, c.b || "—")];
  };
  const cards = data.map((c, k) => h("button", { class: `diff-card${fix ? " fix" : ""}`, type: "button", "aria-pressed": "false", onclick: () => { selected = selected === k ? -1 : k; paint(); } },
    h("span", { class: "diff-type" }, c.type),
    (c.a || c.b) && h("span", { class: "diff-pair", lang: "zh-Hans" }, pair(c)),
    h("span", { class: "diff-what" }, c.what)));
  const paint = () => {
    const c = data[selected];
    segs.forEach((s, k) => cols[k].classList.toggle("hl", Boolean(c) && (overlaps(c.refParts, s.bi, s.b.length) || overlaps(c.ansParts, s.ai, s.a.length))));
    cards.forEach((el, k) => el.setAttribute("aria-pressed", String(k === selected)));
  };
  const lineup = h("div", { class: `al-wrap${fix ? " fix" : ""}` },
    h("div", { class: "al", lang: "zh-Hans", role: "img", "aria-label": `Your answer: ${answer}. ${fix ? "Corrected" : "Reference"}: ${target}.` },
      h("span", { class: "al-col al-key" }, h("span", { class: "al-a" }, "You"), h("span", { class: "al-b" }, fix ? "Fix" : "Ref.")), cols),
    listen);
  return { mode, target, cards, lineup, segs };
}

// The one thing to take away, shown under the line-up.
function takeaway(g, cmp, cur) {
  if (cmp.mode === "fix") {
    const first = (g.issues || [])[0];
    return first ? h("p", { class: "takeaway" }, first.problem) : null;
  }
  if (cmp.mode === "ref") {
    if (cur?.verdict === "pending") return h("p", { class: "takeaway muted", role: "status", id: "verdict-pending" }, "Checking which of the two sounds more natural…");
    return h("p", { class: "takeaway", id: "verdict" }, h("b", {}, referenceHeadline(g)), g.referenceComparison && !g.referenceOverride ? ` ${g.referenceComparison}` : "");
  }
  if (g.naturalVersion) {
    return h("p", { class: "takeaway" }, h("b", {}, g.naturalnessSure ? "A native speaker would say " : "A native speaker might say "),
      h("span", { class: "hanzi", lang: "zh-Hans" }, g.naturalVersion), g.naturalnessNote ? ` ${g.naturalnessNote}` : "");
  }
  return null;
}

// What sits behind "Why": the cards, then anything else the grader said.
function whyContent(g, cmp, cur) {
  const natural = g.naturalVersion && cmp.mode !== "same" && cmp.mode !== "other";
  return [
    cmp.cards.length ? h("div", { class: "diff-cards" }, cmp.cards) : null,
    cmp.cards.length ? h("p", { class: "muted small" }, "Tap a card to see its piece in the sentence above.") : null,
    cmp.mode === "ref" && g.referenceJudge && !g.referenceOverride ? h("p", { class: "muted small" }, `Which wording is more natural was judged by ${g.referenceJudge}, without being told which sentence was yours.`) : null,
    natural ? h("p", {}, h("b", {}, g.naturalnessSure ? "A native speaker would say " : "A native speaker might say "), h("span", { class: "hanzi", lang: "zh-Hans" }, g.naturalVersion), g.naturalnessNote ? ` ${g.naturalnessNote}` : "") : null,
    g.strengths?.length ? [h("div", { class: "eyebrow" }, "What worked"), h("ul", { class: "points" }, g.strengths.map((t) => h("li", {}, t)))] : null,
    g.note ? [h("div", { class: "eyebrow" }, "For next time"), h("p", {}, g.note)] : null,
    cur?.regraded ? h("p", { class: "muted small", role: "status" }, cur.regraded) : null,
  ];
}
const whyCount = (g, cmp) => (cmp.mode === "fix" ? `${cmp.cards.length} ${cmp.cards.length === 1 ? "thing" : "things"} to fix`
  : cmp.cards.length ? `${cmp.cards.length} ${cmp.cards.length === 1 ? "difference" : "differences"}`
    : g.strengths?.length || g.note ? "what worked, and a tip" : "");

// What sits behind "Words": the reference with pinyin and meanings, and the
// grammar it uses.
function wordsContent(item, cur, cmp) {
  const patterns = patternNotes(item.chinese, item.grammar, 3);
  return [
    cmp.mode === "fix" && hanOnly(cmp.target) !== hanOnly(item.chinese) ? h("div", { class: "eyebrow" }, "Reference answer") : null,
    referenceBlock(item, cur),
    patterns.length ? [h("div", { class: "eyebrow" }, "Grammar in this sentence"),
      h("ul", { class: "points patterns" }, patterns.map((n) => h("li", {}, h("b", { class: "hanzi", lang: "zh-Hans" }, n.pattern), ` — ${n.name}`, h("div", { class: "muted" }, n.structure), h("div", {}, n.tip))))] : null,
    (item.note || item.sentenceNote) ? [h("div", { class: "eyebrow" }, "About this sentence"), h("p", {}, item.note || item.sentenceNote)] : null,
  ];
}

// ---------- drills on the reference's wording ----------

const shuffled = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

// `target` is the sentence being drilled: the reference by default, or the
// corrected sentence after a mistake.
function makeDrill(kind, g, answer, item, target = "") {
  const sentence = target || item.chinese;
  const words = hanOnly(sentence) === hanOnly(item.chinese) ? item.words : null;
  const ref = hanOnly(sentence);
  if (kind === "build") {
    const tiles = (words || []).map((w) => hanOnly(w.text)).filter(Boolean);
    const texts = tiles.length > 1 && tiles.join("") === ref ? tiles : [...ref];
    let order = shuffled(texts.map((_, k) => k));
    if (texts.length > 1 && order.every((v, k) => v === k)) order = [...order.slice(1), order[0]];
    return { kind, ref, texts, order, placed: [], done: false, sentence, target };
  }
  // Blanks: the reference's side of each difference, or else whatever only the target sentence has.
  let ranges = target ? [] : (g.referenceDifferences || []).flatMap((d) => partsOf(d.ref, item.chinese)).map((r) => [r[0], r[1]]);
  if (!ranges.length) ranges = alignChars(answer, sentence, words).filter((s) => !s.same && s.b).map((s) => [s.bi, s.bi + s.b.length]);
  ranges.sort((a, b) => a[0] - b[0]);
  const blanks = [];
  for (const r of ranges) { if (blanks.length < 4 && r[1] > r[0] && (!blanks.length || r[0] >= blanks[blanks.length - 1][1]) && r[1] - r[0] < ref.length) blanks.push(r); }
  return { kind: "gap", ref, blanks, typed: blanks.map(() => ""), done: false, sentence, target };
}

function drillView(cur) {
  const d = cur.drill;
  const back = () => { cur.drill = null; render(); window.scrollTo(0, 0); };
  const head = [drillBar(d.kind === "gap" ? "Practice · fill the gaps" : "Practice · rebuild it", cur), h("p", { class: "prompt" }, cur.item.english)];
  const answerLine = d.done ? h("p", { class: "line-zh sm", lang: "zh-Hans" }, d.sentence) : null;

  if (d.kind === "gap") {
    if (!d.blanks.length) return h("section", { class: "stage drill" }, head, h("p", { class: "muted" }, "There is no single piece to blank out in this sentence."), h("button", { class: "btn", type: "button", onclick: back }, "Back to feedback"));
    const check = () => { d.done = true; render(); };
    const parts = [];
    let at = 0;
    d.blanks.forEach(([from, to], k) => {
      parts.push(d.ref.slice(at, from));
      const want = d.ref.slice(from, to);
      const right = hanOnly(d.typed[k]) === want;
      parts.push(d.done
        ? h("span", { class: `gap-result ${right ? "ok" : "no"}` }, want, !right && d.typed[k] ? h("span", { class: "gap-typed" }, d.typed[k]) : null)
        : h("input", { class: "gap", type: "text", lang: "zh-Hans", size: String(Math.max(2, want.length * 2)), autocapitalize: "off", autocorrect: "off", spellcheck: "false", "aria-label": `Missing piece ${k + 1}`, value: d.typed[k],
          oninput: (e) => { d.typed[k] = e.target.value; }, onkeydown: (e) => { if (isPlainEnter(e)) { e.preventDefault(); check(); } } }));
      at = to;
    });
    parts.push(d.ref.slice(at));
    const got = d.blanks.filter(([from, to], k) => hanOnly(d.typed[k]) === d.ref.slice(from, to)).length;
    return h("section", { class: "stage drill" }, head,
      h("p", { class: "muted small" }, d.target ? "Type the pieces that were corrected." : "Type the missing pieces of the reference."),
      h("p", { class: "line-zh sm gap-line", lang: "zh-Hans" }, parts),
      d.done && h("p", { role: "status" }, got === d.blanks.length ? "All correct." : `${got} of ${d.blanks.length} correct. The missing pieces are shown above.`),
      h("div", { class: "row" },
        h("button", { class: "btn", type: "button", onclick: back }, "Back to feedback"),
        d.done ? h("button", { class: "btn", type: "button", onclick: () => { cur.drill = makeDrill("gap", cur.grade, cur.answer, cur.item, d.target); render(); } }, "Again")
          : h("button", { class: "btn primary grow", type: "button", id: "drill-check", onclick: check }, "Check")));
  }

  // Rebuild: tap the pieces into order.
  const full = d.placed.length === d.texts.length;
  const built = d.placed.map((k) => d.texts[k]).join("");
  const right = full && built === d.ref;
  if (full) d.done = true;
  const tile = (k, where) => h("button", { class: `tile${where === "line" && full ? (right ? " ok" : " no") : ""}`, type: "button", lang: "zh-Hans", onclick: () => {
    if (where === "pool") d.placed.push(k); else d.placed.splice(d.placed.indexOf(k), 1);
    d.done = false;
    render();
  } }, d.texts[k]);
  return h("section", { class: "stage drill" }, head,
    h("p", { class: "muted small" }, "Tap the pieces in the order of the reference. Tap a placed piece to take it back."),
    h("div", { class: "tiles line", "aria-label": "Your sentence" }, d.placed.length ? d.placed.map((k) => tile(k, "line")) : h("span", { class: "muted" }, "…")),
    h("div", { class: "tiles pool", "aria-label": "Pieces" }, d.order.filter((k) => !d.placed.includes(k)).map((k) => tile(k, "pool"))),
    full && h("p", { role: "status" }, right ? "Correct." : "Not the reference's order yet. Take pieces back and try again, or see it below."),
    full && !right ? h("details", { class: "more" }, h("summary", {}, "Show the reference"), h("p", { class: "line-zh sm", lang: "zh-Hans" }, d.sentence)) : null,
    right ? answerLine : null,
    h("div", { class: "row" },
      h("button", { class: "btn", type: "button", onclick: back }, "Back to feedback"),
      d.placed.length ? h("button", { class: "btn", type: "button", onclick: () => { d.placed = []; d.done = false; render(); } }, "Start over") : null));
}

const issueList = (issues) => issues.map((i) =>
  h("div", { class: "issue" },
    h("div", {}, i.quote && h("span", { class: "quote", lang: "zh-Hans" }, i.quote), i.fix && h("span", { class: "fix", lang: "zh-Hans" }, i.fix)),
    h("div", {}, i.problem)));

// A drill is a side trip from the feedback screen: this bar leads back.
function drillBar(title, cur) {
  return h("div", { class: "progress" },
    h("button", { class: "linkish back", type: "button", id: "drill-back", onclick: () => { cur.drill = null; cur.retry = null; render(); window.scrollTo(0, 0); } }, icon("back"), "Back to feedback"),
    h("span", { class: "grow" }),
    h("span", {}, title));
}

// "Write it again": the answers are hidden, the learner retypes the sentence,
// and it is compared on the device (no AI call).
function retryView(cur) {
  const { item, grade } = cur;
  const r = cur.retry;
  const compare = () => {
    const typed = (r.text || "").trim();
    if (!typed) return;
    const targets = [item.chinese, grade.corrected].filter(Boolean);
    r.match = targets.some((t) => hanOnly(t) === hanOnly(typed));
    // Show the difference against whichever version is closer.
    const scored = targets.map((t) => ({ t, same: diffChars(typed, t)[1].filter((c) => c.same).length / Math.max(1, [...squashText(t)].length) }));
    r.target = scored.sort((a, b) => b.same - a.same)[0].t;
    r.checked = true;
    render();
  };
  const input = h("textarea", {
    id: "retry", class: "answer-input", lang: "zh-Hans", rows: "2", placeholder: "再写一次…", "aria-label": "Write the sentence again",
    autocapitalize: "off", autocorrect: "off", spellcheck: "false", enterkeyhint: "done", value: r.text || "", disabled: r.checked,
    oninput: (e) => { r.text = e.target.value; },
    onkeydown: (e) => { if (isPlainEnter(e)) { e.preventDefault(); compare(); } },
  });
  let result = null;
  if (r.checked) {
    const [, theirs] = diffChars(r.text, r.target);
    result = r.match
      ? h("div", { class: "notice ok", role: "status" }, "That matches. Well recalled.")
      : h("div", { class: "panel", role: "status" },
        h("div", { class: "panel-title warn" }, "Not quite the same"),
        h("p", { class: "line-zh sm", lang: "zh-Hans" }, diffLine(theirs, "chg")),
        h("div", { class: "muted small" }, "The marked characters differ from what you wrote. Checked on your device, without the AI."));
  }
  return h("section", { class: "stage" },
    drillBar("Practice · write it again", cur),
    h("div", { class: "stage-body" },
      h("div", { class: "muted small" }, "The answers are hidden. Write the sentence from memory."),
      h("p", { class: "prompt" }, item.english),
      h("div", { class: "field" }, input),
      result,
      h("div", { class: "row" },
        r.checked && !r.match && h("button", { class: "btn big", type: "button", onclick: () => { cur.retry = { text: "" }; render(); document.getElementById("retry")?.focus(); } }, "Try once more"),
        !r.checked ? h("button", { class: "btn primary grow big", type: "button", id: "retry-check", onclick: compare }, "Compare")
          : h("button", { class: "btn primary grow big", type: "button", onclick: () => { cur.retry = null; render(); window.scrollTo(0, 0); } }, "Done"))));
}

// "Find the change first": before the explanation, the learner taps what the
// correction changed. Finding it yourself makes it more likely to be noticed.
function spotFor(answer, grade) {
  if (!state.settings.spotFirst || grade.skipped || !grade.corrected || hanOnly(grade.corrected) === hanOnly(answer)) return null;
  const [mine, fixed] = diffChars(answer, grade.corrected);
  const han = (marks) => marks.filter((c) => isHan(c.ch));
  // Tap in the corrected sentence, or in your own when the fix only removed something.
  const useFixed = han(fixed).some((c) => !c.same);
  const marks = useFixed ? fixed : mine;
  const targets = han(marks).filter((c) => !c.same).length;
  // A sentence that was mostly rewritten has nothing small to find.
  if (!targets || targets > han(marks).length * 0.6) return null;
  return { marks, useFixed, picked: new Set(), done: false, targets };
}

function spotView(cur) {
  const { spot } = cur;
  const v = verdictOf(cur.grade);
  const finish = (skipped) => {
    spot.done = true;
    spot.skipped = skipped;
    spot.hit = [...spot.picked].filter((i) => !spot.marks[i].same).length;
    spot.extra = spot.picked.size - spot.hit;
    render();
    window.scrollTo(0, 0);
  };
  const check = h("button", { class: "btn primary grow big", type: "button", id: "spot-check", disabled: !spot.picked.size, onclick: () => finish(false) }, "Check");
  const chars = spot.marks.map((c, i) => (isHan(c.ch)
    ? h("button", { class: "spot-ch", type: "button", "aria-pressed": String(spot.picked.has(i)), onclick: (e) => {
      if (spot.picked.has(i)) spot.picked.delete(i); else spot.picked.add(i);
      e.currentTarget.setAttribute("aria-pressed", String(spot.picked.has(i)));
      check.disabled = !spot.picked.size;
    } }, c.ch)
    : h("span", {}, c.ch)));
  return h("section", { class: "stage" },
    sessionBar(),
    h("div", { class: "stage-body" },
      h("div", { class: `verdict-word ${v.tone}` }, v.word),
      h("p", { class: "lede" }, spot.useFixed ? "Something was corrected. Tap what changed." : "Something had to go. Tap it."),
      h("div", { class: "muted" }, cur.item.english),
      spot.useFixed
        ? [h("div", { class: "eyebrow" }, "You wrote"), h("p", { class: "line-zh sm muted", lang: "zh-Hans" }, cur.answer),
          h("div", { class: "eyebrow" }, "Corrected"), h("p", { class: "line-zh sm spot", lang: "zh-Hans" }, chars)]
        : [h("div", { class: "eyebrow" }, "You wrote"), h("p", { class: "line-zh sm spot", lang: "zh-Hans" }, chars),
          h("div", { class: "eyebrow" }, "Corrected"), h("p", { class: "line-zh sm", lang: "zh-Hans" }, cur.grade.corrected)],
      h("div", { class: "row" },
        h("button", { class: "btn big", type: "button", id: "spot-skip", onclick: () => finish(true) }, "Just show me"),
        check),
      h("div", { class: "muted small center" }, "Optional step. Turn it off under Settings, Practice.")));
}

// ---------- feedback ----------

// Redraws the feedback screen without losing a follow-up question being typed.
function redrawFeedback(cur) {
  const typed = document.getElementById("followup");
  const focused = document.activeElement === typed;
  if (typed?.value) cur.pending = typed.value;
  render();
  if (focused) document.getElementById("followup")?.focus();
}

// A section that opens on tap. Closed sections sit side by side.
function fold(cur, key, title, sub, content) {
  const open = cur.open[key];
  return h("div", { class: `fold${open ? " open" : ""}` },
    h("button", { class: "fold-head", type: "button", id: `fold-${key}`, "aria-expanded": String(open), onclick: () => { cur.open[key] = !open; redrawFeedback(cur); } },
      h("span", { class: "fold-text" }, h("span", { class: "fold-title" }, title), sub ? h("span", { class: "muted small" }, sub) : null),
      icon(open ? "up" : "down")),
    open ? h("div", { class: "fold-body" }, content()) : null);
}

function feedbackView() {
  const cur = P.current;
  if (cur.retry) return retryView(cur);
  if (cur.drill) return drillView(cur);
  if (cur.spot && !cur.spot.done) return spotView(cur);
  const { item, answer, grade } = cur;
  cur.open = cur.open || { why: false, words: Boolean(state.settings.wordsOpen), more: false };
  const v = verdictOf(grade);
  const cmp = comparison(grade, answer, item);

  // --- More: practise, ask, disagree
  const question = h("input", { type: "text", id: "followup", placeholder: "Ask about this sentence…", "aria-label": "Question about this sentence", enterkeyhint: "send", disabled: cur.asking,
    onkeydown: (e) => { if (isPlainEnter(e)) ask(); } });
  const ask = async () => {
    const text = question.value.trim();
    if (!text || cur.asking) return;
    cur.thread.push({ role: "user", text });
    cur.asking = true;
    cur.askError = "";
    render();
    try {
      const reply = await followUp({ model: state.settings.model, item, answer, grade: grade.skipped ? null : grade, thread: cur.thread });
      cur.thread.push({ role: "assistant", text: reply });
    } catch (error) {
      cur.thread.pop();
      cur.askError = error.message;
      cur.pending = text;
    }
    cur.asking = false;
    if (P.current === cur) {
      render();
      document.getElementById("followup")?.focus();
    }
  };
  if (cur.pending) { question.value = cur.pending; cur.pending = ""; }

  const drill = (kind, target = "") => { cur.drill = makeDrill(kind, grade, answer, item, target); render(); window.scrollTo(0, 0); };
  const canGap = cmp.segs && cmp.segs.some((s) => !s.same && s.b);
  // "The reference sounds better to me": the learner's ear overrules the model's.
  const prefer = () => {
    const was = grade.referencePreference;
    Object.assign(grade, { referencePreference: "reference", referenceStrength: "clear", referenceOverride: true });
    updateHistoryGrade(cur.historyId, grade);
    addPhrasings(grade, item, answer);
    state.disputes = state.disputes || [];
    state.disputes.unshift({ t: Date.now(), kind: "wording", english: item.english, reference: item.chinese, answer, was, judge: grade.referenceJudge || "" });
    state.disputes.length = Math.min(state.disputes.length, 100);
    save();
    redrawFeedback(cur);
  };
  const moreContent = () => [
    h("div", { class: "eyebrow" }, "Practise this sentence"),
    h("div", { class: "drills" },
      canGap ? h("button", { class: "btn", type: "button", id: "drill-gap", onclick: () => drill("gap", cmp.mode === "fix" ? cmp.target : "") }, "Fill the gaps") : null,
      h("button", { class: "btn", type: "button", id: "drill-build", onclick: () => drill("build") }, "Rebuild it"),
      h("button", { class: "btn", type: "button", id: "drill-write", onclick: () => { cur.retry = { text: "" }; render(); window.scrollTo(0, 0); document.getElementById("retry")?.focus(); } }, "Write it again")),
    h("label", { class: "eyebrow", for: "followup" }, "Ask about this sentence"),
    cur.thread.length ? h("div", { class: "thread" }, cur.thread.map((m) => h("div", { class: `bubble ${m.role}` }, m.text))) : null,
    cur.asking && h("p", { class: "muted small", role: "status" }, "Thinking…"),
    cur.askError && h("div", { class: "notice error", role: "alert" }, cur.askError),
    h("div", { class: "row" }, h("div", { class: "grow" }, question), h("button", { class: "btn", type: "button", id: "ask", disabled: cur.asking, onclick: ask }, "Ask")),
    !grade.skipped ? h("div", { class: "row links" },
      cur.disputed ? h("span", { class: "muted small" }, "This answer has had a second opinion.")
        : h("button", { class: "linkish muted small", type: "button", id: "dispute", disabled: cur.regrading, onclick: disputeGrade }, cur.regrading ? "Grading again…" : "I disagree with this grade"),
      cmp.mode === "ref" && cur.verdict !== "pending" && grade.referencePreference !== "reference"
        ? h("button", { class: "linkish muted small", type: "button", id: "prefer-ref", onclick: prefer }, "The reference sounds better to me") : null) : null,
  ];

  const why = whyCount(grade, cmp);
  return h("section", { class: "stage" },
    sessionBar(),
    h("div", { class: "stage-body feedback" },
      h("div", { class: "result-head" },
        h("div", { class: `verdict-word ${v.tone}`, id: "verdict-word" }, v.word),
        h("div", { class: "muted" }, item.english)),
      cur.spot && !cur.spot.skipped && h("p", { class: "muted small", role: "status" },
        `You found ${cur.spot.hit} of the ${cur.spot.targets} changed ${cur.spot.targets === 1 ? "character" : "characters"}`, cur.spot.extra ? `, and tapped ${cur.spot.extra} that did not change.` : "."),
      cmp.lineup,
      takeaway(grade, cmp, cur),
      !why && cur.regraded ? h("p", { class: "muted small", role: "status" }, cur.regraded) : null,
      h("div", { class: "folds" },
        why ? fold(cur, "why", "Why", why, () => whyContent(grade, cmp, cur)) : null,
        fold(cur, "words", "Words", "pinyin and meanings", () => wordsContent(item, cur, cmp)),
        fold(cur, "more", "More", grade.skipped ? "practise, ask" : "practise, ask, disagree", moreContent))),
    h("div", { class: "rate-box" },
      h("div", { class: "row between muted small" },
        h("b", {}, "How well did you know it?"),
        h("span", { id: "suggested" }, `Suggested: ${RATINGS.find((r) => r.id === cur.suggested).label}`)),
      h("div", { class: "rates" }, RATINGS.map((r) =>
        h("button", { class: `rate ${r.id}${r.id === cur.suggested ? " suggested" : ""}`, type: "button", "data-r": r.id, title: "Decides when this sentence comes back, and moves on", onclick: () => rate(r.id) },
          h("span", { class: "rate-label" }, r.label),
          h("span", { class: "rate-when" }, intervalText(previewInterval(item, r.id))))))));
}

// "I disagree with this grade": the answer is graded once more from scratch,
// with the first verdict shown to the grader as the thing in dispute. The
// new grade replaces the old one, and both are kept for later review.
async function disputeGrade() {
  const cur = P.current;
  if (!cur || cur.regrading || cur.disputed || cur.rated) return;
  cur.regrading = true;
  render();
  const before = cur.grade;
  const said = [`score ${before.score}`, before.verdict, ...before.issues.map((i) => `${i.quote || "(missing)"} -> ${i.fix}: ${i.problem}`), before.naturalVersion ? `more natural: ${before.naturalVersion}` : ""].filter(Boolean).join("; ");
  try {
    const after = await gradeAnswer({ model: state.settings.model, english: cur.item.english, reference: cur.item.chinese, answer: cur.answer, grammar: cur.item.grammar, dispute: said, words: cur.item.words });
    recordDispute(cur.item, cur.answer, before, after);
    cur.grade = after;
    cur.result.grade = after;
    cur.suggested = suggestRating(after);
    cur.disputed = true;
    startVerdict(cur);
    const was = verdictOf(before).word, now = verdictOf(after).word;
    cur.regraded = was === now ? `Graded again: still “${now}”.` : `Graded again: “${was}” became “${now}”.`;
    cur.open = { ...cur.open, why: true };
  } catch (error) {
    cur.regraded = `Could not grade again: ${error.message}`;
  }
  cur.regrading = false;
  if (P.current === cur) render();
}

// Applies the rating to the current sentence. A sentence rated Forgot or Hard
// is added to the end of the session, at most twice.
function applyRating(rating) {
  const cur = P.current;
  if (!cur || cur.rated) return;
  cur.rated = true;
  cur.result.rating = rating;
  setLastRating(rating);
  if (rating === "recalled" || rating === "easy") { easeWeak(cur.item.chinese, cur.grade.weak); if (!cur.item.tries) easePhrasings(cur.answer); }
  const record = cur.item.reviewId ? state.reviews.find((r) => r.id === cur.item.reviewId) : null;
  // Was this sentence missed the last time it came up? (For the session summary.)
  if (record && !cur.item.tries) cur.result.before = { missed: record.lr ? record.lr <= 2 : (record.lapses || 0) > 0 };
  logAttempt(cur.item, cur.grade, rating, Boolean(record), record?.last ? (Date.now() - record.last) / 86400000 : 0, cur.result.hints || 0);
  const retry = scheduleReview(cur.item, rating);
  const tries = cur.item.tries || 0;
  if (retry && tries < 2) P.items.push({ ...cur.item, id: `${cur.item.id}-r${tries + 1}`, tries: tries + 1 });
}

function rate(rating) {
  applyRating(rating);
  nextItem();
}

// On the feedback screen, 1-4 rate the sentence and Return accepts the
// suggested rating, unless the learner is typing somewhere.
document.addEventListener("keydown", (e) => {
  if (view !== "practice" || P.phase !== "feedback" || P.current?.retry || P.current?.drill || (P.current?.spot && !P.current.spot.done) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (["INPUT", "TEXTAREA", "SELECT", "BUTTON", "SUMMARY"].includes(document.activeElement?.tagName)) return;
  const r = RATINGS[Number(e.key) - 1];
  if (r) rate(r.id);
  else if (isPlainEnter(e)) rate(P.current.suggested);
});

function nextItem() {
  if (P.index >= P.items.length - 1) return endSession();
  P.index += 1;
  P.phase = "answer";
  P.draft = "";
  P.hintLevel = 0;
  P.newShown = false;
  P.current = null;
  render();
  window.scrollTo(0, 0);
  focusAnswer();
}

function endSession() {
  // Leaving on a feedback screen without rating: use the AI's suggestion.
  if (P.phase === "feedback" && P.current && !P.current.rated) {
    const items = P.items.length;
    applyRating(P.current.suggested);
    P.items.length = items; // the session is ending, so no retry is queued
  }
  P = P.results?.length ? { phase: "summary", results: P.results, startedAt: P.startedAt } : { phase: "setup" };
  render();
  window.scrollTo(0, 0);
}

function summaryView() {
  const results = P.results;
  // A sentence counts once, by its last rating in the session.
  const last = new Map();
  results.forEach((r) => last.set(r.item.chinese, r));
  const finals = [...last.values()];
  const count = (...ids) => finals.filter((r) => ids.includes(r.rating)).length;
  const recalled = count("recalled", "easy"), hard = count("hard"), forgot = count("forgot");
  const missed = finals.filter((r) => r.rating === "forgot" || r.rating === "hard");
  const started = P.startedAt || 0;
  const { recovered, notes } = sessionNotes(results.filter((r) => r.rating), (state.log || []).filter((e) => e.t < started));
  const retryMissed = () => beginSession(missed.map((r, i) => ({ ...r.item, id: `${r.item.id}-m${i}`, tries: 0 })));
  const seg = (n, cls) => { const el = h("i", { class: cls }); el.style.flexGrow = String(n); return n ? el : null; };
  const n = finals.length;

  return h("section", { class: "stage summary" },
    h("div", { class: "stage-body" },
      h("h1", {}, "Done for now"),
      h("p", { class: "plan" }, `${n} ${n === 1 ? "sentence" : "sentences"}. ${recalled} recalled${missed.length ? `, ${missed.length} coming back soon` : ""}.`),
      h("div", {},
        h("div", { class: "split-bar", role: "img", "aria-label": `${recalled} recalled, ${hard} hard, ${forgot} forgot` }, seg(recalled, "good"), seg(hard, "mid"), seg(forgot, "low")),
        h("div", { class: "row muted small split-key" }, h("span", {}, `${recalled} recalled`), h("span", {}, `${hard} hard`), h("span", {}, `${forgot} forgot`))),
      notes.length || recovered.length ? h("div", { class: "panel" },
        h("div", { class: "eyebrow" }, "What this session showed"),
        h("ul", { class: "points shown" },
          notes.map((x) => h("li", {}, h("b", x.hanzi ? { class: "hanzi", lang: "zh-Hans" } : {}, x.label), ": ", x.text)),
          recovered.length ? h("li", { class: "recovered" }, "Missed last time, recalled now: ", recovered.map((r, k) => [k ? " " : "", h("span", { class: "hanzi", lang: "zh-Hans" }, r.item.chinese)])) : null)) : null,
      weekGoal(),
      h("div", { class: "row summary-actions" },
        h("button", { class: "btn big", type: "button", id: "see-all", onclick: () => { P.showList = !P.showList; render(); } }, P.showList ? "Hide the sentences" : `See ${results.length === 1 ? "the sentence" : `all ${results.length} answers`}`),
        missed.length ? h("button", { class: "btn big", type: "button", id: "retry-missed", onclick: retryMissed }, `Retry the ${missed.length} missed`) : null,
        h("button", { class: "btn primary grow big", type: "button", id: "finish", onclick: () => { P = { phase: "setup" }; render(); window.scrollTo(0, 0); } }, "Finish")),
      P.showList ? h("div", { class: "panel list" }, results.map((r) => attemptRow({ ...r.grade, rating: r.rating, english: r.item.english, chinese: r.item.chinese, words: r.item.words, hsk: r.item.hsk, src: r.item.src, ref: r.item.ref, sentenceNote: r.item.note, answer: r.answer }))) : null));
}

// ---------- sentences (history) ----------

const DAY_MS = 86400000;
function whenBack(chinese, now = Date.now()) {
  const review = state.reviews.find((r) => r.chinese === chinese);
  if (!review) return "";
  return review.due <= now ? "due now" : `back in ${intervalText((review.due - now) / DAY_MS)}`;
}

// One practised sentence: a line that opens into the feedback it got.
function attemptRow(a) {
  const v = verdictOf(a, Boolean(a.answer));
  const body = () => {
    const cmp = comparison(a, a.answer || "", a);
    return [cmp.lineup, takeaway(a, cmp, null), whyContent(a, cmp, null),
      h("div", { class: "eyebrow" }, "Reference answer"), referenceBlock(a, { selected: -1 })];
  };
  const row = h("details", { class: "hist" },
    h("summary", {},
      h("span", { class: `verdict-tag ${v.tone}` }, v.word),
      h("span", { class: "grow hist-text" },
        h("span", { class: "en muted" }, a.english),
        h("span", { class: `zh${a.answer ? "" : " muted"}`, lang: "zh-Hans" }, a.answer || a.chinese)),
      h("span", { class: "when muted small" },
        h("span", {}, a.at ? new Date(a.at).toLocaleDateString([], { month: "short", day: "numeric" }) : (a.rating ? `rated ${RATINGS.find((r) => r.id === a.rating)?.label || a.rating}` : "")),
        h("span", {}, whenBack(a.chinese))),
      icon("down")));
  // Built on first opening: a long list stays light.
  row.addEventListener("toggle", () => { if (row.open && row.children.length === 1) row.append(h("div", { class: "body" }, body())); });
  return row;
}

let sentenceFilter = "all";
let sentenceLimit = 60;
function sentencesView() {
  const list = state.history;
  const now = Date.now();
  const dueSoon = new Set(state.reviews.filter((r) => r.due <= now + 7 * DAY_MS).map((r) => r.chinese));
  const filters = {
    all: ["All", () => true],
    missed: ["Missed", (a) => !a.answer || a.rating === "forgot" || a.rating === "hard" || (!a.rating && a.score < PASS_SCORE)],
    due: ["Due this week", (a) => dueSoon.has(a.chinese)],
    disputed: ["Disputed", (a) => a.disputed || a.referenceOverride],
  };
  const shown = list.filter(filters[sentenceFilter][1]);
  if (!list.length) return h("p", { class: "lede" }, "Sentences you practise will be listed here with your answers and feedback.");
  return [
    h("div", { class: "chips-row", role: "group", "aria-label": "Show" },
      Object.entries(filters).map(([key, [label, test]]) => h("button", { class: "pill", type: "button", "data-filter": key, "aria-pressed": String(sentenceFilter === key), onclick: () => { sentenceFilter = key; sentenceLimit = 60; render(); } }, `${label} ${list.filter(test).length}`))),
    shown.length ? h("div", { class: "panel list" }, shown.slice(0, sentenceLimit).map(attemptRow)) : h("p", { class: "muted" }, "Nothing here."),
    shown.length > sentenceLimit ? h("button", { class: "btn", type: "button", onclick: () => { sentenceLimit += 60; render(); } }, `Show more (${shown.length - sentenceLimit} left)`) : null,
    h("p", { class: "muted small" }, "Tap a row to see the feedback it got. Most recent first."),
  ];
}

// ---------- progress ----------

const pct = (x) => `${Math.round(x * 100)}%`;

function barChart(items, { max, label, title }) {
  return h("div", { class: "bars", role: "img", "aria-label": title },
    items.map((it) => {
      const bar = h("i");
      bar.style.height = `${it.value == null ? 0 : Math.max(2, (it.value / max) * 100)}%`;
      return h("div", { class: "bar-col" }, h("span", { class: "bar-val" }, it.value == null ? "–" : label(it)), h("div", { class: "bar-track" }, bar), h("span", { class: "bar-cap" }, it.caption));
    }));
}

// SVG elements need their own namespace.
function svg(tag, attrs, ...children) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) el.setAttribute(k, v);
  for (const child of children.flat(Infinity)) if (child != null && child !== false) el.append(child.nodeType ? child : document.createTextNode(String(child)));
  return el;
}

// Average score per week as one line. Weeks with no practice leave a gap;
// weeks with fewer than five sentences are drawn hollow, as they move a lot by chance.
function scoreLine(weeks, { unit = "", what = "average" } = {}) {
  const W = 640, H = 230, left = 34, right = 40, top = 16, bottom = 30;
  const have = weeks.filter((w) => w.score != null);
  if (!have.length) return h("p", { class: "muted small" }, "Nothing rated in the last eight weeks yet.");
  const lo = Math.max(0, Math.floor((Math.min(...have.map((w) => w.score)) - 8) / 10) * 10);
  const x = (i) => left + (i * (W - left - right)) / (weeks.length - 1);
  const y = (v) => top + ((100 - v) * (H - top - bottom)) / (100 - lo);
  const ticks = [];
  for (let v = lo; v <= 100; v += lo >= 60 ? 10 : 20) ticks.push(v);

  // One path per unbroken run of weeks.
  const runs = [];
  let run = [];
  weeks.forEach((w, i) => {
    if (w.score == null) { if (run.length) runs.push(run); run = []; }
    else run.push([x(i), y(w.score)]);
  });
  if (run.length) runs.push(run);

  const tip = h("div", { class: "chart-tip", role: "status" }, "Tap a point for that week's details.");
  const date = (t) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
  const show = (w) => { tip.textContent = `Week ending ${date(w.end)}: ${what} ${Math.round(w.score)}${unit} over ${w.n} ${w.n === 1 ? "sentence" : "sentences"}${w.n < 5 ? " (too few to read much into)" : ""}.`; };
  const lastIdx = weeks.map((w) => w.score != null).lastIndexOf(true);

  const chart = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": `By week, ${what}: ${have.map((w) => `${date(w.end)} ${Math.round(w.score)}`).join(", ")}` },
    ticks.map((v) => [svg("line", { class: "grid", x1: left, x2: W - right, y1: y(v), y2: y(v) }), svg("text", { class: "axis", x: left - 8, y: y(v) + 4, "text-anchor": "end" }, v)]),
    weeks.map((w, i) => (i % 2 === (weeks.length - 1) % 2 ? svg("text", { class: "axis", x: x(i), y: H - 8, "text-anchor": "middle" }, date(w.end)) : null)),
    runs.map((pts) => svg("path", { class: "line", d: pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ") })),
    weeks.map((w, i) => (w.score == null ? null : [
      svg("circle", { class: w.n < 5 ? "dot hollow" : "dot", cx: x(i), cy: y(w.score), r: 5 }),
      i === lastIdx ? svg("text", { class: "value", x: x(i) + 10, y: y(w.score) + 5 }, `${Math.round(w.score)}${unit}`) : null,
      (() => { const hit = svg("circle", { class: "hit", cx: x(i), cy: y(w.score), r: 20, tabindex: 0 }); hit.addEventListener("pointerenter", () => show(w)); hit.addEventListener("click", () => show(w)); hit.addEventListener("focus", () => show(w)); return hit; })(),
    ])));
  return h("div", {}, chart, tip);
}

// One row per area: a bar for its average score against a marker for your
// overall average, weakest first, so the eye lands on what needs work.
function strengthRows(rows, overall, format = (k) => k, hanzi = false) {
  if (!rows.length) return h("p", { class: "muted small" }, "Not enough practice here yet. An entry appears once it has 5 sentences in the last 60 days.");
  const sorted = rows.filter((r) => r.score != null).sort((a, b) => a.score - b.score);
  return h("div", { class: "strength" }, sorted.map((r) => {
    const diff = r.score - overall;
    const kind = r.n >= 8 && diff <= -8 ? "weak" : r.n >= 8 && diff >= 8 ? "strong" : "";
    const fill = h("i", { class: `s-fill ${kind}` });
    fill.style.width = `${Math.max(2, r.score)}%`;
    const mark = h("i", { class: "s-avg" });
    mark.style.left = `${overall}%`;
    return h("div", { class: "s-row", title: `${format(r.key)}: average ${Math.round(r.score)} over ${r.n} sentences, ${pct(r.missRate)} missed` },
      h("div", { class: `s-name${hanzi ? " hanzi" : ""}` }, format(r.key), kind && h("span", { class: `s-badge ${kind}` }, kind === "weak" ? "Weak" : "Strong")),
      h("div", { class: "s-track" }, fill, mark),
      h("div", { class: "s-score" }, Math.round(r.score)),
      h("div", { class: "s-n muted" }, `${r.n}`));
  }));
}

function progressView() {
  const log = state.log || [];
  const head = h("div", { class: "row between page-head" },
    h("h1", {}, "Progress"),
    h("div", { class: "segmented", role: "group", "aria-label": "View" },
      [["overview", "Overview"], ["sentences", "Sentences"]].map(([key, label]) => h("button", { type: "button", "data-tab": key, "aria-pressed": String(progressTab === key), onclick: () => { progressTab = key; render(); } }, label))));
  if (progressTab === "sentences") return h("section", { class: "page" }, head, sentencesView());
  if (!log.length) {
    return h("section", { class: "page" }, head, h("p", { class: "lede" }, "Rate a few sentences and your progress will appear here: how much you recall, weak and strong areas, and what is coming up."));
  }
  const now = Date.now();
  const recall = recallRate(log);
  const weeks = weeklyRecall(log);
  const fc = forecast(state.reviews);
  const cal = calendar(log);
  const calMax = Math.max(1, ...cal.map((d) => d.n));
  const dayName = (t) => new Date(t).toLocaleDateString([], { weekday: "short" });
  const today = new Date(now).setHours(0, 0, 0, 0);
  const kl = state.knownLog || [];
  const monthAgo = [...kl].reverse().find((k) => now - k.t >= 30 * DAY_MS) || kl[0];
  const gained = monthAgo ? known.chars.size - monthAgo.chars : 0;

  // Weakest and strongest areas, themes and grammar patterns together.
  const areas = [...breakdown(log, "th").map((r) => ({ ...r, hanzi: false })), ...breakdown(log, "g").map((r) => ({ ...r, hanzi: true }))]
    .map((r) => ({ ...r, share: 1 - r.missRate })).sort((a, b) => a.share - b.share);
  const weakest = areas.slice(0, 3);
  const strongest = areas.slice(3).slice(-2).reverse();
  const areaRow = (r) => {
    const fill = h("i", { class: r.share < 0.6 ? "low" : r.share < 0.8 ? "mid" : "good" });
    fill.style.width = `${Math.max(3, r.share * 100)}%`;
    return h("div", { class: "area-row", title: `${r.key}: ${r.n} sentences in the last 60 days` },
      h("span", { class: `area-name${r.hanzi ? " hanzi" : ""}` }, r.key), h("div", { class: "area-track" }, fill), h("span", { class: "muted" }, pct(r.share)));
  };

  // How much of the bank is within reach.
  let reach = null;
  if (bankReady()) {
    const base = { known, allowedNew: null, maxNewWordsPct: 100 };
    reach = { total: bankReady().rows.length, onlyKnown: fitting({ ...base, maxNewPct: 0 }).length, oneFifth: fitting({ ...base, maxNewPct: 20 }).length };
  }
  const graded = log.filter((e) => e.sc != null && now - e.t <= 60 * DAY_MS);
  const overall = graded.length ? graded.reduce((sum, e) => sum + e.sc, 0) / graded.length : 0;

  return h("section", { class: "page" }, head,
    h("div", { class: "tiles" },
      h("div", { class: "panel stat-tile" }, h("b", {}, recall.n >= 10 ? pct(recall.rate) : "–"), h("span", { class: "muted" }, recall.n >= 10 ? "of reviews recalled, last 30 days" : `recall on reviews: needs 10 (${recall.n} so far)`)),
      h("div", { class: "panel stat-tile" }, h("b", {}, state.reviews.length), h("span", { class: "muted" }, `sentences in review, ${fc[0]} due today`)),
      h("div", { class: "panel stat-tile" }, h("b", {}, known.chars.size), h("span", { class: "muted" }, gained > 0 ? `characters known, +${gained} in a month` : "characters known"))),
    h("div", { class: "two" },
      h("div", { class: "panel" }, h("div", { class: "eyebrow" }, "Share recalled, by week"), scoreLine(weeks, { unit: "%", what: "recalled" })),
      h("div", { class: "panel" },
        h("div", { class: "eyebrow" }, "Weakest and strongest"),
        areas.length ? [weakest.map(areaRow), strongest.length ? h("hr", {}) : null, strongest.map(areaRow)]
          : h("p", { class: "muted small" }, "An area appears once it has 5 sentences in the last 60 days."),
        h("div", { class: "muted small" }, "Share of sentences recalled in each theme or pattern."))),
    h("details", { class: "panel more-progress" },
      h("summary", {}, "All themes, patterns and mistake types"),
      h("div", { class: "s-legend muted small" },
        h("span", {}, h("i", { class: "s-avg key" }), ` your overall average score (${Math.round(overall)})`),
        h("span", {}, "bar = average score, 0 to 100"),
        h("span", {}, "right-hand number = sentences")),
      h("h3", {}, "Themes"), strengthRows(breakdown(log, "th"), overall),
      h("h3", {}, "Grammar patterns"), strengthRows(breakdown(log, "g"), overall, (k) => k, true),
      h("h3", {}, "HSK levels"), strengthRows(breakdown(log, "h"), overall, (k) => (k === 7 ? "HSK 7-9" : `HSK ${k}`)),
      h("h3", {}, "Most common mistakes"),
      mistakeBars(log)),
    h("details", { class: "panel more-progress" },
      h("summary", {}, "Coming up, and days practised"),
      h("h3", {}, "Reviews due in the next 7 days"),
      barChart(fc.map((n, i) => ({ value: n, caption: i === 0 ? "Today" : dayName(today + i * DAY_MS) })), { max: Math.max(5, ...fc), title: "Reviews due on each of the next seven days", label: (it) => `${it.value}` }),
      h("p", { class: "muted small" }, `Today includes anything overdue. At most 40 reviews are given per day; ${reviewsLeftToday()} left today.`),
      h("h3", {}, "Days practised, last 12 weeks"),
      h("div", { class: "cal", role: "img", "aria-label": "Sentences practised on each of the last 84 days" },
        cal.map((d) => h("i", { class: `cal-day l${d.n === 0 ? 0 : Math.min(4, 1 + Math.floor((d.n / calMax) * 3))}`, title: `${new Date(d.date).toLocaleDateString([], { month: "short", day: "numeric" })}: ${d.n}` }))),
      h("p", { class: "muted small" }, `Oldest at the top left, today at the bottom right. A stronger colour means more sentences. ${cal.filter((d) => d.n).length} of 84 days practised.`),
      reach ? h("p", { class: "small" }, `Of the ${reach.total.toLocaleString()} sentences in the bank, `, h("b", {}, reach.onlyKnown.toLocaleString()), " use only characters you know and ", h("b", {}, reach.oneFifth.toLocaleString()), " have at most 20% new characters.") : null));
}

function mistakeBars(log) {
  const now = Date.now();
  const recent = log.filter((e) => e.sc != null && now - e.t <= 60 * 86400000);
  const counts = new Map();
  recent.forEach((e) => (e.c || []).forEach((c) => counts.set(c, (counts.get(c) || 0) + 1)));
  const rows = [...counts.entries()].filter(([c]) => CATEGORIES[c]).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return h("p", { class: "muted small" }, "No labelled mistakes yet. Each mistake the grader finds is given a type from now on.");
  const max = rows[0][1];
  return h("div", { class: "strength" }, rows.map(([c, n]) => {
    const fill = h("i", { class: "s-fill" });
    fill.style.width = `${Math.max(2, (n / max) * 100)}%`;
    return h("div", { class: "s-row", title: `${CATEGORIES[c]}: ${n} times, in ${pct(n / recent.length)} of graded answers` },
      h("div", { class: "s-name" }, CATEGORIES[c]),
      h("div", { class: "s-track" }, fill),
      h("div", { class: "s-score" }, n),
      h("div", { class: "s-n muted" }, pct(n / recent.length)));
  }));
}

// ---------- settings ----------

let flash = null; // { section, kind, text }
const flashFor = (section) => (flash?.section === section ? h("div", { class: `notice ${flash.kind}`, role: "status" }, flash.text) : null);
function note(section, kind, text) {
  flash = { section, kind, text };
  render();
}

// Settings → Test connection: one small request, reported in full.
let testing = false;
async function runConnectionTest() {
  testing = true;
  flash = null;
  render();
  try {
    const { reply, seconds } = await testConnection(state.settings.model);
    testing = false;
    note("api", "ok", `Connection works: ${providerName()} answered “${reply.slice(0, 40)}” in ${seconds.toFixed(1)} seconds.`);
  } catch (error) {
    testing = false;
    note("api", "error", error.message);
  }
}

// Settings → Account. Signing in is optional; without it everything stays on this device.
const account = { email: "", codeSent: false, busy: false };
function accountCard() {
  if (!accountsEnabled) return null;
  const run = async (fn, okText) => {
    account.busy = true; flash = null; render();
    try { await fn(); account.busy = false; if (okText) note("account", "ok", okText); else render(); }
    catch (error) { account.busy = false; note("account", "error", error.message); }
  };
  if (syncStatus.email) {
    const when = syncStatus.syncing ? "Syncing…" : syncStatus.lastSync ? `Last synced ${new Date(syncStatus.lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.` : "Not synced yet.";
    return h("section", { class: "card" },
      h("h2", {}, "Account"),
      flashFor("account"),
      syncStatus.error && h("div", { class: "notice error", role: "alert" }, syncStatus.error),
      h("p", {}, "Signed in as ", h("b", {}, syncStatus.email), ". ", h("span", { class: "muted", id: "syncwhen" }, when)),
      h("p", { class: "small muted" }, "Your progress is saved to your account and kept in step on every device where you sign in. API keys stay on each device and are never uploaded."),
      h("div", { class: "row" },
        h("button", { class: "btn", type: "button", disabled: syncStatus.syncing, onclick: () => syncNow() }, "Sync now"),
        h("button", { class: "btn", type: "button", disabled: account.busy, onclick: () => run(signOut, "") }, "Sign out"),
        h("button", { class: "btn danger", type: "button", id: "acct-delete", disabled: account.busy, onclick: () => {
          if (!confirm("Delete the practice data saved in your account and sign out? What is on this device stays here.")) return;
          run(deleteSynced, "Your synced data was deleted from your account and you were signed out. The copy on this device is untouched.");
        } }, "Delete my synced data")));
  }
  const email = h("input", { type: "text", id: "acct-email", inputmode: "email", autocomplete: "email", autocapitalize: "off", placeholder: "you@example.com", value: account.email, oninput: (e) => { account.email = e.target.value.trim(); } });
  const code = h("input", { type: "text", id: "acct-code", inputmode: "numeric", autocomplete: "one-time-code", placeholder: "6-digit code" });
  return h("section", { class: "card" },
    h("h2", {}, "Account"),
    flashFor("account"),
    h("p", { class: "small muted" }, "Optional. Sign in to keep your progress safe and in step across devices. What is on this device now is combined with your account, not replaced. See the ", h("a", { href: "privacy.html" }, "privacy policy"), "."),
    syncStatus.google && h("div", { class: "field" }, h("button", { class: "btn wide", type: "button", id: "acct-google", disabled: account.busy, onclick: () => run(signInWithGoogle, "") }, "Continue with Google")),
    !syncStatus.google && !emailSignIn && h("p", { class: "muted small" }, "Checking which sign-in options are available…"),
    emailSignIn && [
      h("div", { class: "field" },
        h("label", { for: "acct-email" }, syncStatus.google ? "Or sign in by email" : "Sign in by email"),
        email,
        h("div", { class: "hint" }, "We email you a sign-in link. No password.")),
      !account.codeSent
        ? h("button", { class: "btn", type: "button", id: "acct-send", disabled: account.busy, onclick: () => {
            if (!/^\S+@\S+\.\S+$/.test(account.email)) return note("account", "error", "Enter your email address first.");
            run(async () => { await sendEmailCode(account.email); account.codeSent = true; }, `Email sent to ${account.email}. It can take a minute to arrive.`);
          } }, "Email me a sign-in link")
        : [h("p", {}, "Open the link in the email ", h("b", {}, "in this browser"), ". If your mail app opens a different browser, press and hold the link, copy it, and paste it into this browser's address bar."),
          h("div", { class: "field" }, h("label", { for: "acct-code" }, "Or, if the email shows a 6-digit code, enter it here"), code),
          h("div", { class: "row" },
            h("button", { class: "btn primary", type: "button", id: "acct-verify", disabled: account.busy, onclick: () => {
              const token = code.value.replace(/\D/g, "");
              if (token.length < 6) return note("account", "error", "Enter the 6-digit code from the email.");
              run(async () => { await verifyEmailCode(account.email, token); account.codeSent = false; }, "");
            } }, "Sign in with code"),
            h("button", { class: "btn quiet", type: "button", onclick: () => { account.codeSent = false; flash = null; render(); } }, "Use a different email"))],
    ]);
}

function settingsView() {
  const s = state.settings;
  const set = (key, value) => { s[key] = value; save(); flash = null; render(); };

  // --- API key
  const keyInput = h("input", { type: "password", id: "apikey", autocomplete: "off", placeholder: getApiKey(provider()) ? "A key is saved on this device" : keyHint() });
  const apiCard = h("section", { class: "card" },
    h("h2", {}, "AI model"),
    flashFor("api"),
    h("div", { class: "field" },
      h("label", { for: "model" }, "Model"),
      modelPicker("model", (e) => set("model", e.target.value)),
      h("div", { class: "hint" }, "Used to grade answers and answer follow-ups; sentences come from the stored bank, not from AI. Prices are each provider's list price per million input / output tokens as of November 2026, charged to your own account; check the provider's pricing page for current figures.")),
    h("div", { class: "field" },
      h("label", { for: "apikey" }, `${providerName()} API key`),
      keyInput,
      h("div", { class: "hint" }, `Needed for the model selected above. Stored only in this browser on this device and sent only to ${providerName()}. It is not included in backups. Anyone who can open this browser's data on your unlocked device could read it.`)),
    h("div", { class: "row" },
      h("button", { class: "btn primary", type: "button", onclick: () => {
        const value = keyInput.value.trim();
        if (!value) return note("api", "error", "Paste a key first.");
        const { key, bad } = cleanApiKey(value);
        if (bad.length) return note("api", "error", `Not saved: a key cannot contain ${bad.slice(0, 5).join(" ")}. Copy the key again and paste it.`);
        setApiKey(key, provider());
        note("api", "ok", `${providerName()} key saved on this device.`);
      } }, "Save key"),
      getApiKey(provider()) && h("button", { class: "btn", type: "button", id: "testconn", disabled: testing, onclick: runConnectionTest }, testing ? "Testing…" : "Test connection"),
      getApiKey(provider()) && h("button", { class: "btn danger", type: "button", onclick: () => { setApiKey("", provider()); note("api", "ok", `${providerName()} key removed from this device.`); } }, "Remove key")));

  // --- Hanly
  const cutoffLabel = h("span", {}, `${Math.round(s.cutoff * 100)}%`);
  const ruleSelect = h("select", { id: "rule", onchange: (e) => set("knownRule", e.target.value) },
    h("option", { value: "reverse" }, "Reverse score reaches the cut-off"),
    h("option", { value: "normal" }, "Normal score reaches the cut-off"),
    h("option", { value: "both" }, "Both scores reach the cut-off"),
    h("option", { value: "any" }, "Everything in the file counts"));
  ruleSelect.value = s.knownRule;
  const file = filePicker("hanlyfile", state.hanly ? "Choose a newer Hanly file" : "Choose Hanly file", async (f) => {
    try {
      const entries = parseHanly(await f.text());
      state.hanly = { importedAt: Date.now(), fileName: f.name, entries };
      save();
      const k = buildKnown(state);
      note("hanly", "ok", `Imported ${k.items} Hanly items. ${k.hanlyCount} characters count as known with the current rule.`);
    } catch (error) {
      note("hanly", "error", error.message);
    }
  });
  const extra = h("textarea", { id: "extra", rows: "2", lang: "zh-Hans", class: "hanzi", value: state.extraKnown || "",
    onchange: (e) => { state.extraKnown = [...new Set([...e.target.value].filter(isHan))].join(""); save(); render(); } });
  const extraWords = h("textarea", { id: "extrawords", rows: "2", lang: "zh-Hans", class: "hanzi", value: (state.extraWords || []).join(" "),
    onchange: (e) => { state.extraWords = [...new Set(e.target.value.split(/[^\u4e00-\u9fff]+/).filter(Boolean))]; save(); render(); } });
  const hanlyCard = h("section", { class: "card" },
    h("h2", {}, "Characters and words you know"),
    flashFor("hanly"),
    h("p", { class: "count-line" }, h("b", {}, known.chars.size), " characters and ", h("b", {}, known.loose ? "all words made from them" : known.wordSet.size), known.loose ? " count as known" : " words known",
      h("span", { class: "muted" }, ` · ${known.hanlyCount} characters from Hanly, ${known.fromLevel} from your starting level, ${known.added} added here`)),
    h("div", { class: "field" },
      h("h3", {}, "Starting level"),
      levelPicker(() => { flash = null; render(); }),
      h("div", { class: "hint" }, "Characters first taught up to this HSK level count as known, and so does any word made only of known characters. Use None if you rely on a Hanly file alone.")),
    h("div", { class: "field" },
      h("h3", {}, "Hanly progress file"),
      state.hanly
        ? h("p", { class: "small muted" }, `${state.hanly.fileName} · imported ${new Date(state.hanly.importedAt).toLocaleDateString([], { dateStyle: "medium" })} · ${known.items} items, of which ${known.components} are components and are not counted.`)
        : h("p", { class: "small muted" }, "Choose the learning progress export (.json) from Hanly."),
      file,
      h("div", { class: "hint" }, "Importing again replaces the earlier import. The file stays on this device.")),
    h("div", { class: "field" }, h("label", { for: "rule" }, "A Hanly item counts as known when"), ruleSelect),
    s.knownRule !== "any" && h("div", { class: "field" },
      h("label", { for: "cutoff" }, "Cut-off score: ", cutoffLabel),
      h("input", { type: "range", id: "cutoff", min: "0", max: "100", step: "5", value: String(Math.round(s.cutoff * 100)),
        oninput: (e) => { cutoffLabel.textContent = `${e.target.value}%`; },
        onchange: (e) => set("cutoff", Number(e.target.value) / 100) }),
      h("div", { class: "hint" }, "Hanly's progress for an item, from 0% to 100%. A character also counts when a word containing it passes.")),
    h("div", { class: "field" },
      h("label", { for: "extra" }, "Characters added here"),
      extra,
      h("div", { class: "hint" }, "Characters you marked “I know” during practice. You can add or delete characters by hand.")),
    h("div", { class: "field" },
      h("label", { for: "extrawords" }, "Words added here"),
      extraWords,
      h("div", { class: "hint" }, "Words you marked “I know” during practice, separated by spaces. Known words include every passing Hanly item, single characters too.")),
    known.chars.size ? [h("h3", {}, "All known characters"), h("div", { class: "known-chars", lang: "zh-Hans", tabindex: "0" }, [...known.chars].join(""))] : null);

  // --- HSK
  const hskSelect = h("select", { id: "hsk", onchange: (e) => set("hskScheme", e.target.value) },
    h("option", { value: "new" }, "HSK 3.0 (2021 standard)"),
    h("option", { value: "old" }, "HSK 2.0 (older six-level lists)"));
  hskSelect.value = s.hskScheme;
  const hskCard = h("section", { class: "card" },
    h("h2", {}, "HSK version"),
    h("div", { class: "field" }, h("label", { for: "hsk" }, "Level lists used for the new-character cap"), hskSelect,
      h("div", { class: "hint" }, hskLabel() ? `Current cap: ${hskLabel()}. Change the level under Practice.` : "No cap is set. Change it under Practice.")));

  // --- Practice options
  const seg = (key, options) => h("div", { class: "segmented", role: "group" },
    options.map(([value, label]) => h("button", { type: "button", "aria-pressed": String((s[key] ?? "auto") === value || s[key] === value), onclick: () => set(key, value) }, label)));
  const row = (title, hint, control) => h("div", { class: "set-row" },
    h("div", { class: "grow" }, h("div", { class: "set-title" }, title), hint ? h("div", { class: "muted small" }, hint) : null), control);
  const pctLabel = h("span", { class: "muted" }, newPctText(s.maxNewPct));
  const wordsLabel = h("span", { class: "muted" }, newPctText(s.maxNewWordsPct));
  const practiceCard = h("section", { class: "card" },
    h("h2", {}, "Practice"),
    row("Sentences per session", "Reviews come first, then new ones.", seg("sessionLength", [[5, "5"], [10, "10"], [15, "15"], [20, "20"]])),
    row("Weekly goal", "Practice days per week. Nothing is lost if you miss it.", seg("weeklyGoal", [[0, "None"], [2, "2"], [3, "3"], [4, "4"], [5, "5"], [6, "6"], [7, "7"]])),
    row("Show words and pinyin straight away", "Otherwise they are one tap away, under Words.", seg("wordsOpen", [[true, "On"], [false, "Off"]])),
    row("Find the change yourself first", "Tap what was corrected before seeing why.", seg("spotFirst", [[true, "On"], [false, "Off"]])),
    row("Appearance", "Auto follows your device's light or dark setting.", seg("appearance", [["auto", "Auto"], ["light", "Light"], ["dark", "Dark"]])),
    h("h3", {}, "New material per sentence"),
    h("div", { class: "field" },
      h("div", { class: "row between" }, h("label", { for: "maxnew" }, "New characters"), pctLabel),
      h("input", { type: "range", id: "maxnew", min: "0", max: "100", step: "5", value: String(s.maxNewPct),
        oninput: (e) => { pctLabel.textContent = newPctText(Number(e.target.value)); },
        onchange: (e) => set("maxNewPct", Number(e.target.value)) }),
      h("div", { class: "hint" }, "The largest share of a sentence's characters that may be ones you have not learned.")),
    h("div", { class: "field" },
      h("div", { class: "row between" }, h("label", { for: "maxnewwords" }, "New words"), wordsLabel),
      h("input", { type: "range", id: "maxnewwords", min: "0", max: "100", step: "5", value: String(s.maxNewWordsPct),
        oninput: (e) => { wordsLabel.textContent = newPctText(Number(e.target.value)); },
        onchange: (e) => set("maxNewWordsPct", Number(e.target.value)) }),
      h("div", { class: "hint" }, "A word is known if you studied it in Hanly, marked it here, or it is a single character you know.")),
    h("div", { class: "field" },
      h("div", { class: "label" }, `New characters and grammar up to (${s.hskScheme === "old" ? "HSK 2.0" : "HSK 3.0"})`),
      seg("hskCap", [[1, "1"], [2, "2"], [3, "3"], [4, "4"], [5, "5"], [6, "6"], [0, "None"]])));
  const verdictCard = h("section", { class: "card" },
    h("h2", {}, "Which wording is more natural"),
    h("div", { class: "field" },
      seg("verdictModel", [["strong", MODELS.find((m) => m.id === verdictModel("strong", s.model))?.label || "Strongest model"], ["same", "The grading model"], ["off", "Nobody"]]),
      h("div", { class: "hint" }, "Asked separately when your answer is correct but worded differently from the reference. The two sentences are shown without saying which is yours. A stronger model costs a little more per answer.")));

  // --- Backup
  const restore = filePicker("restore", "Choose backup file", async (f) => {
    try {
      importData(await f.text());
      P = { phase: "setup" };
      note("backup", "ok", "Backup restored.");
    } catch (error) {
      note("backup", "error", error.message || "The file could not be read.");
    }
  });
  const dataCard = h("section", { class: "card" },
    h("h2", {}, "Your data"),
    flashFor("backup"),
    h("p", { class: "small muted" }, "Progress is kept only on this device. To use the app on another device, download a backup here and restore it there. Add the app to your Home Screen on iPad so Safari keeps its data."),
    h("div", { class: "field" }, h("button", { class: "btn", type: "button", onclick: downloadBackup }, "Download backup")),
    h("div", { class: "field" }, h("label", { for: "restore" }, "Restore from a backup"), restore,
      h("div", { class: "hint" }, "Replaces everything in the app on this device except API keys.")),
    h("div", { class: "field" }, h("button", { class: "btn", type: "button", onclick: () => { state.onboarded = false; obStep = 0; save(); P = { phase: "setup" }; go("practice"); } }, "Run first-time set-up again")));

  const dangerCard = h("section", { class: "card danger-zone" },
    h("h2", {}, "Delete data"),
    flashFor("danger"),
    h("p", { class: "small muted" }, "These cannot be undone. Download a backup first if you might want the data again."),
    h("div", { class: "row" },
      h("button", { class: "btn danger", type: "button", onclick: () => {
        if (!confirm("Delete all practice history from this device?")) return;
        state.history = [];
        save();
        note("danger", "ok", "History deleted.");
      } }, "Delete history"),
      h("button", { class: "btn danger", type: "button", onclick: () => {
        if (!confirm("Delete everything in the app on this device, including the Hanly import, history and reviews? API keys are kept.")) return;
        resetAll();
        P = { phase: "setup" };
        note("danger", "ok", "Everything was deleted.");
      } }, "Delete everything")));

  const sources = bankReady()?.sources || [];
  const about = h("section", { class: "card" },
    h("h2", {}, "Sentence sources and credits"),
    h("p", { class: "small muted" }, "Practice sentences come from these collections. Each sentence's source is shown under its reference answer."),
    h("ul", { class: "points small" },
      sources.map((src) => h("li", {}, src.url ? h("a", { href: src.url, target: "_blank", rel: "noopener" }, src.name) : src.name, ` — ${src.licence}`)),
      h("li", {}, "Word meanings: ", h("a", { href: "https://www.mdbg.net/chinese/dictionary?page=cc-cedict", target: "_blank", rel: "noopener" }, "CC-CEDICT"), " — CC BY-SA 4.0"),
      h("li", {}, "HSK levels: ", h("a", { href: "https://github.com/drkameleon/complete-hsk-vocabulary", target: "_blank", rel: "noopener" }, "complete-hsk-vocabulary"), " by Yanis Zafirópulos — MIT")),
    h("p", { class: "small muted" }, "Chinese Grammar Wiki sentences are licensed for non-commercial use only. Pinyin and word splitting for Tatoeba sentences are added automatically and can contain mistakes."),
    h("p", { class: "small muted" }, h("a", { href: "about.html" }, "About Juzi"), " · ", h("a", { href: "privacy.html" }, "Privacy policy"), " · ", h("a", { href: "terms.html" }, "Terms of use")),
    h("p", { class: "small muted", id: "version" }, MODULE_VERSION === APP_VERSION
      ? `App version ${APP_VERSION}.`
      : `App version ${APP_VERSION}, but an older part (${MODULE_VERSION}) is still loaded. Reload the page.`));
  const groups = [
    ["practice", "Practice", [practiceCard]],
    ["know", "What you know", [hanlyCard, hskCard]],
    ["ai", "AI grading", [apiCard, verdictCard]],
    ["account", "Account and sync", [accountCard() || h("section", { class: "card" }, h("h2", {}, "Account"), h("p", { class: "muted" }, "Accounts are not set up for this copy of the app. Your progress stays on this device; use a backup to move it."))]],
    ["data", "Your data", [dataCard, dangerCard]],
    ["about", "About and credits", [about]],
  ];
  const current = groups.find((g) => g[0] === settingsTab) || groups[0];
  return h("section", { class: "page settings" },
    h("div", { class: "set-nav" },
      h("h1", {}, "Settings"),
      h("div", { class: "set-list", role: "group", "aria-label": "Settings sections" },
        groups.map(([key, label]) => h("button", { type: "button", "data-set": key, "aria-pressed": String(key === current[0]), onclick: () => { settingsTab = key; flash = null; render(); window.scrollTo(0, 0); } }, label)))),
    h("div", { class: "set-pane" }, current[2]));
}


function downloadBackup() {
  const blob = new Blob([exportData()], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: `juzi-backup-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- start ----------

// Accounts: refresh the screen when the sign-in state or synced data changes,
// but never while an answer is being typed or graded.
initSync();
onSyncChange((dataChanged) => {
  const busy = view === "practice" && ["answer", "grading", "feedback", "loading"].includes(P.phase);
  if (view === "settings" || (dataChanged && !busy)) render();
});

// Devices that practised before the attempt log existed: rebuild it from the detailed history.
if (!(state.log || []).length && state.history.length) {
  const grade = { forgot: 1, hard: 2, recalled: 3, easy: 4 };
  state.log = [...state.history].reverse().map((a) => {
    const e = { t: a.at, sc: a.answer ? a.score : null, r: grade[a.rating] || (!a.answer ? 1 : a.score >= 80 ? 3 : a.score >= 50 ? 2 : 1) };
    if (a.theme) e.th = a.theme;
    const hsk = Number(String(a.hsk || "").replace(/\D+/g, "").slice(0, 1));
    if (hsk) e.h = hsk;
    if (a.grammar) e.g = a.grammar;
    if (a.review) e.rv = 1;
    return e;
  });
  save();
}

// Keep a dated record of how many characters and words are known.
function trackKnown() {
  const k = buildKnown(state);
  const kl = (state.knownLog = state.knownLog || []);
  const last = kl[kl.length - 1];
  if (!k.chars.size || (last && last.chars === k.chars.size && last.words === k.wordSet.size)) return;
  kl.push({ t: Date.now(), chars: k.chars.size, words: k.wordSet.size });
  if (kl.length > 400) kl.splice(1, kl.length - 400);
  save();
}
trackKnown();

render();
// Once the bank has loaded, refresh the session screen so it can show how many
// sentences fit. Other screens are left alone so nothing being typed is lost.
loadBank().then(() => { if ((state.onboarded && view === "practice" && P.phase === "setup") || view === "progress") render(); }).catch(() => {});

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
