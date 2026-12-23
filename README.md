# Document Intelligence

Ask questions about long financial PDFs and get answers with links to the exact page, for anyone who has to check what a report or contract really says.

![An answer about net sales, with a numbered citation to page 1 of the PDF](docs/screenshot.png)

Clicking a citation opens the page it came from:

![The source page open beside the answer, with the cited passage highlighted](docs/citation.png)

*Real answers from the sample PDF in this repo. The company and its numbers are made up.*

There is no live demo right now. You can run it locally with your own API keys.

## The problem

Annual reports and contracts are long, and searching for a keyword often misses the answer. A chatbot can answer quickly, but you can't tell whether it made something up. This app links its answers to the passage and page they came from, so you can check them yourself.

## How it works

```mermaid
flowchart LR
    A[Upload PDF] --> B[Read each page<br/>and split into passages]
    B --> C[(Postgres + pgvector)]
    Q[Question] --> D[Find the closest passages<br/>in your documents]
    C --> D
    D --> E[Claude answers<br/>using those passages]
    E --> F[Answer + citations<br/>linked to the PDF page]
```

1. Each PDF is split one page at a time, so every passage has an exact page number.
2. Your question is matched to the closest passages in your own documents.
3. Claude gets only those passages, with its Citations feature turned on. If the answer isn't there, it is told to say so.
4. Clicking a citation opens the PDF at that page and highlights the passage.

## Results

**Tests:** 97 pass against a real local database. The answer, embedding and PDF steps are mocked in the tests that use the database, so they cost nothing.

```bash
npm test
```

Without the local database settings, 63 tests run and the database tests are skipped. To run them all, finish the quick start, then:

```bash
APP_RUNTIME_PASSWORD=<your password> \
SUPABASE_LOCAL_SECRET_KEY=<SECRET_KEY from supabase status> \
npm test
```

**There is no answer-quality eval yet.** I tried five questions on the 4-page sample PDF on 2026-12-22. Four answers were correct, and the app correctly said it couldn't find the fifth. One of the correct answers came back without a citation. Five questions on a short, simple file is a quick check, not proof of accuracy.

## One hard problem

**How do you make sure one user can never see another user's documents?**

Checking ownership in the app isn't enough, because one forgotten filter would leak data. So the database checks too, using Postgres row-level security, and the app connects with a limited role that can't switch it off.

The catch was connection reuse. After one request sets the current user, that setting later comes back as an empty string instead of null, and converting it to an ID crashes the query. The policies treat both cases as "no user", so they return nothing. The tests remove the app's own filters on purpose and confirm the database still blocks access. See [`0004_enable_rls.sql`](db/migrations/0004_enable_rls.sql) and [`rlsPolicies.test.ts`](tests/rlsPolicies.test.ts).

## Quick start

Needs Node.js 20.9 or newer, Docker, the [Supabase CLI](https://supabase.com/docs/guides/local-development), an [Anthropic API key](https://platform.claude.com/) and a [Voyage AI key](https://dashboard.voyageai.com/).

```bash
git clone https://github.com/billcammz-vibe/document-intelligence.git
cd document-intelligence
npm install
supabase start                 # prints the local PUBLISHABLE_KEY
cp .env.example .env.local     # add your keys and choose an app_runtime password
```

Create the tables and the app's limited database role:

```bash
npm run db:migrate
DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:54342/postgres" \
APP_RUNTIME_PASSWORD="<the password you chose>" \
node scripts/provision-app-runtime.mjs
npm run dev
```

Open <http://localhost:3000>, create an account, and upload [`docs/sample-annual-report.pdf`](docs/sample-annual-report.pdf). It describes a made-up company with made-up numbers. Try "What were total net sales, and how did they change?"

## Tech choices

| Choice | Why |
|---|---|
| Next.js + TypeScript | One project for the pages and the API |
| Claude Citations | Answers come back tied to the passages they used |
| Postgres + pgvector | Files, text, search and access rules live in one place |
| Supabase Auth | Sign-in works with the same database |
| Voyage AI | Turns text into searchable vectors. OpenAI also works |

## Known limits

- Scanned PDFs don't work, because there is no OCR.
- Citations point to a whole passage of up to about 1,000 characters, not the exact sentence.
- Claude sometimes answers without a citation. The app then treats a correct answer as not found.
- A citation shows where an answer came from. It doesn't prove the answer is right.
- A sentence that runs across two pages gets split.
- Highlighting can miss on pages with complex layouts.
- If Voyage AI limits your requests, the app waits 30 seconds or more before retrying, with no message on screen.
- There are no usage limits. Before putting this online, turn off public sign-ups or add limits, because every question costs money.
- The script that creates the limited database role only runs locally, so hosting this needs extra setup.

## License

All rights reserved. The code is public for viewing only. See [LICENSE](LICENSE).
