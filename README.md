# Handoff

A commitment ledger for people who run recurring team meetings.

Paste meeting notes or a transcript. Handoff pulls out who committed to what, by when, and keeps each item in a ledger until it is closed. Nothing reaches the ledger until a person confirms it, and every confirmed commitment has an owner and a due date.

## The four screens

1. **Capture**: try one of three sample meetings, paste notes, or upload a `.txt` or `.md` file, then extract.
2. **Review**: confirm, edit or dismiss each commitment. Anything missing an owner or due date, or under 70% confidence, comes first and must be resolved before it can be confirmed. Each card shows the sentence it came from.
3. **Commitment Ledger**: a dashboard of every commitment across meetings. Four cards count open, overdue, needs attention and completed, and filter the list when selected. Below them are the completion rate, what is due soon and the oldest open item. Search, filter and sort the list, open an item to see its source sentence and what a person corrected, or copy a follow-up summary for email or chat.
4. **AI Performance**: tokens, cost and latency for each extraction, plus an accuracy eval you can run yourself, with a meeting-by-meeting comparison of expected and extracted commitments.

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

### Where to look in the code

| File | What it does |
|---|---|
| `api/extract.js` | The AI step: `redact`, `SYSTEM_PROMPT`, `OUTPUT_SCHEMA`, `callModel`, `validateCommitments` |
| `api/eval.js` | Runs the extractor on the sample meetings and scores the results |
| `eval/cases.json` | 15 sample meetings with the commitments we expect from each |
| `validation.js` | The rules a commitment must meet, used by the badges, buttons, edit form and ledger save |
| `samples.js` | The three sample meetings |
| `ledger-logic.js` | Ledger status, age, metrics, filters, sorting and the follow-up summary text |
| `app.js` | All other browser code, in order: storage, feedback, navigation, capture, samples, review, ledger, stats |
| `index.html`, `styles.css` | The four screens and their styling, designed for phones first |

### Design decisions

- **A person confirms everything.** Missing owners and dates must be filled in, and items under 70% confidence need an explicit acknowledgement. The rules are checked again when saving to the ledger, not only by disabling buttons.
- **Every commitment has exactly one status,** checked in this order: completed, needs attention, overdue, open. It is worked out from today's date each time and never stored, so it can't go stale. Items due today are not overdue.
- **Dashboard numbers are plain arithmetic.** Completion rate is completed items divided by all ledger items, leaving out drafts still in review. No AI calls are involved.
- **The AI's original answer is kept.** Each ledger item stores what the model said beside the corrected version, so corrections can be measured.
- **Personal data is removed before the model call.** Emails, phone numbers and card numbers become `[EMAIL]`, `[PHONE]` and `[CARD]`.
- **The model gets a small calendar.** The prompt includes the meeting date and the 14 days after it, so "next Friday" is looked up rather than calculated.
- **Output is checked twice.** The API is given a JSON schema, then the server validates every field, including that dates are real. Bad output gives a clear error, not a broken card.

### Saved data

Kept in localStorage and linked by ID:

- `handoff.meetings`: id, title, date, created_at
- `handoff.commitments`: id, meeting_id, text, owner, due_date, priority, confidence, status, created_at, done_at. Newer items also have the AI's original values (original_text, original_owner, original_due_date, original_priority, original_confidence), human_verified, human_edited, confirmed_at and validation_issues.
- `handoff.runs`: id, meeting_id, model, input_tokens, output_tokens, cost_usd, latency_ms, created_at
- `handoff.draft`: the review in progress, including source sentences but not the full notes. Unresolved items in it also appear in the ledger as Needs Attention
- `handoff.reviews`: one record per extracted commitment, without its text, used for Human Review Insights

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
| `EXTRACT_ENABLED` | Extract commitments, about 1.4 cents for a full standup | Capture shows a notice and `/api/extract` refuses. The ledger still works. |
| `EVAL_ENABLED` | Run eval, about 8 cents each | AI Performance hides it and `/api/eval` refuses |

To switch them on for the live site:

```
npx vercel env add EXTRACT_ENABLED --environment production --type config --value true
npx vercel env add EVAL_ENABLED --environment production --type config --value true
npx vercel --prod
```

To change one later, run its command again with the new value (`false` for off) and `--force`, then deploy again.

There is no login, so anyone with the link can use whatever is switched on, on your API credit. Set a spend limit in the Anthropic console before sharing it.

## Why Claude Sonnet 5.6

Extraction needs judgement: telling a promise from a passing idea, noticing when a task changes hands, and spotting dates that don't add up. Sonnet is the middle option, stronger than the small Haiku model and cheaper than Opus. It runs at low effort to keep responses quick. I have not yet compared it with Haiku on this eval, and that is the first cost saving I would test.

## Cost and latency

Measured on 26 December 2026 at $2 per million input tokens and $10 per million output tokens.

| Notes | Cost per extraction | Latency |
|---|---|---|
| Short sample meetings (average of the 15 eval cases) | about $0.006 | about 1.9 s |
| A full standup transcript with 7 commitments | about $0.014 | about 6 s |

## Eval results

Three full runs on the 15 sample meetings, which contain 27 expected commitments:

| Measure | Result |
|---|---|
| Precision | 100% |
| Recall | 100% |
| F1 | 100% |
| Due dates correct (checked separately) | 25 to 26 of 27 |
| Cost of one full eval | about $0.084 |

**How matching works.** A predicted commitment matches an expected one when the owner is the same and the texts share enough content words (a Dice score of at least 0.5). Each prediction can match only once, so duplicates count as errors.

**How to read this.** The sample is small, and the meetings are short, clean and written for this project alongside the prompt. The result shows that the core behaviour works. It does not predict accuracy on long, messy transcripts. The score also ignores due dates, priority and confidence, which is why dates are reported separately.

## Known limitations

- The ledger lives in one browser. It does not sync between devices or people, and clearing browser data deletes it.
- Only one meeting can be under review at a time. A new extraction replaces unfinished items, after asking.
- Every new commitment needs a due date, so open-ended work has to be given one or dismissed.
- Extracting the same notes twice creates duplicates.
- Personal data removal uses patterns. It covers emails, phone numbers and card numbers, not names or addresses, and unusual formats can slip through.
- Notes are limited to 100,000 characters.
- There is no login or rate limit on the API functions.

## What I would change at scale

- **Accounts and a database:** Postgres with logins and shared team workspaces. The three saved lists would become three tables.
- **Abuse protection:** rate limits per user, and an admin login instead of server settings for the switches.
- **A tougher eval:** real transcripts used with permission, scoring for due dates, and a run on every prompt change.
- **Model choice by data:** compare Haiku and Sonnet on that eval, and use the cheaper one wherever quality holds.
- **Long transcripts:** split them into sections and merge duplicates.
- **Fewer repeats:** detect when a commitment is already in the ledger, and update it.
