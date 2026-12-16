import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { findEmlFiles, parseEmlFile } from './parseEml.js';
import {
  clickSend,
  closeComposerAsDraft,
  fillComposer,
  launchProtonBrowser,
  waitForProtonInbox,
} from './proton.js';

const LOG_FILE = path.resolve('sent_log.json');
const PROFILE_DIR = path.resolve('.browser-profile');

function printHelp() {
  console.log(`
DeleteMeSender — Send .eml files via Proton Mail Web (Playwright)

Usage:
  node src/index.js [options]

Options:
  --dir <path>        Directory containing .eml files (default: ./emls)
  --mode <mode>       One of:
                        confirm  Fill each email and ask before sending (default)
                        draft    Fill each email and save as a Proton draft
                        send     Automatically send each email with delays
  --delay <seconds>   Base delay between sends in 'send' mode (default: 20)
  --limit <number>    Max number of emails to process in this run (e.g. 40)
  --keep-signature    Keep Proton Mail's default signature in the body
  --dry-run           Parse and inspect .eml files without opening a browser
  --help              Show this help message

Examples:
  npm run inspect
  node src/index.js --dir ~/Downloads/broker-emls --dry-run
  node src/index.js --mode confirm --limit 5
  node src/index.js --mode send --delay 25 --limit 40
`);
}

function parseArgs(argv) {
  const opts = {
    dir: path.resolve('emls'),
    mode: 'confirm',
    delay: 20,
    limit: Infinity,
    keepSignature: false,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--keep-signature') {
      opts.keepSignature = true;
    } else if (arg === '--dir' && argv[i + 1]) {
      opts.dir = path.resolve(argv[++i]);
    } else if (arg === '--mode' && argv[i + 1]) {
      opts.mode = argv[++i];
    } else if (arg === '--delay' && argv[i + 1]) {
      opts.delay = Number(argv[++i]);
    } else if (arg === '--limit' && argv[i + 1]) {
      opts.limit = Number(argv[++i]);
    } else {
      console.error(`Unknown or incomplete option: ${arg}`);
      process.exit(1);
    }
  }

  if (!['confirm', 'draft', 'send'].includes(opts.mode)) {
    console.error(`Invalid --mode "${opts.mode}". Expected confirm, draft, or send.`);
    process.exit(1);
  }
  if (Number.isNaN(opts.delay) || opts.delay < 0) {
    console.error('--delay must be a non-negative number.');
    process.exit(1);
  }
  if (opts.limit !== Infinity && (Number.isNaN(opts.limit) || opts.limit <= 0)) {
    console.error('--limit must be a positive number.');
    process.exit(1);
  }

  return opts;
}

async function loadLog() {
  try {
    const raw = await fs.readFile(LOG_FILE, 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function saveLog(log) {
  await fs.writeFile(LOG_FILE, JSON.stringify(log, null, 2) + '\n', 'utf8');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  let files;
  try {
    files = await findEmlFiles(opts.dir);
  } catch (err) {
    console.error(`Could not read directory "${opts.dir}": ${err.message}`);
    process.exit(1);
  }

  if (files.length === 0) {
    console.log(`No .eml files found in ${opts.dir}`);
    console.log('Drop your .eml files into ./emls/ or pass --dir /path/to/your/emls');
    return;
  }

  const log = await loadLog();
  const parsedEmails = [];
  let invalidCount = 0;

  for (const file of files) {
    try {
      const email = await parseEmlFile(file, opts.dir);
      if (email.to.length === 0) {
        console.warn(`[WARN] Skipping "${email.relativePath}" — no "To" recipient found.`);
        invalidCount++;
        continue;
      }
      parsedEmails.push(email);
    } catch (err) {
      console.warn(`[WARN] Failed to parse "${path.relative(opts.dir, file)}": ${err.message}`);
      invalidCount++;
    }
  }

  const alreadySent = parsedEmails.filter((e) => log[e.hash]?.status === 'sent').length;
  const pending = parsedEmails.filter((e) => {
    const status = log[e.hash]?.status;
    if (status === 'sent') return false;
    if (opts.mode === 'draft' && status === 'draft') return false;
    return true;
  });

  console.log(`Found ${files.length} .eml file(s) in ${opts.dir}`);
  console.log(`  Valid: ${parsedEmails.length} | Invalid/Skipped: ${invalidCount} | Already sent: ${alreadySent} | Pending: ${pending.length}`);

  if (opts.dryRun) {
    console.log('\n--- Parsed EML Preview ---');
    for (const [idx, email] of parsedEmails.entries()) {
      const status = log[email.hash]?.status || 'pending';
      const preview = email.body.replace(/\s+/g, ' ').slice(0, 80);
      const attNote = email.attachments.length ? ` [attachments: ${email.attachments.join(', ')}]` : '';
      console.log(
        `${String(idx + 1).padStart(3)}. [${status.toUpperCase()}] ${email.relativePath}\n` +
          `     To: ${email.to.join(', ')}${email.cc.length ? ` | CC: ${email.cc.join(', ')}` : ''}\n` +
          `     Subject: ${email.subject || '(no subject)'}${attNote}\n` +
          `     Body: ${preview}${email.body.length > 80 ? '...' : ''}`
      );
    }
    return;
  }

  if (pending.length === 0) {
    console.log('\nAll valid .eml files have already been processed!');
    return;
  }

  const batch = pending.slice(0, opts.limit);
  console.log(`\nRunning in "${opts.mode}" mode for ${batch.length} email(s).`);

  const rl = readline.createInterface({ input, output });
  const { context, page } = await launchProtonBrowser(PROFILE_DIR);

  let sentCount = 0;
  let draftCount = 0;
  let skippedCount = 0;

  try {
    await waitForProtonInbox(page);

    for (let i = 0; i < batch.length; i++) {
      const email = batch[i];
      const tag = `[${i + 1}/${batch.length}]`;
      console.log(`${tag} ${email.relativePath}`);
      console.log(`      To: ${email.to.join(', ')}`);
      console.log(`      Subject: ${email.subject || '(no subject)'}`);
      if (email.attachments.length > 0) {
        console.warn(`      [WARN] File has attachments (${email.attachments.join(', ')}) — not auto-attached.`);
      }

      await fillComposer(page, email, { keepSignature: opts.keepSignature });

      if (opts.mode === 'draft') {
        await closeComposerAsDraft(page);
        log[email.hash] = {
          file: email.relativePath,
          to: email.to,
          subject: email.subject,
          status: 'draft',
          timestamp: new Date().toISOString(),
        };
        await saveLog(log);
        draftCount++;
        console.log(`      -> Saved as draft.\n`);
        continue;
      }

      let shouldSend = opts.mode === 'send';

      if (opts.mode === 'confirm') {
        const answer = (
          await rl.question('      Action: [Enter] Send | [d] Save draft | [s] Skip (close) | [q] Quit: ')
        )
          .trim()
          .toLowerCase();

        if (answer === 'q') {
          await closeComposerAsDraft(page);
          console.log('Quitting. Progress is saved in sent_log.json.');
          break;
        }
        if (answer === 'd') {
          await closeComposerAsDraft(page);
          log[email.hash] = {
            file: email.relativePath,
            to: email.to,
            subject: email.subject,
            status: 'draft',
            timestamp: new Date().toISOString(),
          };
          await saveLog(log);
          draftCount++;
          console.log('      -> Saved as draft.\n');
          continue;
        }
        if (answer === 's') {
          await closeComposerAsDraft(page);
          skippedCount++;
          console.log('      -> Skipped (left in Drafts if auto-saved).\n');
          continue;
        }
        shouldSend = true;
      }

      if (shouldSend) {
        const result = await clickSend(page);
        if (result.needsManualAction) {
          console.warn(`\n      [PAUSED] ${result.reason}`);
          const manual = (
            await rl.question(
              '      Handle it in the browser, then press [Enter] if sent, [s] to skip, or [q] to quit: '
            )
          )
            .trim()
            .toLowerCase();

          if (manual === 'q') {
            console.log('Quitting. Progress is saved in sent_log.json.');
            break;
          }
          if (manual === 's') {
            skippedCount++;
            continue;
          }
        }

        log[email.hash] = {
          file: email.relativePath,
          to: email.to,
          subject: email.subject,
          status: 'sent',
          timestamp: new Date().toISOString(),
        };
        await saveLog(log);
        sentCount++;
        console.log('      -> Sent!\n');

        if (opts.mode === 'send' && i < batch.length - 1) {
          const jitter = Math.floor(Math.random() * 10);
          const waitSec = opts.delay + jitter;
          console.log(`      Waiting ${waitSec}s before next email...`);
          await sleep(waitSec * 1000);
        }
      }
    }
  } finally {
    rl.close();
    console.log('\n--- Summary ---');
    console.log(`Sent: ${sentCount} | Drafts: ${draftCount} | Skipped: ${skippedCount}`);
    console.log(`Log saved to: ${LOG_FILE}`);
    await context.close();
  }
}

main().catch((err) => {
  console.error('\nFatal error:', err);
  process.exit(1);
});
