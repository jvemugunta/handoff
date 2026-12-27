# Handoff

A commitment ledger for people who run recurring team meetings.

**Live app:** https://handoff-eight-lovat.vercel.app

Paste meeting notes or a transcript. Handoff pulls out who committed to what, by when, and keeps each item in a ledger until it is closed. Only a person can confirm a commitment, and every confirmed one has an owner and either a due date or a deliberate "no due date". Until then it is flagged as needing attention.

When later notes mention work that is already in the ledger, Handoff recognizes it and suggests an update: a new deadline, a new owner, a completion or a blocker. A person approves each change, and the commitment keeps its full history.

## The four screens

1. **Capture**: try a sample meeting or the three-meeting demo, paste notes, or upload a `.txt` or `.md` file, then extract.
2. **Review**: confirm, edit or dismiss each commitment. Anything missing an owner or due date, or under 70% confidence, comes first and must be resolved before it can be confirmed. If nobody agreed a date, tick **No due date** instead of inventing one. Each card shows the sentence it came from. If the notes repeat or update something in the ledger, **Cross-meeting insights** appears first, with old and new values side by side.
3. **Commitment Ledger**: a dashboard of every commitment across meetings. Four cards count open, overdue, needs attention and completed, and filter the list when selected. Below them are the completion rate, what is due soon and the oldest open item. Search, filter and sort the list, open an item to see its source sentence, its history across meetings and what a person corrected, or copy a follow-up summary for email or chat.
4. **AI Performance**: how good, how fast and how costly the AI is, and how often people correct it. **Overview** shows the published benchmark and your own usage, **Evaluations** shows scores case by case, and **Run History** lists every AI request with its measured steps.

## See commitments evolve: the Cross-Meeting Demo

1. On Capture, choose **Cross-Meeting Demo** and press **Extract commitments**.
2. Confirm the four commitments and press **Add to ledger**.
3. Press **Load next meeting**, extract, and approve the suggestions: a deadline extension, a new owner and a blocker.
4. Load the third meeting and do the same: a second extension, a repeat, a completion and one new commitment.
5. Open the ledger and select **Deadline extended twice** to see that commitment's history.

You should end with five commitments. Every result comes from the live model, about 5 cents for the whole demo. Demo items have a **Demo** label, are only compared with each other, and **Reset demo** removes only them.

## Try it in two minutes

The quickest way is to choose a sample meeting on the Capture screen and press **Extract commitments**. The samples only fill in the form. The results come from the live model.

To see a date conflict caught, paste this into Capture, with the meeting date set to 8 December 2026:

```
Pieter: The fire alarm test is booked for Thursday the 11th, I'll walk the engineer round.
Maya: OK. I'll email all staff about it tomorrow so nobody panics.
Pieter: Lift is working again by the way.
```

You should get two commitments. Pieter's should be flagged, because 11 December 2026 is a Friday, not a Thursday. The remark about the lift should be left out.

## Architecture

The front end is plain HTML, CSS and JavaScript with no build step and no dependencies. The browser sends the notes and meeting date to a Vercel serverless function, `api/extract.js`. That function removes obvious personal data, calls the Anthropic API with a JSON schema, checks the answer, and returns the commitments with token usage, cost and latency. Reviewed commitments are saved in the browser's localStorage. There is no database and no login. The API key exists only on the server.

```
Browser (app.js)                    Vercel (api/)                  Anthropic API
notes + meeting date  ──────────▶   remove personal data
                                    prompt + JSON schema  ──────▶  claude-sonnet-5-6
review cards          ◀──────────   validate              ◀──────  JSON
confirmed items ──▶ localStorage
```

### How cross-meeting matching works

1. **Shortlist, in the browser.** `findCandidates` scores every ledger commitment by how many of its meaningful words appear in the new notes. Similar verbs count as equal but carry little weight. Different quarters, versions, environments or dates count against a match. The best 10 at most go forward. If there are none, no second call is made.
2. **Compare, one AI call.** `api/reconcile.js` sends the masked notes, the new commitments and the shortlist. The model never sees ledger IDs or meeting titles.
3. **Check, on the server.** Answers that point to a commitment we didn't send, or quote words that aren't in the notes, are dropped. The label is worked out from the actual changes, not taken from the model.
4. **Approve, by a person.** The change and its history event are saved together. Approving twice adds nothing. If the commitment changed in the meantime, the latest values are shown first.

If the comparison fails, the extraction is kept, and closely worded matches are offered with a clear label. The thresholds are in `MATCHING` at the top of `commitment-intelligence.js`.

This is a second call, not part of the extraction prompt, so extraction and its eval results are unaffected.

### Where to look in the code

| File | What it does |
|---|---|
| `api/extract.js` | The AI step: `redact`, `SYSTEM_PROMPT`, `OUTPUT_SCHEMA`, `callModel`, `validateCommitments` |
| `api/eval.js` | Runs the extractor on a test set and scores the results |
| `eval/cases.json`, `eval/challenge-cases.json` | The 15 baseline and 25 challenge meetings, with the commitments we expect |
| `eval/benchmark-results.json` | The published benchmark: real results, written only by the script below |
| `scripts/publish-benchmark.js` | Runs the evals and saves the published benchmark |
| `lib/` | Server code shared by the functions: scoring, prices and running evals. It is outside `api/` because every file there becomes a public address |
| `metrics.js` | All the arithmetic behind AI Performance, with no page code |
| `performance.js` | The AI Performance screen |
| `commitment-intelligence.js` | Shortlisting, applying approved changes, history and the cross-meeting metrics |
| `api/reconcile.js` | The cross-meeting AI call and the checks on its answer |
| `api/reconcile-eval.js`, `eval/reconciliation-cases.json` | The matching eval and its 18 cases |
| `tests/` | Free offline tests: `node --test tests/*.test.js` |
| `validation.js` | The rules a commitment must meet, used by the badges, buttons, edit form and ledger save |
| `samples.js` | The three sample meetings and the notes for the demo |
| `ledger-logic.js` | Ledger status, age, metrics, filters, sorting and the follow-up summary text |
| `app.js` | All other browser code, in order: storage, feedback, navigation, capture, samples, demo, review, cross-meeting suggestions, ledger |
| `index.html`, `styles.css` | The four screens and their styling, designed for phones first |

### Design decisions

- **A person confirms everything.** Missing owners and dates must be filled in, and items under 70% confidence need an explicit acknowledgement. The rules are checked again when saving to the ledger, not only by disabling buttons.
- **Every commitment has exactly one status,** checked in this order: completed, needs attention, overdue, open. It is worked out from today's date each time and never stored, so it can't go stale. Items due today are not overdue.
- **Dashboard numbers are plain arithmetic.** Every number covers the same items, including flagged ones still in review, so the four cards add up to the list total and the completion rate is measured against that same total. No AI calls are involved.
- **One spelling per owner.** "chloe" and "Chloe" are shown and filtered as one person. This happens when the ledger is read, so saved records are not changed.
- **The AI's original answer is kept.** Each ledger item stores what the model said beside the corrected version, so corrections can be measured.
- **Personal data is removed before the model call.** Emails, phone numbers and card numbers become `[EMAIL]`, `[PHONE]` and `[CARD]`.
- **The model gets a small calendar.** The prompt includes the meeting date and the 14 days after it, so "next Friday" is looked up rather than calculated.
- **Output is checked twice.** The API is given a JSON schema, then the server validates every field, including that dates are real. Bad output gives a clear error, not a broken card.

### Saved data

Kept in localStorage and linked by ID:

- `handoff.meetings`: id, title, date, created_at, and a short fingerprint that recognizes the same notes without storing them
- `handoff.commitments`: id, meeting_id, text, owner, due_date, priority, confidence, status, created_at, done_at. Newer items also have the AI's original values (original_text, original_owner, original_due_date, original_priority, original_confidence), human_verified, human_edited, confirmed_at, validation_issues, history (one event per change, with old and new values, meeting and quote), blocker and reported_done_on. Extension and ownership counts are worked out from history. Items saved before history existed say so.
- `handoff.runs`: one record per AI request, including failed ones: id, meeting_id, model, input_tokens, output_tokens, cost_usd, latency_ms, created_at, type, status, error code, attempt, prompt version, step timings, counts, and a correlation ID shared by the requests for one meeting. Never notes, quotes or masked values. The latest 500 are kept
- `handoff.evals`: the scores of evals run in this browser, without the cases. The latest 100 are kept
- `handoff.draft`: the review in progress, including source sentences but not the full notes. Unresolved items in it also appear in the ledger as Needs Attention
- `handoff.reviews`: one record per extracted commitment, without its text: confidence, why it needed review, which fields changed and the decision
- `handoff.matches`: one record per cross-meeting suggestion and what the person decided
- `handoff.demo`: which demo meeting is next

## Run it locally

You need Node.js, a free Vercel account and an Anthropic API key.

1. Create a file called `.env` in the project folder. Git ignores it.
   ```
   ANTHROPIC_API_KEY=your-key
   EXTRACT_ENABLED=true
   EVAL_ENABLED=true
   ```
2. Start the local server and accept the defaults when it asks to link a project.
   ```
   npx vercel dev
   ```
3. Open http://localhost:3000.

Opening `index.html` directly won't work, because extraction needs the server functions.

## Deploy to Vercel

```
npx vercel env add ANTHROPIC_API_KEY --environment production --type secret
npx vercel --prod
```

Paste the key when asked. Extraction starts switched off, so also follow the next section. To publish on every push to `main`, connect the GitHub repository with `npx vercel git connect`.

### Switch the AI features on or off

Both features that cost money are off unless the server has their setting at exactly `true`:

| Setting | Controls | When it is off |
|---|---|---|
| `EXTRACT_ENABLED` | Extract commitments, about 1.4 cents for a full standup, and the cross-meeting comparison, about 1.3 cents when there is something to compare | Capture shows a notice, and `/api/extract` and `/api/reconcile` refuse. The ledger still works. |
| `EVAL_ENABLED` | All evals, about 8, 12 and 14 cents a run | AI Performance hides the run buttons but still shows the published benchmark, and `/api/eval` and `/api/reconcile-eval` refuse |

To switch them on for the live site:

```
npx vercel env add EXTRACT_ENABLED --environment production --type config --value true
npx vercel env add EVAL_ENABLED --environment production --type config --value true
npx vercel --prod
```

To change one later, run its command again with the new value (`false` for off) and `--force`, then deploy again.

For a public site, publish a benchmark and leave `EVAL_ENABLED` at `false`. Visitors still see real results, and nobody can spend your credit on evals.

There is no login, so anyone with the link can use whatever is switched on, on your API credit. Set a spend limit in the Anthropic console before sharing it.

## Why Claude Sonnet 5.6

Extraction needs judgement: telling a promise from a passing idea, noticing when a task changes hands, and spotting dates that don't add up. Sonnet is the middle option, stronger than the small Haiku model and cheaper than Opus. It runs at low effort to keep responses quick. I have not yet compared it with Haiku on this eval, and that is the first cost saving I would test.

## Cost and latency

Measured on 26 December 2026 at $2 per million input tokens and $10 per million output tokens.

| Notes | Cost per extraction | Latency |
|---|---|---|
| Short sample meetings (average of the 15 eval cases) | about $0.006 | about 1.9 s |
| A full standup transcript with 7 commitments | about $0.014 | about 6 s |
| Cross-meeting comparison (6 live demo calls) | about $0.013 more | about 4.2 s more |

## Eval results

**The most useful result is the miss.** On cross-meeting matching, the hardest of the three tests, recall is **91.7%**: the AI found 11 of 12 expected matches. It missed "Either Lena or Victor will pick up the launch checklist". That handover is undecided, and we wanted it flagged for a person, but the model left it out. So an ambiguous change of owner can slip past without a suggestion.

One run of each set on 26 December 2026, the same results the app shows as its published benchmark:

| Set | Cases | Precision | Recall | F1 | Cost |
|---|---|---|---|---|---|
| Cross-meeting matching | 18 (12 expected matches) | 100% | **91.7%** | 95.7% | $0.140 |
| Challenge: changed minds, missing names, noise, trick instructions | 25 (40 expected) | 100% | 100% | 100% | $0.116 |
| Baseline: short, clean meetings | 15 (27 expected commitments) | 100% | 100% | 100% | $0.083 |

Details checked separately, over the commitments found:

| Field | Baseline | Challenge |
|---|---|---|
| Owner | 25 of 25 | 38 of 38 |
| Due date | 23 of 24 | 37 of 37 |
| Priority | Not measured | 3 of 3 |
| Missing owner left empty | 2 of 2 | 2 of 2 |
| Missing date left empty | 3 of 3 | 3 of 3 |
| Source quote is word for word in the notes | 27 of 27 | 40 of 40 |

**The other mistake.** For "before the board visit on 10 December" the model answered 9 December and we expected the 10th.

**How to read this.** These are not accuracy figures for the whole app. The sets are small, made up, and written for this project, and a perfect score mostly means that they are still too easy. Real transcripts are longer and messier. Answers also vary a little between runs. Five challenge cases are a holdout, never used to adjust the prompt, and the prompt was not changed after seeing any challenge result.

### How scoring works

- **A correct commitment** has the right owner and similar wording: a Dice score of at least 0.5 on the meaningful words. Each prediction can count only once, so duplicates are errors.
- **Precision** = correct ÷ (correct + unexpected). **Recall** = correct ÷ (correct + missed). **F1** = 2 × precision × recall ÷ (precision + recall). Totals are added up over all cases first.
- **Field accuracy** pairs commitments by wording alone, so a wrong owner counts as wrong instead of dropping out.
- **A cross-meeting match** is correct when it points to the expected commitment. For blockers only the presence is scored, not the wording.
- **Runs are compared only** when the cases and scoring rules are identical. Changes of model or prompt are pointed out. A run where some cases failed is labelled partial and never replaces a complete one.
- **Targets** (90% for precision, recall and F1, 85% for due dates) are goals set for this project, not an industry standard.

### Publish a new benchmark

This makes paid requests, about 34 cents for all three sets. It ignores incomplete runs, so the file holds only real, complete results.

```
node --env-file=.env scripts/publish-benchmark.js
```

Add `baseline`, `challenge` or `matching` to run just one. Then commit `eval/benchmark-results.json` and deploy.

### Operational numbers

- **They cover one browser,** because there is no database. They are not system-wide usage or uptime.
- **Cost per meeting** includes the cross-meeting comparison and retries. Evals are counted separately. Failed requests report no usage, so their cost is shown as unknown, never as zero.
- **Human correction rate** is edited items divided by confirmed items. Filling in a detail that the notes left out counts too, so it is not an error rate.
- **Percentiles** use the nearest-rank method. P95 appears from 20 runs and P99 from 100.
- **Failures, masking counts and full timings** are recorded from this version on. Older runs are kept and labelled.
- **The exported report** is a JSON file made in the browser. It holds totals only and is not sent anywhere.

## Known limitations

- The ledger lives in one browser. It does not sync between devices or people, and clearing browser data deletes it.
- Only one meeting can be under review at a time. A new extraction replaces unfinished items, after asking.
- Commitments with no due date never become overdue, so nothing reminds you about them.
- Owners are matched by spelling only: "Priya" and "Priya Shah" are listed as two people.
- Cross-meeting suggestions can miss an update, especially if a sentence only says "it's done" without naming the work, or uses completely different words.
- An approved suggestion has no one-click undo. Edit or reopen the commitment in the ledger instead.
- History starts with commitments added from this version on.
- Personal data removal uses patterns. It covers emails, phone numbers and card numbers, not names or addresses, and unusual formats can slip through.
- Notes are limited to 100,000 characters.
- There is no login or rate limit on the API functions. A server refuses a second eval while one is running, but that covers only one server instance and is not real protection.
- Priority accuracy rests on three labelled cases, because most notes don't state a priority.

## What I would change at scale

- **Accounts and a database:** Postgres with logins and shared team workspaces. The saved lists would become tables.
- **Abuse protection:** rate limits per user, and an admin login instead of server settings for the switches.
- **A tougher eval:** real transcripts used with permission, more cases labelled by someone other than the author, and a run on every prompt change.
- **Shared monitoring:** usage records on the server, so that numbers cover all users.
- **Model choice by data:** compare Haiku and Sonnet on that eval, and use the cheaper one wherever quality holds.
- **Long transcripts:** split them into sections and merge duplicates.
- **Better shortlisting:** word matching suits a small ledger. With thousands of commitments I would add search by meaning.
