I am building Handoff, a small web app, in 48 hours with Claude Code, GitHub and Vercel. I am not a designer. Keep the first version small and make the core flow work before anything else.

What it is: a commitment ledger for anyone who runs recurring team meetings. The user pastes meeting notes or a transcript, the app extracts commitments with an owner, due date, priority and a confidence score, and adds them to a persistent ledger that stays until each item is closed. Low-confidence items are flagged "needs confirmation".

Stack: plain HTML, CSS and JavaScript front end, mobile first. Vercel serverless functions in /api for all model calls. Anthropic API with model claude-sonnet-5-6, using structured JSON output. API key read from process.env.ANTHROPIC_API_KEY only; never in client code. Ledger stored in browser localStorage. No login. Project layout: index.html, styles.css, app.js, api/extract.js, api/eval.js, eval/cases.json, README.md.

Screens, in order:
1. Capture screen. A textarea for pasted notes or a transcript, a file input that accepts .txt and .md and loads the text into the textarea, a meeting title field, and one primary button "Extract commitments". Show a loading state while the model runs.
2. Review screen. The extracted commitments as cards: text, owner, due date, priority, confidence as a percentage. Items with confidence under 70 are marked "needs confirmation" and shown first. Each card has Confirm, Edit and Dismiss. A button "Add to ledger" saves the confirmed items.
3. Ledger screen. All commitments across meetings, grouped by status: overdue, open, done. Each row shows text, owner, due date, meeting title, and age in days. Filters for owner and status. A checkbox marks an item done. A button copies the open items as plain text.
4. Stats screen. For each extraction run: model, input tokens, output tokens, estimated cost in USD, latency in ms. A button "Run eval" that calls /api/eval, runs the extractor on eval/cases.json, compares with the expected commitments, and shows precision, recall and F1.

The AI step (api/extract.js): before calling the model, strip obvious personal data from the notes: emails, phone numbers, and anything that looks like a card number, replaced with placeholders. Send the notes with a system prompt that asks for commitments only, not discussion, and returns a JSON array of objects with fields text, owner, due_date (ISO date or null), priority (high, medium, low), confidence (0 to 100), and source_quote (the sentence it came from). Resolve relative dates like "next Friday" using the meeting date passed from the client. Validate the JSON on the server and return a clean error if it fails. Return usage (input and output tokens) and latency with the result.

Eval (eval/cases.json): include 15 short sample meeting notes with their expected commitments, written as realistic team meeting notes with a mix of clear commitments, vague ones and pure discussion. Matching rule: a predicted commitment matches an expected one if the owner matches and the text overlap is high.

Data to save in localStorage: meetings (id, title, date, created_at), commitments (id, meeting_id, text, owner, due_date, priority, confidence, status, created_at, done_at), runs (id, meeting_id, model, input_tokens, output_tokens, cost_usd, latency_ms, created_at).

Design: light background, one accent colour, system font, generous spacing, cards with soft borders, one primary button per screen, a simple top navigation with four tabs. Works on a phone screen width first. No marketing sections, no illustrations.

README: how to run locally, how to deploy to Vercel, the architecture in a short paragraph, why Sonnet, cost per extraction, latency, eval results, known limitations and what I would change at scale.

Order of work: capture plus extract plus review first, deployed to Vercel. Then the ledger. Then stats and eval. Then the design pass. Ask me before adding anything not listed here.
