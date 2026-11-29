# Juzi 句子

Chinese sentence practice: read an English sentence, write it in simplified Chinese, and get it graded and explained by an AI model (OpenAI's GPT models or Claude, using your own API key). Sentences come from a stored bank of about 16,000 and are chosen to fit the characters and words you already know, taken from a Hanly progress export.

It is a static web app with no server. It can be installed on an iPad from Safari (Share → Add to Home Screen) or used in any desktop browser.

## How it works

The app has three places: **Today**, **Progress** and **Settings**. During a session the navigation is hidden. It follows the device's light or dark setting, or the one chosen in Settings.

- **First-run set-up** – three short steps: what you already know (an HSK level and/or a Hanly file), the AI model and key, and how much new material you want.
- **Today** – what the session holds (reviews and new sentences), one Start button, the week so far, up to two areas worth a focused session, and the words and wordings that are coming back. "Adjust" opens the session's choices: theme (about 35), grammar pattern, number of sentences, and one "how hard" control that sets the largest share of new characters and words. The separate limits and the HSK cap are in Settings. No AI is used to choose sentences.
- **Practice** – the English sentence and one input. A Hint button gives help in steps: the number of words and the grammar pattern, one key word, the first word, then the pinyin. Using a hint lowers the suggested rating. Return checks the answer.
- **Grading** – the model makes three separate judgements: whether the meaning came across, whether the Chinese is correct, and, for answers with no mistakes, whether it is how a native speaker would say it. The score is worked out in code from those ratings (`js/grading.js`) and is used for scheduling and progress; the screen shows a verdict in a word (Correct, Nearly, Not yet). `tools/grader-eval/` holds a test set for the grader.
- **Feedback** – the verdict, your answer lined up above the corrected sentence or the reference with the differing parts marked, and one sentence saying what matters most. Three sections open on tap:
  - **Why** – one card per mistake or difference (its type, the two wordings, the reason; tapping a card lights up its piece), which wording a native speaker would more likely use, what worked, and a tip. The app finds the differing pieces itself and the grader only explains them. Which of two correct wordings is more natural is asked separately, by default of the provider's strongest model, with the two sentences shown blind.
  - **Words** – the reference with pinyin, each word's meaning on tap, Listen and Slower, "I know this", the grammar the sentence uses, and the sentence's source.
  - **More** – three drills (fill the gaps, rebuild it, write it again), a box for questions about the sentence, "I disagree with this grade" (grades once more and keeps both verdicts) and "The reference sounds better to me".
  Before the feedback, when an answer needed a correction, you can first tap what changed (can be turned off).
- **Rating and review** – four buttons, Forgot, Hard, Recalled, Easy, each showing when the sentence would come back; the app suggests one and Return accepts it. Scheduling uses FSRS-6 with its default parameters and a 90% recall target (`js/fsrs.js`). Forgot brings a sentence back in the same session. At most 40 reviews are given per day, and well-established sentences are sometimes reviewed through a different sentence with the same words.
- **Coming back** – words you got wrong, and short pieces the reference used and you did not (的话, 没空), are tracked; one sentence containing each pending piece (up to two) is put into each later session until you use it yourself or a month passes. A grammar pattern that has been going badly also comes back in a few different sentences, and neighbouring sentences practise different patterns.
- **Session end** – how many were recalled, what the session showed against the last month (only when there is something true to say), sentences missed last time and recalled now, the week's goal, and a button to retry the missed ones.
- **Progress** – Overview: recall on reviews, sentences in review, characters known, the share recalled by week, and the weakest and strongest themes and patterns; two sections open for every theme, pattern, HSK level and mistake type, the reviews due over the next seven days and a calendar of days practised. Sentences: every answer with its feedback, with filters for missed, due this week and disputed.
- **Settings** – Practice (session length, weekly goal, limits on new material, appearance), What you know (starting level, Hanly import and its cut-off, HSK version), AI grading (model, key, who judges naturalness), Account and sync, Your data (backup, restore, delete) and About.

## Accounts and sync (optional)

With a Supabase project connected (see [`docs/ACCOUNTS.md`](docs/ACCOUNTS.md)), people can sign in with Google or a link sent by email, and their progress syncs across devices. Without it, or without signing in, everything stays on the device.

## Data and privacy

- Everything is stored in the browser's local storage on the device. Unless accounts are set up and you sign in, nothing is synced; use *Download backup* / *Restore* to move data between devices.
- API keys are stored on the device, are sent only to their own provider (`api.anthropic.com` or `api.openai.com`), and are left out of backups.
- The Hanly file is read on the device. Only the sentence being graded, your answer and your follow-up questions are sent to the selected provider.

## Running it

No build step. Serve the folder over HTTP:

```
npm run serve   # http://localhost:8080
```

To publish, enable GitHub Pages for the repository (deploy from a branch, root folder).

`vendor/anthropic-sdk.js` is the official `@anthropic-ai/sdk` bundled for the browser; rebuild it with `npm install && npm run vendor`.

## Sentence bank

`data/bank.json` holds the sentences, built by `tools/build_bank.py` (see `tools/README.md`) from HSK Sentences Audio, the Chinese Grammar Wiki, Tatoeba and sentences written for this app. Licences are listed in `data/BANK-LICENCES.md`; because Chinese Grammar Wiki content is included, the bank is for non-commercial use only.

Writing sentences with AI is switched off (`AI_SENTENCES` in `js/session.js`); the code is kept so it can be turned back on.

## Credits

HSK character levels in `data/hsk.js` are derived from the word lists in [complete-hsk-vocabulary](https://github.com/drkameleon/complete-hsk-vocabulary) by Yanis Zafirópulos (MIT licence).
