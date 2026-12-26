# **Handoff plan**

AI Orchestrator 48-Hour Hackathon. Product: Meeting Notes to Tasks App. Builder: Jagadish Vemugunta.

## **Plan template**

| Product | Meeting Notes to Tasks App, named Handoff: a commitment ledger for teams |
| :---- | :---- |
| **Who it is for** | Anyone who runs recurring team meetings and is on the hook for the follow-ups: managers, project leads, founders, consultants and chiefs of staff |
| **Their problem, in one line** | Decisions made in meetings become commitments nobody owns, so they resurface weeks later as surprises |
| **3 supporting points** | 1\. How often: 3 to 6 team meetings a week, each producing 5 to 15 action items 2\. What it costs them: unowned commitments slip, teams duplicate work, and the team spends the next meeting re-deciding what was already decided 3\. What they do today: the meeting owner rewrites notes into tickets or a doc by hand, usually a day late, or not at all. Copilot and Zoom recaps cover one meeting on one platform and keep no record across meetings |
| **The one thing it must do** | Turn raw meeting notes into owned, dated commitments that stay tracked until closed |
| **1 core feature** | Paste notes from any source. AI extracts commitments with owner, due date, priority and a confidence score, and adds them to a persistent ledger. Low-confidence items are flagged "needs confirmation" before they count |
| **2 small features** | 1\. Ledger view with status (open, confirmed, done), ageing and an overdue filter 2\. Run-stats panel showing tokens, cost and latency per extraction, plus accuracy against a built-in eval set |
| **Where AI does the work** | Separates decisions and commitments from discussion, infers owners and dates from context, scores its own confidence, and strips personal data before anything is sent to the model |

## **Similar products (screenshots)**

Full-page captures of three comparable products, used for the design critique and build prompt:

* Otter.ai

![otter](reference/otter.png)

* [Fireflies.ai](http://Fireflies.ai)

  ![fireflies](reference/fireflies.png)

* Fellow.app

  
![fellow](reference/fellow.png)

## **Technical approach**

* Front end: plain HTML, CSS and JavaScript, mobile first  
* Back end: Vercel serverless functions in /api, calling the Anthropic API with structured JSON output  
* Model: claude-sonnet-5-6 for extraction; claude-haiku-5-5 as a cheaper fallback to compare in the stats panel  
* Storage: browser local storage for the ledger in the first version  
* Secrets: API key in Vercel environment variables only  
* Eval: 15 to 20 sample meeting notes with expected commitments, scored by a script for precision and recall  
* Deploy: GitHub repo, Vercel, public link checked in incognito and on a phone

## **Build order**

1. Saturday afternoon: paste notes, extraction with structured output, results shown as a checklist. First deploy to Vercel  
2. Saturday evening: persistent ledger, confidence flag and confirm/dismiss actions. Test the main flow twice on a phone  
3. Sunday morning: eval set and script, run-stats panel, overdue and ageing view  
4. Sunday afternoon: redesign pass from a product screenshot, README with architecture notes and numbers, Loom recording  
5. Sunday evening: final incognito and phone check, submit before 11:30 PM EST

## **Build prompt**

### **Screenshot critique**

Copy from Otter: light background, one clear headline, product screenshots over illustrations, a single primary button, short feature cards with one line each, and a visible "action items" list as a first-class element.

Copy from Fellow: the idea that action items live across meetings with an owner and a status, and the plain list layout for them.

Avoid from Fireflies: dark marketing-heavy layout, mascot characters, long scrolling sections, carousels and testimonial walls. A 48-hour product needs one screen that works, not a landing page.

Avoid from all three: transcription and recording features. Handoff takes notes in, it does not record meetings.

### **Build prompt for Claude Code**

I am building Handoff, a small web app, in 48 hours with Claude Code, GitHub and Vercel. I am not a designer. Keep the first version small and make the core flow work before anything else.

What it is: a commitment ledger for anyone who runs recurring team meetings. The user pastes meeting notes or a transcript, the app extracts commitments with an owner, due date, priority and a confidence score, and adds them to a persistent ledger that stays until each item is closed. Low-confidence items are flagged "needs confirmation".

Stack: plain HTML, CSS and JavaScript front end, mobile first. Vercel serverless functions in /api for all model calls. Anthropic API with model claude-sonnet-5-6, using structured JSON output. API key read from process.env.ANTHROPIC\_API\_KEY only; never in client code. Ledger stored in browser localStorage. No login. Project layout: index.html, styles.css, app.js, api/extract.js, api/eval.js, eval/cases.json, README.md.

Screens, in order:  
1\. Capture screen. A textarea for pasted notes or a transcript, a file input that accepts .txt and .md and loads the text into the textarea, a meeting title field, and one primary button "Extract commitments". Show a loading state while the model runs.  
2\. Review screen. The extracted commitments as cards: text, owner, due date, priority, confidence as a percentage. Items with confidence under 70 are marked "needs confirmation" and shown first. Each card has Confirm, Edit and Dismiss. A button "Add to ledger" saves the confirmed items.  
3\. Ledger screen. All commitments across meetings, grouped by status: overdue, open, done. Each row shows text, owner, due date, meeting title, and age in days. Filters for owner and status. A checkbox marks an item done. A button copies the open items as plain text.  
4\. Stats screen. For each extraction run: model, input tokens, output tokens, estimated cost in USD, latency in ms. A button "Run eval" that calls /api/eval, runs the extractor on eval/cases.json, compares with the expected commitments, and shows precision, recall and F1.

The AI step (api/extract.js): before calling the model, strip obvious personal data from the notes: emails, phone numbers, and anything that looks like a card number, replaced with placeholders. Send the notes with a system prompt that asks for commitments only, not discussion, and returns a JSON array of objects with fields text, owner, due\_date (ISO date or null), priority (high, medium, low), confidence (0 to 100), and source\_quote (the sentence it came from). Resolve relative dates like "next Friday" using the meeting date passed from the client. Validate the JSON on the server and return a clean error if it fails. Return usage (input and output tokens) and latency with the result.

Eval (eval/cases.json): include 15 short sample meeting notes with their expected commitments, written as realistic team meeting notes with a mix of clear commitments, vague ones and pure discussion. Matching rule: a predicted commitment matches an expected one if the owner matches and the text overlap is high.

Data to save in localStorage: meetings (id, title, date, created\_at), commitments (id, meeting\_id, text, owner, due\_date, priority, confidence, status, created\_at, done\_at), runs (id, meeting\_id, model, input\_tokens, output\_tokens, cost\_usd, latency\_ms, created\_at).

Design: light background, one accent colour, system font, generous spacing, cards with soft borders, one primary button per screen, a simple top navigation with four tabs. Works on a phone screen width first. No marketing sections, no illustrations.

README: how to run locally, how to deploy to Vercel, the architecture in a short paragraph, why Sonnet, cost per extraction, latency, eval results, known limitations and what I would change at scale.

Order of work: capture plus extract plus review first, deployed to Vercel. Then the ledger. Then stats and eval. Then the design pass. Ask me before adding anything not listed here.
