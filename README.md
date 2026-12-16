# DeleteMeSender

Send legal data-deletion requests to **900+ data brokers** through **Proton Mail Web**—including **Proton Free** accounts, which don't support SMTP or Proton Mail Bridge.

DeleteMeSender combines:
1. **A Web UI (`web/`)** — runs the unmodified [f*ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) Python letter engine right inside your browser (via [Pyodide](https://pyodide.org)), ready to host on **GitHub Pages** or run locally.
2. **An automated Playwright Proton Mail runner (`src/server.js`, `src/proton.js`)** — when you run the Web UI locally with `npm run web`, a **"Run all through Proton Mail"** button automatically sends your entire queue through Proton Mail Web with rate-limit delays and live progress.
3. **A standalone `.eml` sender CLI (`src/index.js`)** — for sending existing `.eml` files directly from a folder through Proton Mail Web.

---

## Features

- **Real legal deletion letters** — quotes the privacy law for 68 jurisdictions (GDPR, CCPA, UK GDPR, LGPD, PIPEDA, etc.) using the unmodified upstream `f*ck_data_brokers` engine.
- **Zero-SMTP Proton Mail support** — works with Proton Free accounts (no Bridge or paid custom domain required).
- **Private by design** — no backend server or database. Your details and progress stay in your browser's IndexedDB (exportable/restorable as upstream-compatible `state.json`), and your local Proton login stays in `.browser-profile/`.
- **Two ways to run the Web UI:**
  - **Locally (`npm run web`)** — unlocks the **Automated Proton Mail runner (Playwright)** to send (or draft) all queued letters automatically, marking each sent in real time and pausing if Proton asks for human verification.
  - **Hosted on GitHub Pages** — 100% static site with one-click **Open in Proton Mail** pre-filled compose links, **default mail app (`mailto:`)**, and **Copy & paste** fallbacks.
- **Rate-limit friendly** — configurable delay + random jitter between emails, plus resumable state so you can send in batches.

---

## Quick Start (Web UI + Automated Proton Mail)

### Prerequisites
- [Node.js](https://nodejs.org/) 20+

### 1. Install dependencies & Playwright Chromium
```bash
npm install
npx playwright install chromium
```

### 2. Start the local Web UI & Playwright runner
```bash
npm run web
```
Open **http://localhost:8080** in your browser.

### 3. Walk through the wizard
1. **Start** — accept the policy.
2. **Your details** — enter your name, email, and jurisdiction (no street address, birthday, or ID).
3. **Write letters** — generate letters in batches (or filter by broker name).
4. **Send** — click **Run all through Proton Mail** (or **Save all as Proton drafts** to test first).
   - Chromium opens Proton Mail using a local persistent profile (`.browser-profile/`), so you only need to log in once.
   - Each sent letter is automatically marked as sent in the UI and removed from the queue.
   - If Proton triggers a CAPTCHA or rate-limit notice, the runner pauses so you can handle it manually and resume.
5. **Status** — view progress and download/restore your `state.json` backup.

> **Proton Free rate limits:** Free accounts typically cap outgoing mail around ~50/hour and ~100–150/day. Use a 20–30s delay and send in batches if you hit a temporary limit; your progress is saved so you can resume anytime.

---

## Deploy to GitHub Pages (Static Site)

The `web/` folder is a completely self-contained static site:

1. Push this repository to GitHub.
2. Go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. [`.github/workflows/pages.yml`](.github/workflows/pages.yml) automatically deploys `web/` whenever `main` is updated.
4. [`.github/workflows/sync-upstream.yml`](.github/workflows/sync-upstream.yml) runs every Monday to pull the latest broker lists and legal templates from `gary23w/f-ck_data_brokers`, runs the Pyodide smoke test, and opens a PR.

On GitHub Pages (without the local Node server), users can still run the full wizard and send letters via:
- **Proton Mail (default)** — opens `https://mail.proton.me/inbox/#mailto=…` pre-filled in Proton Mail Web.
- **Default mail app** — opens `mailto:` links (copies body to clipboard if over the 1,900-char limit).
- **Copy and paste** — one-click copy buttons for address, subject, and body.

---

## Standalone `.eml` Sender CLI

Already have a folder of `.eml` files? Drop them into `./emls/` (or pass `--dir /path/to/emls`):

```bash
# Preview parsed .eml files without opening a browser
npm run inspect

# Fill each email in Proton Mail and ask before sending (great for testing)
node src/index.js --mode confirm --limit 3

# Save all as Proton Mail drafts
npm run draft

# Send automatically in batches with delays (resumable via sent_log.json)
node src/index.js --mode send --delay 25 --limit 40
```

| Flag | Default | Description |
| --- | --- | --- |
| `--dir <path>` | `./emls` | Directory containing `.eml` files (searched recursively) |
| `--mode <mode>` | `confirm` | `confirm`, `draft`, or `send` |
| `--delay <sec>` | `20` | Base delay between sends in `send` mode (+ 0–9s jitter) |
| `--limit <n>` | unlimited | Max emails to process in one run |
| `--keep-signature` | `false` | Keep Proton Mail's default signature in the composer |
| `--dry-run` | `false` | Parse and list `.eml` files without launching Chromium |

---

## Development Scripts

```bash
npm run web        # Start local Web UI + Playwright Proton runner on http://localhost:8080
npm run web:sync   # Pull latest upstream f*ck_data_brokers into web/py/fdb.zip
npm run web:test   # Smoke-test web/py/bridge.py inside Pyodide (Node)
```

---

## Credits & License

- Letter engine, privacy law templates, and broker lists: [gary23w/f-ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) (MIT License — see [`web/py/UPSTREAM_LICENSE`](web/py/UPSTREAM_LICENSE) and [`web/py/policy.md`](web/py/policy.md)).
- By using this tool, you send the letters and are responsible for them.
