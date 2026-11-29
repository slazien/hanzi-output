// How an answer is graded: the instructions and output format given to the
// model, and how its ratings become a score. Kept free of browser code so the
// test harness in tools/ can use exactly what the app uses.

import { CATEGORIES } from "./insight.js";
import { GRAMMAR } from "../data/grammar.js";

// The grammar patterns a sentence uses that come with a rule (`tip`), the
// more advanced first. `chosen` is a pattern picked for the session.
const NOTED = GRAMMAR.filter((x) => x.tip).map((x) => ({ ...x, test: new RegExp(x.re) })).sort((a, b) => b.level - a.level);
export function patternNotes(chinese, chosen = "", limit = 5) {
  const hits = NOTED.filter((x) => x.pattern === chosen || x.test.test(chinese));
  hits.sort((a, b) => (b.pattern === chosen) - (a.pattern === chosen));
  return hits.slice(0, limit).map(({ pattern, name, structure, tip }) => ({ pattern, name, structure, tip }));
}

// Conventions where a sentence can be grammatical yet not what a native
// speaker would say. The grader must name one of these to flag naturalness.
export const CONVENTIONS = {
  de_kinship: "的 with family and close relationships",
  redundant_pronoun: "Repeated or unneeded pronouns and possessives",
  shi_adjective: "是 before an adjective",
  hen_adjective: "很 with adjectives",
  he_clauses: "和 used to join clauses",
  yige_overuse: "一个 where Chinese leaves it out",
  le_usage: "了 used too often or in the wrong place",
  bei_overuse: "被 where an active sentence is normal",
  word_order: "Word order that is possible but unusual",
  measure_word_default: "个 where a specific measure word is usual",
  literal_translation: "A word-for-word rendering of an English phrase",
  register: "Too formal or too written for the situation",
  other: "Another convention of natural usage",
  none: "No naturalness problem",
};

const hanChars = (text) => [...String(text || "")].filter((c) => c >= "一" && c <= "鿿");

// Lines two sentences up, character by character. Returns the pieces in
// order: { a, b, same, ai, bi }, where a is from the answer, b from the
// reference (either may be empty) and ai / bi are where they start.
export function alignChars(answer, reference, words = null) {
  const x = hanChars(answer), y = hanChars(reference);
  const n = x.length, m = y.length;
  // Which reference word each character belongs to, so that a match is not
  // split across a word (要是 stays together) when two line-ups tie.
  const wordOf = [];
  (words || []).forEach((w, k) => hanChars(w.text).forEach(() => wordOf.push(k)));
  const sameWord = (j) => wordOf.length === m && j > 0 && wordOf[j] === wordOf[j - 1];
  // A run of matches scores a little extra, most inside one reference word,
  // and matches far from the same relative position score a little less.
  const run = (j) => (sameWord(j) ? 1 : wordOf.length === m ? 0 : 0.5);
  const hit = (i, j) => 1 - 0.3 * Math.abs(i / n - j / m);
  // M: best score ending with x[i-1] matched to y[j-1]; G: ending in a gap.
  const NEG = -1e9;
  const M = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(NEG));
  const G = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(NEG));
  G[0].fill(0);
  for (let i = 0; i <= n; i++) G[i][0] = 0;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    if (x[i - 1] === y[j - 1]) M[i][j] = hit(i, j) + Math.max(M[i - 1][j - 1] + run(j - 1), G[i - 1][j - 1]);
    G[i][j] = Math.max(M[i - 1][j], G[i - 1][j], M[i][j - 1], G[i][j - 1]);
  }
  const ops = [];
  let i = n, j = m, inM = M[n][m] >= G[n][m];
  while (i > 0 || j > 0) {
    if (inM) {
      ops.push([true, x[i - 1], y[j - 1], i - 1, j - 1]);
      inM = M[i - 1][j - 1] + run(j - 1) >= G[i - 1][j - 1] && M[i - 1][j - 1] > NEG / 2;
      i--; j--;
    } else if (i > 0 && (j === 0 || Math.max(M[i - 1][j], G[i - 1][j]) >= Math.max(M[i][j - 1], G[i][j - 1]))) {
      ops.push([false, x[i - 1], "", i - 1, j]);
      inM = M[i - 1][j] >= G[i - 1][j] && M[i - 1][j] > NEG / 2;
      i--;
    } else {
      ops.push([false, "", y[j - 1], i, j - 1]);
      inM = M[i][j - 1] >= G[i][j - 1] && M[i][j - 1] > NEG / 2;
      j--;
    }
  }
  const segs = [];
  for (const [same, a, b, ai, bi] of ops.reverse()) {
    const last = segs[segs.length - 1];
    if (last && last.same === same) { last.a += a; last.b += b; } else segs.push({ same, a, b, ai, bi });
  }
  // A differing piece that starts or ends inside a reference word takes the
  // rest of that word from its matching neighbours (没空 / 没有时间, not 空 / 有时间).
  if (wordOf.length === m) {
    for (let k = 0; k < segs.length; k++) {
      const s = segs[k];
      if (s.same || !s.b) continue;
      const prev = segs[k - 1], next = segs[k + 1];
      let left = 0;
      while (prev?.same && left < prev.b.length && s.bi - left > 0 && wordOf[s.bi - left] === wordOf[s.bi - left - 1]) left++;
      if (left) {
        const moved = prev.b.slice(-left);
        prev.a = prev.a.slice(0, -left); prev.b = prev.b.slice(0, -left);
        s.a = moved + s.a; s.b = moved + s.b; s.ai -= left; s.bi -= left;
      }
      let right = 0;
      const end = () => s.bi + s.b.length;
      while (next?.same && right < next.b.length && end() + right < m && wordOf[end() + right] === wordOf[end() + right - 1]) right++;
      if (right) {
        const moved = next.b.slice(0, right);
        next.a = next.a.slice(right); next.b = next.b.slice(right); next.ai += right; next.bi += right;
        s.a += moved; s.b += moved;
      }
    }
    return segs.filter((s) => s.a || s.b);
  }
  return segs;
}

// The numbered pieces where an answer and the reference differ, as found by
// alignChars: [{ n, a, b, ai, bi }]. The grader explains these pieces; it
// does not choose its own.
export function diffPieces(answer, reference, words = null) {
  if (hanChars(answer).join("") === hanChars(reference).join("")) return [];
  return alignChars(answer, reference, words).filter((s) => !s.same).map((s, k) => ({ n: k + 1, a: s.a, b: s.b, ai: s.ai, bi: s.bi }));
}

// The kinds of difference between a correct answer and the reference.
export const DIFFERENCE_TYPES = {
  word_order: "Word order",
  particle: "Particle",
  word_choice: "Word choice",
  structure: "Structure",
  emphasis: "Emphasis",
  formality: "Formality",
  omission: "Left out",
};

const str = { type: "string" };
const pick = (values) => ({ type: "string", enum: values });
const obj = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });

// Evidence first (the correction and the mistakes), then the ratings that rest on it.
export const GRADE_SCHEMA = obj({
  corrected: str,
  issues: { type: "array", items: obj({ quote: str, problem: str, fix: str, category: pick(Object.keys(CATEGORIES)) }) },
  meaning: pick(["full", "mostly", "partly", "wrong"]),
  accuracy: pick(["correct", "minor_errors", "major_errors"]),
  naturalness: pick(["natural", "acceptable_marked", "unnatural", "not_applicable"]),
  convention: pick(Object.keys(CONVENTIONS)),
  natural_version: str,
  naturalness_note: str,
  naturalness_confidence: pick(["high", "low"]),
  reference_preference: pick(["reference", "either", "answer", "not_compared"]),
  reference_differences: { type: "array", items: obj({ pieces: { type: "array", items: { type: "integer" } }, type: pick(Object.keys(DIFFERENCE_TYPES)), what: str }) },
  reference_comparison: str,
  verdict: str,
  strengths: { type: "array", items: str },
  weak_points: { type: "array", items: str },
  note: str,
});

export const GRADE_SYSTEM = `You grade one learner's English-to-Chinese translation. The learner is a native English speaker writing simplified characters. Make three separate judgements, in this order.

1. CORRECTNESS. Is the answer grammatical Mandarin that conveys the English sentence?
- The reference translation is only one valid answer. Accept any other correct wording, word order or synonym. Never count a difference from the reference as a mistake in itself.
- Ignore missing or different punctuation.
- If a grammar pattern is named, the answer should use it; say so in an issue if it does not.
- "corrected": the learner's own sentence with the SMALLEST changes that make it correct. Change only what is wrong. Do not improve style here. If it is already correct, repeat it unchanged.
- "issues": each real mistake, at most three, most important first: "quote" (the wrong part of their answer, or "" if something is missing), "problem" (why it is wrong, in plain English), "fix" (the corrected Chinese) and "category", the one label that fits best:
  word_choice (a wrong word), measure_word, aspect (了 / 过 / 着), word_order, ba_bei (把 or 被 constructions), complement (result, direction, degree or potential complements), particle (的 / 地 / 得 / 吗 / 呢 / 吧), preposition (在 / 给 / 对 / 跟 / 从 and similar), negation (不 / 没 and adverb placement), connector (linking clauses: 因为, 但是, 如果 ...), missing_word, extra_word, character (a wrong or mistyped character), other.
  Empty when the answer is correct. Naturalness points never go here.
- Judge meaning against the English sentence, not against the reference: an answer that conveys the English in other words, or with 了 or a time word in another valid position, has full meaning.
- "meaning": full (everything conveyed), mostly (a small detail lost or changed), partly (an important part lost or changed), wrong (a different meaning, or no real attempt).
- "accuracy": correct (no mistakes), minor_errors (small slips that leave the sentence understandable), major_errors (ungrammatical or confusing).

2. NATURALNESS. Only if the answer is correct or nearly so: is this how a native speaker would normally say it?
- "naturalness": natural; acceptable_marked (fine, but a native speaker would more often say it another way); unnatural (grammatical, yet a native speaker would not say it this way); not_applicable (the answer has major errors or the wrong meaning).
- Judge naturalness from the answer alone, as if there were no reference. Being worded differently from the reference is never a reason for acceptable_marked or unnatural; that difference is described separately in step 3.
- Flag naturalness ONLY when you can name the specific convention involved. If you cannot name one, or you are unsure, answer natural. A different but equally normal wording is natural.
- "convention": de_kinship (的 is normally dropped with family and close relationships: 我妈妈, 我朋友, 我们学校), redundant_pronoun (repeating 我, or possessives English needs and Chinese drops: 我洗手, not 我洗我的手), shi_adjective (是 before an adjective: 他很高, not 他是很高), hen_adjective (a bare adjective predicate that sounds comparative or abrupt without 很), he_clauses (和 joining clauses or verbs where Chinese uses a comma, 也, 还 or 然后), yige_overuse (一个 where Chinese omits it: 她是老师), le_usage (了 after every verb, or missing where expected), bei_overuse (被 where an active sentence is normal), word_order (possible but unusual order, such as time or place after the verb phrase), measure_word_default (个 where a specific measure word is usual), literal_translation (word-for-word from an English phrase where Chinese has a set way to say it), register (written or formal words such as 因此, 以及, or 您 to a friend, in an everyday sentence), other, none.
- "natural_version": the sentence a native speaker would most naturally say, keeping the learner's meaning and as much of their wording as possible. "" when naturalness is natural or not_applicable.
- "naturalness_note": one sentence in plain English naming the convention and why. "" when natural or not_applicable.
- "naturalness_confidence": high when most native speakers would agree; low when it is a matter of taste, region or context.
- Never flag regional or register choices that suit the sentence: Mainland and Taiwan vocabulary are both fine, 您 is right where respect fits, and formal wording is right for a formal English sentence.

Examples of naturalness judgements (the learner's answer is grammatical in every case):
- "This is my mum." 这是我的妈妈。 -> unnatural, de_kinship, 这是我妈妈。
- "I wash my hands before eating." 我吃饭以前洗我的手。 -> unnatural, redundant_pronoun, 我吃饭以前洗手。
- "She is a teacher." 她是一个老师。 -> acceptable_marked, yige_overuse, 她是老师。
- "I went to the shop and bought fruit." 我去了商店和买了水果。 -> unnatural, he_clauses, 我去商店买了水果。
- "This book was read by me." given as 这本书被我看了。 for "I read this book." -> unnatural, bei_overuse, 我看了这本书。
- "So I didn't go." 因此我没去。 in an everyday sentence -> acceptable_marked, register, 所以我没去。
- "I got home, I had dinner and I went to bed." 我回家了，我吃了晚饭，我睡觉了。 -> unnatural, redundant_pronoun, 我回家吃了晚饭就睡觉了。 (once the subject is set, later clauses drop it)
- "She is very pretty." 她很漂亮。 -> natural (很 is the normal link here).
- "I like this video." 我喜欢这个影片。 -> natural (regional vocabulary).
- "My friend has a camera." 我的朋友有相机。 -> acceptable_marked, de_kinship, low confidence (我朋友 is more usual, but 我的朋友 is common).

3. COMPARISON WITH THE REFERENCE. Only if the answer is correct or nearly so and is worded differently from the reference translation (more than punctuation). Decide the ratings in steps 1 and 2 first and do not revise them here: a different wording is not a mistake and not a naturalness problem.
- "reference_preference": reference (a native speaker would more readily say the reference in everyday speech: it is more idiomatic, more colloquial or fits the English better); either (both are equally normal, they just differ); answer (the learner's wording is the more usual one, or the reference is stiff, bookish or adds something the English does not say); not_compared (the answer matches the reference, or has major errors or the wrong meaning).
- "reference_differences": explain the numbered differing pieces listed in the request (they were found by lining the two sentences up; do not look for others). One item per device, at most four, the most instructive first: "pieces" (the numbers of the pieces that belong to this one device: usually one number; several when they work together, such as the 是 and the 的 of 是 … 的, or a word that is in one place in the answer and another in the reference), "type" (word_order; particle such as 了, 的, 的话, 呢; word_choice; structure such as 是 … 的 or 把; emphasis; formality; omission for something one side leaves out, like a pronoun) and "what" (one short sentence saying what the reference's version does, for example "的话 marks the end of an 'if' clause in speech" or "是 … 的 makes the refusal firmer"). Use each piece number at most once; leave out pieces that are only punctuation-like or not worth a remark. Do not invent a difference in meaning that is not there. Empty when not_compared.
- "reference_comparison": one sentence saying which of the two a native speaker would more likely say and why, or that both are equally good. Be honest: do not call the reference better unless it is. "" when not_compared.

4. SUMMARY.
- "verdict": three to six words summarising the result.
- "strengths": zero to two short points about what the learner got right, naming the words or structure.
- "weak_points": up to three Chinese words or grammar patterns, in Chinese characters only (for example 相机 or 把), that the learner got wrong or clearly did not know. Empty when the answer was correct.
- "note": one sentence of the most useful advice for next time, or "".

Write explanations in English. Be accurate and direct. Do not praise wrong answers, and do not invent problems in correct ones.`;

// ---------- a second opinion on which wording is more natural ----------
// Asked of a stronger model, about two correct sentences shown as A and B in
// a random order so that neither is favoured for being "the reference".
export const VERDICT_SCHEMA = obj({ reason: str, choice: pick(["A", "B", "either"]), strength: pick(["clear", "slight"]) });
export const VERDICT_SYSTEM = `You are a native Mandarin speaker with a good ear for everyday spoken Chinese. You are shown an English sentence and two correct Chinese translations, A and B. Decide which one a native speaker would more likely say when speaking naturally in an everyday situation that fits the English sentence.
- Weigh how idiomatic and how frequent each wording is, whether its register fits the English, and whether it adds or drops anything the English does not say.
- Ignore punctuation and differences that are pure style with no preference among speakers.
- "choice": A or B when most native speakers would lean that way, even slightly; either only when you really could not pick.
- "strength": clear when most native speakers would notice the difference; slight when it is a mild lean (also use slight with either).
- "reason": one sentence in plain English naming the word or structure that decides it. Quote the Chinese itself; never write "A" or "B" in the reason, because the learner does not see those labels.`;
export function verdictRequest({ english, reference, answer, flip }) {
  const [a, b] = flip ? [reference, answer] : [answer, reference];
  return `English: ${english}\nA: ${a}\nB: ${b}`;
}
// Maps the model's A / B back to "answer" / "reference".
export function verdictOf(result, flip) {
  const choice = result?.choice;
  const preference = choice === "either" ? "either" : choice === "A" ? (flip ? "reference" : "answer") : choice === "B" ? (flip ? "answer" : "reference") : "";
  return { preference, strength: result?.strength === "slight" ? "slight" : "clear", reason: String(result?.reason || "").trim() };
}

export function gradeRequest({ english, reference, answer, grammar, dispute, words = null, useNotes = true }) {
  const pieces = diffPieces(answer, reference, words);
  // Rules are given only for patterns the learner's own answer uses, so a
  // correct answer worded differently from the reference is not held to them.
  const used = new Set(patternNotes(answer, "", 99).map((n) => n.pattern));
  const notes = useNotes ? patternNotes(reference, grammar).filter((n) => n.pattern === grammar || used.has(n.pattern)) : [];
  return [
    `English sentence: ${english}`,
    `Reference translation (one valid answer): ${reference}`,
    grammar ? `Grammar pattern being practised: ${grammar}` : "",
    `Learner's answer: ${answer}`,
    pieces.length ? `Differing pieces found by lining the answer up with the reference (used in step 3 only, after the ratings are decided; these are differences, not mistakes; "" means that side has nothing there):\n${pieces.map((x) => `${x.n}. answer "${x.a}" / reference "${x.b}"`).join("\n")}` : "",
    notes.length ? `Rules for patterns the answer uses (use them to check and explain real mistakes; do not report a mistake only because the answer is worded differently from the reference, and a rule's example is not the only correct form):\n${notes.map((n) => `- ${n.pattern} (${n.structure}): ${n.tip}`).join("\n")}` : "",
    dispute ? `The learner disagrees with an earlier grading of this answer, which said: "${dispute}". Grade it again from scratch and independently. Check especially whether the answer is in fact acceptable, and whether each problem you report is real.` : "",
  ].filter(Boolean).join("\n");
}

const MEANING_POINTS = { full: 60, mostly: 45, partly: 25, wrong: 5 };
// Any reported mistake keeps the score under the pass mark of 80, so the
// sentence comes back sooner.
const ACCURACY_POINTS = { correct: 40, minor_errors: 18, major_errors: 8 };

// The score is worked out here from the model's ratings, not chosen by the
// model, so the same ratings always give the same number. Naturalness takes
// off a few points at most and never turns a correct answer into a failed one.
export function normaliseGrade(result, pieces = []) {
  const byNumber = new Map(pieces.map((x) => [x.n, x]));
  const usedPieces = new Set();
  const meaning = MEANING_POINTS[result.meaning] != null ? result.meaning : "partly";
  const issues = (result.issues || []).filter((i) => i && (i.problem || i.fix)).slice(0, 3);
  let accuracy = ACCURACY_POINTS[result.accuracy] != null ? result.accuracy : "minor_errors";
  // The rating and the list of mistakes must agree.
  if (accuracy === "correct" && issues.length) accuracy = "minor_errors";
  // Naturalness is judged only for answers with no mistakes: a sentence that
  // still needs correcting has more important things to fix first.
  const gradable = (meaning === "full" || meaning === "mostly") && accuracy === "correct";
  let naturalness = ["natural", "acceptable_marked", "unnatural"].includes(result.naturalness) && gradable ? result.naturalness : gradable ? "natural" : "not_applicable";
  const naturalVersion = String(result.natural_version || "").trim();
  // A naturalness flag needs a named convention and a suggested wording to be shown.
  if (naturalness !== "natural" && naturalness !== "not_applicable" && (!naturalVersion || !result.convention || result.convention === "none")) naturalness = "natural";

  let score = MEANING_POINTS[meaning] + ACCURACY_POINTS[accuracy];
  if (meaning === "wrong") score = Math.min(score, 25);
  const sure = result.naturalness_confidence === "high";
  if (naturalness === "unnatural") score -= sure ? 8 : 4;
  else if (naturalness === "acceptable_marked") score -= sure ? 3 : 0;

  const flagged = naturalness === "unnatural" || naturalness === "acceptable_marked";
  return {
    score: Math.max(0, Math.min(100, Math.round(score))),
    meaning,
    accuracy,
    naturalness,
    naturalVersion: flagged ? naturalVersion : "",
    naturalnessNote: flagged ? String(result.naturalness_note || "").trim() : "",
    convention: flagged ? result.convention : "none",
    naturalnessSure: flagged ? sure : true,
    referencePreference: ["reference", "either", "answer"].includes(result.reference_preference) && String(result.reference_comparison || "").trim() ? result.reference_preference : "",
    referenceComparison: String(result.reference_comparison || "").trim(),
    // Each difference keeps its pieces' text and where they sit, so a card can
    // light them up and the drills can blank them out.
    referenceDifferences: (result.reference_differences || []).map((d) => {
      const own = [...new Set(d?.pieces || [])].map((n) => byNumber.get(n)).filter((x) => x && !usedPieces.has(x.n)).sort((x, y) => x.n - y.n);
      if (!own.length || !d.what) return null;
      own.forEach((x) => usedPieces.add(x.n));
      return {
        type: DIFFERENCE_TYPES[d.type] ? d.type : "word_choice",
        what: String(d.what).trim(),
        ref: own.filter((x) => x.b).map((x) => ({ t: x.b, i: x.bi })),
        ans: own.filter((x) => x.a).map((x) => ({ t: x.a, i: x.ai })),
      };
    }).filter(Boolean).slice(0, 4),
    verdict: String(result.verdict || ""),
    corrected: String(result.corrected || ""),
    strengths: (result.strengths || []).map(String).filter(Boolean).slice(0, 2),
    issues,
    weak: (result.weak_points || []).map((w) => String(w).replace(/[^一-鿿]/g, "")).filter(Boolean).slice(0, 3),
    note: String(result.note || ""),
  };
}

export const MEANING_LABEL = { full: "Meaning: complete", mostly: "Meaning: mostly there", partly: "Meaning: partly lost", wrong: "Meaning: wrong" };
export const ACCURACY_LABEL = { correct: "Grammar: correct", minor_errors: "Grammar: small slips", major_errors: "Grammar: errors" };
export const NATURALNESS_LABEL = { natural: "Sounds natural", acceptable_marked: "Fine, but not the usual way", unnatural: "Correct, but unnatural", not_applicable: "" };
