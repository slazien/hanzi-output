// Builds a practice session (due reviews + freshly generated sentences) and
// keeps the spaced-review schedule.

import { state, save } from "./store.js";
import { buildKnown, hskAllowed, measure, measureWords, sentenceHsk, hanChars } from "./known.js";
import { generateSentences, ClaudeError } from "./claude.js";
import { ALL_THEMES } from "../data/themes.js";
import { GRAMMAR } from "../data/grammar.js";
import { loadBank, bankReady, fitting, pick, variantOf } from "./bank.js";
import { focusFilter, weakAreas } from "./insight.js";
import { review as fsrsReview, intervalFor, retrievability } from "./fsrs.js";

export const PASS_SCORE = 80;
const LEGACY_DAYS = [1, 3, 7, 14]; // gaps used by review records saved before self-rating
const DAY = 24 * 60 * 60 * 1000;
const MAX_ROUNDS = 3;

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const squash = (s) => String(s || "").replace(/\s+/g, "");

const DAILY_REVIEW_CAP = 40;

// Sentences due for review, the ones most likely to be forgotten first.
export function dueReviews(now = Date.now()) {
  return state.reviews.filter((r) => r.due <= now).sort((a, b) => recallNow(a, now) - recallNow(b, now));
}

// How many more reviews today's cap allows.
export function reviewsLeftToday(now = Date.now()) {
  const start = new Date(now).setHours(0, 0, 0, 0);
  const done = (state.log || []).filter((e) => e.rv && e.t >= start).length;
  return Math.max(0, DAILY_REVIEW_CAP - done);
}

export function hskLabel() {
  const { hskCap, hskScheme } = state.settings;
  if (!hskCap) return "";
  const version = hskScheme === "old" ? "HSK 2.0" : "HSK 3.0";
  return hskCap === 1 ? `${version} level 1` : `${version} levels 1-${hskCap}`;
}

// Keep the word breakdown only if it really reproduces the sentence.
function cleanWords(sentence) {
  const words = Array.isArray(sentence.words) ? sentence.words.filter((w) => w && typeof w.text === "string" && w.text) : [];
  const joined = squash(words.map((w) => w.text).join(""));
  if (!words.length || joined !== squash(sentence.chinese)) return null;
  return words.map((w) => ({ text: w.text.trim(), pinyin: String(w.pinyin || ""), gloss: String(w.gloss || "") })).filter((w) => w.text);
}

// Sentences come from the stored bank. Writing them with AI is switched off;
// buildWithAI below is kept so it can be turned back on.
export const AI_SENTENCES = false;

function grammarRe() {
  return GRAMMAR.find((g) => g.pattern === state.settings.grammar)?.re || "";
}

// The grammar patterns a sentence exercises: the most advanced ones it matches
// (at most two). HSK 1 patterns such as 是 or 的 are in nearly every sentence
// and say little, so they are left out.
const PATTERN_TESTS = GRAMMAR.filter((g) => g.level >= 2).map((g) => ({ pattern: g.pattern, level: g.level, re: new RegExp(g.re) })).sort((a, b) => b.level - a.level);
export function patternsOf(chinese) {
  const out = [];
  for (const p of PATTERN_TESTS) {
    if (p.re.test(chinese)) out.push(p.pattern);
    if (out.length === 2) break;
  }
  return out;
}

// Orders sentences so that neighbours practise different patterns: mixing
// patterns makes each one be chosen, not just repeated.
function interleave(items) {
  const left = shuffle(items);
  const out = [];
  while (left.length) {
    const prev = out[out.length - 1]?.patterns || [];
    let i = left.findIndex((it) => !(it.patterns || []).some((p) => prev.includes(p)));
    if (i < 0) i = 0;
    out.push(left.splice(i, 1)[0]);
  }
  return out;
}

// How many bank sentences fit the current settings (null until the bank loads).
export function countFitting() {
  if (!bankReady()) return null;
  const s = state.settings;
  return fitting({
    known: buildKnown(state), allowedNew: hskAllowed(s.hskScheme, s.hskCap),
    maxNewPct: s.maxNewPct, maxNewWordsPct: s.maxNewWordsPct, theme: s.theme, grammarRe: grammarRe(),
  }).length;
}

// A sentence whose review gap has grown past this many days is sometimes
// reviewed through a different sentence that reuses its words.
const VARY_AFTER_DAYS = 21;
const VARY_CHANCE = 0.5;

// Builds a session. With `focus` (a weak area from insight.js), about 60% of
// the new sentences target that area and the rest are ordinary ones.
export async function buildSession(onProgress = () => {}, focus = null) {
  const s = state.settings;
  const known = buildKnown(state);
  if (!known.chars.size && s.maxNewPct < 100) {
    throw new ClaudeError("The app does not know which characters you know yet. Choose your level or import a Hanly export in Settings, or set new characters to any.");
  }
  const length = s.sessionLength;
  const reviewShare = focus ? 0.2 : 0.5;
  const reviews = dueReviews().slice(0, Math.min(Math.ceil(length * reviewShare), reviewsLeftToday()));
  const freshNeeded = length - reviews.length;

  let fresh;
  let notice = "";
  let rows = [];
  const base = { known, allowedNew: hskAllowed(s.hskScheme, s.hskCap), maxNewPct: s.maxNewPct, maxNewWordsPct: s.maxNewWordsPct };
  const avoid = new Set([...state.history.slice(0, 300).map((h) => h.chinese), ...state.reviews.map((r) => r.chinese)]);
  if (AI_SENTENCES) {
    fresh = await buildWithAI(freshNeeded, known, reviews, onProgress);
  } else {
    onProgress("Choosing sentences…");
    await loadBank();
    const weak = (state.weak || []).map((w) => w.text);
    const decorate = (item) => ({ ...item, id: uid(), grammar: s.grammar, hsk: sentenceHsk(item.chinese, s.hskScheme), patterns: patternsOf(item.chinese) });
    if (focus) {
      const filter = focusFilter(focus);
      // When the focus is a word, its own characters do not count against the
      // new-material limits, or the word could never appear.
      const focusKnown = focus.kind === "word"
        ? { ...known, chars: new Set([...known.chars, ...hanChars(focus.key)]), wordSet: new Set([...known.wordSet, focus.key]) }
        : known;
      const focusRows = filter ? fitting({ ...base, known: focusKnown, ...filter }) : [];
      rows = fitting(base);
      const focused = pick(focusRows, { count: Math.min(freshNeeded, Math.ceil(length * 0.6)), weak, avoid }).map((i) => ({ ...decorate(i), grammar: focus.kind === "grammar" ? focus.key : "", focus: focus.label }));
      const taken = new Set([...avoid, ...focused.map((i) => i.chinese)]);
      const others = pick(rows, { count: freshNeeded - focused.length, weak, avoid: taken, spreadThemes: true }).map((i) => ({ ...decorate(i), grammar: "" }));
      fresh = interleave([...focused, ...others]);
      if (!focused.length) notice = `No sentences in the bank target “${focus.label}” within your current limits, so this is an ordinary session.`;
      else if (focused.length < Math.ceil(length * 0.6) && focused.length < freshNeeded) notice = `Only ${focused.length} ${focused.length === 1 ? "sentence targets" : "sentences target"} “${focus.label}” within your current limits; the rest are ordinary sentences.`;
    } else {
      rows = fitting({ ...base, theme: s.theme, grammarRe: grammarRe() });
      // A grammar pattern that has been going badly comes back in a few
      // different sentences, mixed in with the rest.
      let again = [];
      const weakPattern = s.grammar ? null : weakAreas(state.log || []).find((a) => a.kind === "grammar");
      if (weakPattern) {
        const re = GRAMMAR.find((g) => g.pattern === weakPattern.key)?.re;
        const matching = re ? fitting({ ...base, theme: s.theme, grammarRe: re }) : [];
        again = pick(matching, { count: Math.min(freshNeeded, Math.max(1, Math.round(freshNeeded * 0.3))), avoid }).map(decorate);
      }
      // A wording the reference used and the learner did not comes back in one
      // other sentence per session, for up to two such wordings.
      const back = [];
      for (const p of livePhrasings().slice(0, 2)) {
        if (back.length + again.length >= freshNeeded) break;
        // The piece's own characters do not count as new material, or a piece
        // made of characters not yet learned could never come back.
        const own = hanChars(p.text);
        const pool = p.pattern || own.every((ch) => known.chars.has(ch)) ? rows
          : fitting({ ...base, known: { ...known, chars: new Set([...known.chars, ...own]), wordSet: new Set([...known.wordSet, p.text]) }, theme: s.theme, grammarRe: grammarRe() });
        const having = pool.filter((row) => phrasingIn(p, row) && !avoid.has(row.chinese) && !back.some((b) => b.chinese === row.chinese));
        const one = pick(having, { count: 1, avoid })[0];
        if (one) back.push({ ...decorate(one), back: p.text });
      }
      const taken = new Set([...avoid, ...again.map((i) => i.chinese), ...back.map((i) => i.chinese)]);
      // With a very small pool the picker can repeat a sentence; keep the first
      // of each, the "coming back" ones first so they keep their label.
      const all = [...back, ...again, ...pick(rows, { count: freshNeeded - again.length - back.length, weak, avoid: taken, spreadThemes: !s.theme }).map(decorate)];
      fresh = interleave(all.filter((item, k) => all.findIndex((other) => other.chinese === item.chinese) === k));
      if (fresh.length && fresh.length < freshNeeded) {
        notice = `Only ${fresh.length} ${fresh.length === 1 ? "sentence fits" : "sentences fit"} these settings, so this session is shorter. Allow more new characters or words, or pick another theme, to get more.`;
      }
    }
  }

  const everything = bankReady() ? fitting(base) : [];
  const reviewItems = reviews.map((r) => {
    const item = {
      id: uid(),
      reviewId: r.id,
      english: r.english,
      chinese: r.chinese,
      words: r.words || null,
      grammar: r.grammar || "",
      theme: r.theme || "",
      note: r.note || "",
      src: r.src,
      ref: r.ref,
      hsk: sentenceHsk(r.chinese, s.hskScheme),
      patterns: patternsOf(r.chinese),
    };
    // Well-established sentences are sometimes reviewed through a different
    // sentence with the same words, so the wording is not learned by heart.
    if (r.s >= VARY_AFTER_DAYS && Math.random() < VARY_CHANCE) {
      const variant = variantOf(r.chinese, r.words, everything, avoid);
      if (variant) return { ...item, ...variant, grammar: "", hsk: sentenceHsk(variant.chinese, s.hskScheme), patterns: patternsOf(variant.chinese), variantOf: r.chinese };
    }
    return item;
  });

  // Spread the review sentences through the session.
  const items = [];
  const rev = [...reviewItems];
  while (fresh.length || rev.length) {
    if (fresh.length) items.push(fresh.shift());
    if (rev.length) items.push(rev.shift());
  }
  if (!items.length) {
    throw new ClaudeError("No sentences in the bank fit these settings. Allow more new characters or words, raise the HSK level, or choose another theme or grammar pattern.");
  }
  return { items, notice };
}

// Writes sentences with the AI model (unused while AI_SENTENCES is false).
async function buildWithAI(freshNeeded, known, reviews, onProgress) {
  const s = state.settings;
  const allowedNew = hskAllowed(s.hskScheme, s.hskCap);
  const accepted = [];
  const rejected = [];
  const avoid = state.history.slice(0, 15).map((h) => h.english);
  let feedback = [];
  const seen = new Set(reviews.map((r) => squash(r.chinese)));

  for (let round = 1; round <= MAX_ROUNDS && accepted.length < freshNeeded; round++) {
    onProgress(round === 1 ? "Writing sentences…" : "Replacing sentences that used too many new characters…");
    const missing = freshNeeded - accepted.length;
    const candidates = await generateSentences({
      model: s.model,
      count: missing + 2,
      known: [...known.chars].join(""),
      knownWords: known.words,
      maxNewPct: s.maxNewPct,
      maxNewWordsPct: s.maxNewWordsPct,
      hskLabel: hskLabel(),
      grammar: s.grammar,
      theme: s.theme,
      themes: s.theme ? null : shuffle(ALL_THEMES).slice(0, missing + 2),
      focus: (state.weak || []).slice(0, 8).map((w) => w.text),
      avoid: [...avoid, ...accepted.map((a) => a.english)],
      feedback,
    });
    feedback = [];
    for (const c of candidates) {
      if (!c?.english || !c?.chinese || !hanChars(c.chinese).length) continue;
      const key = squash(c.chinese);
      if (seen.has(key)) continue;
      seen.add(key);
      const m = measure(c.chinese, known.chars, allowedNew);
      const words = cleanWords(c);
      const item = {
        id: uid(), english: c.english.trim(), chinese: c.chinese.trim(), words, grammar: s.grammar,
        theme: s.theme || (ALL_THEMES.includes(c.theme) ? c.theme : ""),
        note: String(c.note || "").trim(), hsk: sentenceHsk(c.chinese, s.hskScheme),
      };
      const overPct = m.pct > s.maxNewPct + 0.01;
      const limitWords = s.maxNewWordsPct < 100;
      const mw = words ? measureWords(words, known) : null;
      const overWords = limitWords && (!mw || mw.pct > s.maxNewWordsPct + 0.01);
      if (!overPct && !overWords && !m.overCap.length) {
        if (accepted.length < freshNeeded) accepted.push(item);
        continue;
      }
      rejected.push({ item, excess: Math.max(0, m.pct - s.maxNewPct) + (mw ? Math.max(0, mw.pct - s.maxNewWordsPct) : limitWords ? 50 : 0) + m.overCap.length * 100 });
      const reasons = [];
      if (overPct) reasons.push(`${Math.round(m.pct)}% of its characters are outside the known list (${m.distinctNew.join(" ")}); the limit is ${s.maxNewPct}%`);
      if (overWords && mw) reasons.push(`${Math.round(mw.pct)}% of its words are new (${mw.newWords.join(" ")}); the limit is ${s.maxNewWordsPct}%`);
      if (overWords && !mw) reasons.push('its "words" list did not reproduce the sentence exactly');
      if (m.overCap.length) reasons.push(`${m.overCap.join(" ")} ${m.overCap.length > 1 ? "are" : "is"} above ${hskLabel()}`);
      feedback.push(`${c.chinese} — ${reasons.join("; ")}`);
    }
  }
  if (accepted.length < freshNeeded) {
    rejected.sort((a, b) => a.excess - b.excess);
    for (const r of rejected) {
      if (accepted.length >= freshNeeded) break;
      accepted.push({ ...r.item, overLimit: true });
    }
  }
  return accepted;
}

// ---------- self-rated spaced review (FSRS) ----------
// After each sentence the learner rates how it went. The rating, not the AI
// score, decides when the sentence comes back; the timing comes from FSRS.

export const RATINGS = [
  { id: "forgot", label: "Forgot" },
  { id: "hard", label: "Hard" },
  { id: "recalled", label: "Recalled" },
  { id: "easy", label: "Easy" },
];
const GRADE = { forgot: 1, hard: 2, recalled: 3, easy: 4 };
const MINUTE = 1 / (24 * 60); // in days
const RELEARN_MINUTES = 10; // a forgotten sentence is due again this soon

function reviewOf(item) {
  return item.reviewId ? state.reviews.find((r) => r.id === item.reviewId) : null;
}

// Memory state of a review record. Records saved before FSRS only have a gap
// in days: that gap is taken as the stability, with a middling difficulty.
function memoryOf(record) {
  if (!record) return null;
  if (record.s) return { s: record.s, d: record.d, last: record.last };
  const gap = record.interval ?? LEGACY_DAYS[record.step] ?? 1;
  return { s: Math.max(0.5, gap), d: 5, last: (record.due || Date.now()) - gap * DAY };
}

// Chance (0-1) that a sentence in review would be recalled right now.
export function recallNow(record, now = Date.now()) {
  const m = memoryOf(record);
  return m ? retrievability((now - m.last) / DAY, m.s) : 1;
}

// What a rating would do: the new memory state and the gap until the next review, in days.
function outcome(item, rating, now) {
  const m = memoryOf(reviewOf(item));
  const next = fsrsReview(m && { s: m.s, d: m.d }, GRADE[rating], m ? (now - m.last) / DAY : 0);
  const gap = rating === "forgot" ? RELEARN_MINUTES * MINUTE : intervalFor(next.s);
  return { ...next, gap };
}

// The gap shown on each rating button.
export function previewInterval(item, rating, now = Date.now()) {
  return outcome(item, rating, now).gap;
}

export function intervalText(days) {
  if (days < 1 / 24) return `${Math.round(days / MINUTE)} minutes`;
  if (days < 1) return `${Math.round(days * 24)} hours`;
  const d = Math.round(days);
  if (d < 31) return d === 1 ? "1 day" : `${d} days`;
  if (d < 365) { const months = Math.round(d / 30); return months === 1 ? "1 month" : `${months} months`; }
  return "1 year";
}

// What the AI's score would suggest; the learner can overrule it.
export function suggestRating(grade) {
  if (grade.skipped || grade.score < 50) return "forgot";
  if (grade.score < PASS_SCORE) return "hard";
  // Correct but not how a native speaker would say it: worth seeing again soon.
  if (grade.naturalness === "unnatural" && grade.naturalnessSure) return "hard";
  if (grade.naturalness === "unnatural" || grade.naturalness === "acceptable_marked") return "recalled";
  return grade.score >= 95 ? "easy" : "recalled";
}

// Applies a rating. Returns true when the sentence should be retried in this
// session (Forgot, or Hard on a sentence seen for the first time).
export function scheduleReview(item, rating, now = Date.now()) {
  let record = reviewOf(item);
  const first = !record;
  const next = outcome(item, rating, now);
  if (!record) {
    // A variation shown in place of a review keeps updating the original record.
    record = {
      id: uid(),
      english: item.english,
      chinese: item.chinese,
      words: item.words,
      grammar: item.grammar,
      theme: item.theme || "",
      note: item.note || "",
      src: item.src,
      ref: item.ref,
      reps: 0,
      lapses: 0,
    };
    state.reviews.push(record);
    item.reviewId = record.id;
  }
  delete record.step;
  delete record.interval;
  record.s = next.s;
  record.d = next.d;
  record.last = now;
  record.due = now + next.gap * DAY;
  record.reps = (record.reps || 0) + 1;
  // The last real rating, to notice a sentence that was missed and is now
  // recalled. A retry straight after seeing the answer does not count.
  if (!item.tries) record.lr = GRADE[rating];
  if (rating === "forgot") record.lapses = (record.lapses || 0) + 1;
  save();
  return rating === "forgot" || (rating === "hard" && first);
}

// ---------- attempt log ----------
// A compact line per rated attempt, kept much longer than the detailed
// history, for the Progress screen and for finding weak areas.
const LOG_LIMIT = 6000;

export function logAttempt(item, grade, rating, wasReview, gapBefore, hints = 0, now = Date.now()) {
  const hsk = Number(String(item.hsk || "").replace(/\D+/g, "").slice(0, 1)) || 0;
  const entry = { t: now, sc: grade.skipped ? null : grade.score, r: GRADE[rating] };
  if (item.theme) entry.th = item.theme;
  if (hsk) entry.h = hsk;
  if (item.grammar) entry.g = item.grammar;
  const patterns = (item.patterns || []).filter((p) => p !== item.grammar);
  if (patterns.length) entry.p = patterns;
  if (hints) entry.hn = hints;
  const cats = [...new Set((grade.issues || []).map((i) => i.category).filter(Boolean))];
  if (grade.naturalness === "unnatural" || (grade.naturalness === "acceptable_marked" && grade.naturalnessSure)) cats.push("natural");
  if (cats.length) entry.c = cats;
  if (grade.weak?.length) entry.w = grade.weak;
  if (wasReview) { entry.rv = 1; entry.iv = Math.round(gapBefore * 10) / 10; }
  state.log = state.log || [];
  state.log.push(entry);
  if (state.log.length > LOG_LIMIT) state.log.splice(0, state.log.length - LOG_LIMIT);
  save();
}

// Words and patterns the learner got wrong are remembered so that new
// sentences can bring them back in a different context.
export function addWeak(texts) {
  const list = state.weak || [];
  for (const text of texts || []) {
    const found = list.find((w) => w.text === text);
    if (found) found.at = Date.now();
    else list.unshift({ text, at: Date.now() });
  }
  state.weak = list.sort((a, b) => b.at - a.at).slice(0, 30);
  save();
}

// Wordings the reference used and the learner did not (的话, 没空 ...). They
// are preferred when sentences are chosen, so the same device turns up again
// in a different sentence, and are dropped once the learner uses one in an
// answer of their own, or after a month.
const PHRASING_DAYS = 30;
export function livePhrasings(now = Date.now()) {
  return (state.phrasings || []).filter((p) => now - p.at < PHRASING_DAYS * DAY);
}
// A piece is tracked as whole words of the reference (so 的话 is the word, not
// a 的 that happens to stand before 话). Pieces that work together across a
// gap, like 是 … 的, are tracked through the grammar pattern they belong to.
export function addPhrasings(grade, item, answer) {
  if (!grade.referencePreference || grade.referencePreference === "answer") return;
  const reference = item.chinese;
  const tokens = (item.words || []).map((w) => hanChars(w.text).join("")).filter(Boolean);
  const wholeWords = (text) => {
    for (let a = 0; a < tokens.length; a++) for (let b = a + 1; b <= tokens.length; b++) if (tokens.slice(a, b).join("") === text) return tokens.slice(a, b);
    return null;
  };
  const list = livePhrasings();
  const add = (entry) => {
    const found = list.find((p) => p.text === entry.text);
    if (found) Object.assign(found, entry); else list.unshift(entry);
  };
  for (const d of grade.referenceDifferences || []) {
    const parts = (Array.isArray(d.ref) ? d.ref.map((x) => x.t) : [d.ref]).map((t) => hanChars(t).join("")).filter(Boolean);
    if (!parts.length || d.type === "word_order") continue;
    // Single characters found in almost every sentence are not worth bringing back.
    if (parts.length === 1 && /^[了的是我你他她它不很也都在有个吗]$/.test(parts[0])) continue;
    const words = parts.length === 1 && parts[0].length <= 6 ? wholeWords(parts[0]) : null;
    if (words) {
      if (!answer.includes(parts[0])) add({ text: parts[0], tokens: words, what: d.what, at: Date.now() });
      continue;
    }
    const pattern = GRAMMAR.filter((x) => x.level >= 2 && parts.every((t) => [...t].every((ch) => x.pattern.includes(ch))))
      .find((x) => new RegExp(x.re).test(reference) && !new RegExp(x.re).test(answer));
    if (pattern) add({ text: pattern.pattern, pattern: pattern.pattern, what: d.what, at: Date.now() });
  }
  state.phrasings = list.sort((a, b) => b.at - a.at).slice(0, 20);
  save();
}
const patternRe = (p) => new RegExp(GRAMMAR.find((x) => x.pattern === p.pattern)?.re || "$^");
// Does a bank sentence (row) contain a tracked piece?
export function phrasingIn(p, row) {
  if (p.pattern) return patternRe(p).test(row.chinese);
  if (!p.tokens) return row.chinese.includes(p.text);
  const t = row.tokens;
  for (let a = 0; a + p.tokens.length <= t.length; a++) if (p.tokens.every((w, k) => t[a + k] === w)) return true;
  return false;
}
// Dropped once the learner uses the piece in an answer of their own.
export function easePhrasings(answer) {
  const before = (state.phrasings || []).length;
  state.phrasings = livePhrasings().filter((p) => !(p.pattern ? patternRe(p).test(answer) : answer.includes(p.text)));
  if (state.phrasings.length !== before) save();
}

// Replaces the grade stored with a history entry (after a second opinion).
export function updateHistoryGrade(id, grade) {
  const entry = state.history.find((h) => h.id === id);
  if (entry) { Object.assign(entry, gradeFields(grade)); save(); }
}

// A weak point is cleared once a sentence containing it is recalled.
export function easeWeak(chinese, except = []) {
  state.weak = (state.weak || []).filter((w) => except.includes(w.text) || !chinese.includes(w.text));
  save();
}

export function setLastRating(rating) {
  if (state.history[0]) {
    state.history[0].rating = rating;
    save();
  }
}

const gradeFields = (grade) => ({
  score: grade.score,
  verdict: grade.verdict,
  corrected: grade.corrected,
  strengths: grade.strengths,
  issues: grade.issues,
  note: grade.note,
  meaning: grade.meaning,
  accuracy: grade.accuracy,
  naturalness: grade.naturalness,
  naturalVersion: grade.naturalVersion,
  naturalnessNote: grade.naturalnessNote,
  naturalnessSure: grade.naturalnessSure,
  referencePreference: grade.referencePreference,
  referenceComparison: grade.referenceComparison,
  referenceDifferences: grade.referenceDifferences,
  referenceStrength: grade.referenceStrength,
  referenceJudge: grade.referenceJudge,
  referenceOverride: grade.referenceOverride,
});

// After a second opinion: replace the grade on the newest history entry and
// keep both verdicts, so disputed cases can be reviewed and added to the
// grader's test set.
export function recordDispute(item, answer, before, after) {
  if (state.history[0]) Object.assign(state.history[0], gradeFields(after), { disputed: true });
  state.disputes = state.disputes || [];
  state.disputes.unshift({ t: Date.now(), english: item.english, reference: item.chinese, answer, before: gradeFields(before), after: gradeFields(after) });
  state.disputes.length = Math.min(state.disputes.length, 100);
  save();
}

export function recordAttempt(item, answer, grade) {
  state.history.unshift({
    id: uid(),
    at: Date.now(),
    english: item.english,
    chinese: item.chinese,
    words: item.words || null,
    sentenceNote: item.note || "",
    hsk: item.hsk || "",
    src: item.src,
    ref: item.ref,
    theme: item.theme || "",
    grammar: item.grammar || "",
    answer,
    review: Boolean(item.reviewId),
    ...gradeFields(grade),
  });
  save();
}
