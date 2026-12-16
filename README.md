# DeleteMeSender

Send legal data-deletion requests to **900+ data brokers** through **Proton Mail Web**—including **Proton Free** accounts, which don't support SMTP or Proton Mail Bridge.

DeleteMeSender combines:
1. **A Web UI (`web/`)** — runs the unmodified [f*ck_data_brokers](https://github.com/gary23w/f-ck_data_brokers) Python letter engine right inside your browser (via [Pyodide](https://pyodide.org)), hosted on **GitHub Pages** or run locally.
2. **An automated Playwright Proton Mail runner (`src/server.js`, `src/proton.js`)** — when you run the Web UI locally with `npm run web`, a **"Run all through Proton Mail"** button automatically sends your queue through Proton Mail Web with rate-limit delays, batch caps, and live progress.
3. **A "Broker replied?" pushback assistant** — paste any broker reply ("use our form", "click this link", "send your ID", etc.), classify the excuse automatically, and queue the legal pushback letter straight into your Send queue.
4. **A standalone `.eml` sender CLI (`src/index.js`)** — for sending existing `.eml` files directly from a folder through Proton Mail Web.

---

## Features

- **Real legal deletion letters** — quotes the privacy law for 68 jurisdictions (UK GDPR, GDPR, CCPA, LGPD, PIPEDA, etc.) using the unmodified upstream `f*ck_data_brokers` engine.
- **Zero-SMTP Proton Mail support** — works with Proton Free accounts (no Proton Bridge or paid custom domain required).
- **Automated Playwright sending (local mode)** — fills and sends letters in Chromium via your logged-in Proton Mail Web session (`.browser-profile/` persists your login across runs), marks each sent in real time, and automatically pauses if Proton shows a CAPTCHA or a rate-limit / "not for bulk spamming" notice.
- **Reply classifier & pushback generator** — auto-detects `req-…` references from pasted broker replies, classifies excuses (`wants_id`, `use_form`, `click_link`, `done`, `no_record`, etc.), and offers one-click pushback letters if a broker's form demands extra details, demands an ID, or is broken.
- **Private by design** — no backend server or database. Your details and progress stay in your browser's IndexedDB (exportable/restorable as upstream-compatible `state.json`).
- **Multiple sending methods** — automated Proton Mail Web (local), one-click pre-filled Proton Mail Web links (GitHub Pages), default mail app (`mailto:`), or Copy & Paste.

---

## Quick Start (Local Web UI + Automated Proton Mail)

### Prerequisites
- [Node.js](https://nodejs.org/) 20+

### 1. Clone, install dependencies & Chromium
```bash
git clone https://github.com/MattKayDev/DeleteMeSender.git
cd DeleteMeSender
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
4. **Send** — set your **Delay** (default `45s`) and **Max per run** batch limit (default `40`), then click **Run all through Proton Mail** (or **Save all as Proton drafts** to test first).
   - Chromium opens Proton Mail using `.browser-profile/`, so you only log in once.
   - Each sent letter is automatically marked sent in your browser and removed from the queue.
   - If Proton triggers a CAPTCHA or rate-limit warning, the runner pauses immediately so you can handle it without falsely marking rejected mail as sent.
5. **Broker replied?** — paste broker responses to classify excuses and queue legal pushback letters straight into your Send tab.
6. **Status** — view progress and download/restore your `state.json` backup.

> **Proton Free rate limits:** Free accounts typically cap outgoing mail around ~50/hour and ~100–150/day. Stick to the default **45s delay** and **40 emails per run** to avoid triggering Proton's anti-spam cooldown. Your progress is saved automatically so you can resume later.

---

## GitHub Pages (Static Site)

The `web/` folder is a self-contained static site ready for GitHub Pages (`https://mattkaydev.github.io/DeleteMeSender/`):

1. In your GitHub repo, go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
2. [`.github/workflows/pages.yml`](.github/workflows/pages.yml) deploys `web/` automatically on pushes to `main`.
3. [`.github/workflows/sync-upstream.yml`](.github/workflows/sync-upstream.yml) runs every Monday to pull the latest broker lists and legal templates from `gary23w/f-ck_data_brokers`, runs the Pyodide smoke test, and opens a PR.

Without the local Node server, the static site supports the full wizard (including **Broker replied?**) with:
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
node src/index.js --mode send --delay 45 --limit 40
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
