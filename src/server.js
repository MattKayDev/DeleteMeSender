import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clickSend,
  closeComposerAsDraft,
  fillComposer,
  launchProtonBrowser,
  waitForProtonInbox,
} from './proton.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIR = path.join(ROOT, 'web');
const PROFILE_DIR = path.join(ROOT, '.browser-profile');
const PORT = Number(process.env.PORT || 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.zip': 'application/zip',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// In-memory state for the single active Playwright Proton run.
let job = makeIdleJob();
let resumeResolver = null;

function makeIdleJob() {
  return {
    state: 'idle', // idle | starting | waiting_login | sending | waiting_delay | paused | done | stopped | error
    mode: 'send',
    total: 0,
    index: 0,
    currentBroker: '',
    currentTo: '',
    sentIds: [],
    draftIds: [],
    skippedIds: [],
    pauseReason: '',
    waitSecondsLeft: 0,
    error: '',
    stopRequested: false,
    logs: [],
  };
}

function logJob(msg) {
  const time = new Date().toLocaleTimeString();
  job.logs.push(`[${time}] ${msg}`);
  if (job.logs.length > 100) job.logs.shift();
  console.log(`[proton-runner] ${msg}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForResume() {
  return new Promise((resolve) => {
    resumeResolver = resolve;
  });
}

async function runProtonJob({ items, delaySeconds = 20, mode = 'send', keepSignature = false }) {
  job = {
    ...makeIdleJob(),
    state: 'starting',
    mode,
    total: items.length,
  };

  let context;
  try {
    logJob(`Launching Chromium for ${items.length} letter(s) (mode: ${mode})...`);
    const launched = await launchProtonBrowser(PROFILE_DIR);
    context = launched.context;
    const { page } = launched;

    job.state = 'waiting_login';
    logJob('Opening Proton Mail Web. Log in if prompted...');
    await waitForProtonInbox(page);
    logJob('Proton Mail inbox ready.');

    for (let i = 0; i < items.length; i++) {
      if (job.stopRequested) {
        logJob('Stopped by user.');
        job.state = 'stopped';
        return;
      }

      const item = items[i];
      const toList = Array.isArray(item.to)
        ? item.to
        : String(item.to || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
      const ccList = Array.isArray(item.cc) ? item.cc : [];

      job.index = i + 1;
      job.currentBroker = item.broker || toList.join(', ');
      job.currentTo = toList.join(', ');
      job.state = 'sending';
      job.pauseReason = '';
      logJob(`[${i + 1}/${items.length}] Filling letter to ${job.currentBroker} (${job.currentTo})`);

      await fillComposer(
        page,
        {
          to: toList,
          cc: ccList,
          subject: item.subject || '',
          body: item.body || '',
        },
        { keepSignature }
      );

      if (mode === 'draft') {
        await closeComposerAsDraft(page);
        job.draftIds.push(item.id);
        logJob(`[${i + 1}/${items.length}] Saved draft for ${job.currentBroker}.`);
        continue;
      }

      const result = await clickSend(page);
      if (result.needsManualAction) {
        job.state = 'paused';
        job.pauseReason = result.reason;
        logJob(`[PAUSED] ${result.reason}`);

        const action = await waitForResume();
        if (action === 'stop' || job.stopRequested) {
          logJob('Stopped by user while paused.');
          job.state = 'stopped';
          return;
        }
        if (action === 'skip') {
          job.skippedIds.push(item.id);
          logJob(`Skipped ${job.currentBroker}.`);
          continue;
        }
      }

      job.sentIds.push(item.id);
      logJob(`[${i + 1}/${items.length}] Sent to ${job.currentBroker}.`);

      if (i < items.length - 1 && !job.stopRequested) {
        const jitter = Math.floor(Math.random() * 8);
        const totalWait = Math.max(0, Math.round(delaySeconds) + jitter);
        if (totalWait > 0) {
          job.state = 'waiting_delay';
          logJob(`Waiting ${totalWait}s before next letter...`);
          for (let sec = totalWait; sec > 0; sec--) {
            if (job.stopRequested) break;
            job.waitSecondsLeft = sec;
            await sleep(1000);
          }
          job.waitSecondsLeft = 0;
        }
      }
    }

    job.state = job.stopRequested ? 'stopped' : 'done';
    logJob(`Finished. Sent: ${job.sentIds.length}, Drafts: ${job.draftIds.length}, Skipped: ${job.skippedIds.length}.`);
  } catch (err) {
    job.state = 'error';
    job.error = err?.message || String(err);
    logJob(`Error: ${job.error}`);
  } finally {
    resumeResolver = null;
    if (context) {
      await context.close().catch(() => {});
    }
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function handleApi(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, playwright: true });
  }

  if (req.method === 'GET' && pathname === '/api/proton/status') {
    return sendJson(res, 200, { ok: true, job });
  }

  if (req.method === 'POST' && pathname === '/api/proton/start') {
    const busyStates = ['starting', 'waiting_login', 'sending', 'waiting_delay', 'paused'];
    if (busyStates.includes(job.state)) {
      return sendJson(res, 409, { ok: false, error: 'A Proton run is already in progress.' });
    }
    const body = await readJsonBody(req);
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) {
      return sendJson(res, 400, { ok: false, error: 'No letters provided to send.' });
    }
    const delaySeconds = Number.isFinite(Number(body.delaySeconds)) ? Number(body.delaySeconds) : 20;
    const mode = body.mode === 'draft' ? 'draft' : 'send';
    const keepSignature = Boolean(body.keepSignature);

    // Fire-and-forget background run; UI polls /api/proton/status
    runProtonJob({ items, delaySeconds, mode, keepSignature });
    return sendJson(res, 202, { ok: true, total: items.length });
  }

  if (req.method === 'POST' && pathname === '/api/proton/resume') {
    const body = await readJsonBody(req);
    const action = ['sent', 'skip', 'stop'].includes(body.action) ? body.action : 'sent';
    if (action === 'stop') job.stopRequested = true;
    if (resumeResolver) {
      const resolve = resumeResolver;
      resumeResolver = null;
      resolve(action);
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 400, { ok: false, error: 'Runner is not paused.' });
  }

  if (req.method === 'POST' && pathname === '/api/proton/stop') {
    job.stopRequested = true;
    if (resumeResolver) {
      const resolve = resumeResolver;
      resumeResolver = null;
      resolve('stop');
    }
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { ok: false, error: 'Not found' });
}

async function serveStatic(res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.resolve(WEB_DIR, '.' + decodeURIComponent(rel));
  if (!filePath.startsWith(WEB_DIR + path.sep) && filePath !== WEB_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(filePath);
    const target = stat.isDirectory() ? path.join(filePath, 'index.html') : filePath;
    const data = await fs.readFile(target);
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url.pathname);
    } else {
      await serveStatic(res, url.pathname);
    }
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err?.message || String(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`DeleteMeSender web UI + Proton Playwright runner listening on http://localhost:${PORT}`);
});
