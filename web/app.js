// Delete Me Sender: web UI around the unmodified upstream f*ck_data_brokers engine running in Pyodide.

const PYODIDE_VERSION = '314.0.8';
const PYODIDE_BASE = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const DATA_DIR = '/home/pyodide/fdb';
const LIB_DIR = '/home/pyodide/lib';
const PREFS_KEY = 'dms-prefs';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let py;
let bridge;
let hasLocalPlaywright = false;
let runnerPollTimer = null;
const recordedRunnerIds = new Set();
const prefs = Object.assign({ accepted: false, method: 'proton', autoAdvance: true, opened: [] }, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'));
const savePrefs = () => localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));

// ---------- engine ----------

function syncFs(populate) {
  return new Promise((resolve, reject) => py.FS.syncfs(populate, (err) => (err ? reject(err) : resolve())));
}

async function bootEngine() {
  const { loadPyodide } = await import(`${PYODIDE_BASE}pyodide.mjs`);
  py = await loadPyodide({ indexURL: PYODIDE_BASE });

  setLoading('Loading the letter engine and broker list…');
  const [zip, bridgeSrc] = await Promise.all([
    fetch('py/fdb.zip').then((r) => { if (!r.ok) throw new Error('Could not load py/fdb.zip'); return r.arrayBuffer(); }),
    fetch('py/bridge.py').then((r) => { if (!r.ok) throw new Error('Could not load py/bridge.py'); return r.text(); }),
  ]);
  py.unpackArchive(new Uint8Array(zip), 'zip', { extractDir: LIB_DIR });
  py.FS.writeFile(`${LIB_DIR}/bridge.py`, bridgeSrc);

  // Your records persist in this browser's IndexedDB, never on a server.
  py.FS.mkdirTree(DATA_DIR);
  py.FS.mount(py.FS.filesystems.IDBFS, {}, DATA_DIR);
  await syncFs(true);
  // Upstream refuses a data folder other accounts could write to; the IDBFS mount point starts as 0777.
  py.FS.chmod(DATA_DIR, 0o700);

  py.runPython(`import sys; sys.path.insert(0, '${LIB_DIR}')`);
  bridge = py.pyimport('bridge');
}

async function call(name, ...args) {
  const out = JSON.parse(bridge[name](...args));
  if (['save_profile', 'load_brokers', 'write_letters', 'mark_sent', 'skip', 'import_state', 'reset'].includes(name)) {
    await syncFs(false);
  }
  if (!out.ok) throw new Error(out.error);
  return out.value;
}

// ---------- ui helpers ----------

function setLoading(text) {
  $('#loading-text').textContent = text;
}

let toastTimer;
function toast(text, kind = '') {
  const el = $('#toast');
  el.textContent = text;
  el.className = kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

function showError(el, err) {
  el.textContent = err ? String(err.message || err) : '';
  el.hidden = !err;
}

async function copy(text, button) {
  const old = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed; select the text';
  }
  setTimeout(() => { button.textContent = old; }, 1600);
}

function busy(button, on, label) {
  if (on) {
    button.dataset.label = button.textContent;
    button.textContent = label || 'Working…';
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}

// ---------- navigation ----------

const STEPS = ['start', 'details', 'letters', 'send', 'replies', 'status'];
let summary = null;

function allowed(step) {
  if (step === 'start') return true;
  if (!prefs.accepted) return false;
  if (step === 'details') return true;
  return Boolean(summary?.profile);
}

async function go(step) {
  if (!allowed(step)) step = prefs.accepted ? 'details' : 'start';
  STEPS.forEach((s) => { $(`#step-${s}`).hidden = s !== step; });
  $$('#stepnav li').forEach((li) => {
    li.classList.toggle('active', li.dataset.step === step);
    li.classList.toggle('locked', !allowed(li.dataset.step));
  });
  history.replaceState(null, '', `#${step}`);
  if (step === 'details') fillDetails();
  if (step === 'letters') await renderLetters();
  if (step === 'send') await renderQueue();
  if (step === 'replies') await renderReplies();
  if (step === 'status') await renderStatus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function refreshSummary() {
  summary = await call('summary');
  return summary;
}

// ---------- start ----------

function initStart(info) {
  $('#upstream-version').textContent = info.version;
  const accept = $('#accept-policy');
  accept.checked = prefs.accepted;
  $('#start-btn').disabled = !accept.checked;
  accept.addEventListener('change', () => {
    prefs.accepted = accept.checked;
    savePrefs();
    $('#start-btn').disabled = !accept.checked;
  });
  $('#start-btn').addEventListener('click', () => go(summary?.profile ? 'letters' : 'details'));
}

// ---------- details ----------

function initDetails(info) {
  const select = $('#details-form select[name=place]');
  for (const place of info.places) {
    const opt = document.createElement('option');
    opt.value = place.key;
    opt.textContent = place.label + (place.policy ? ' (privacy policy)' : '');
    select.append(opt);
  }
  select.value = info.places.some((p) => p.key === 'other') ? 'other' : info.places.at(-1).key; // upstream's default

  const form = $('#details-form');
  const email2 = form.elements.email2;
  const toggleReplyOnly = () => { $('#reply-only-row').hidden = !email2.value.trim(); };
  email2.addEventListener('input', toggleReplyOnly);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.reply_only = form.elements.reply_only.checked && Boolean(data.email2?.trim());
    const button = form.querySelector('button[type=submit]');
    busy(button, true, 'Saving…');
    try {
      const saved = await call('save_profile', JSON.stringify(data));
      showError($('#details-error'), null);
      await refreshSummary();
      if (summary.brokers_known === 0) await call('load_brokers');
      await refreshSummary();
      let msg = `Saved. Letters give brokers ${saved.lookup_emails.join(', ')} to find you by.`;
      if (saved.redrafted) msg += ` ${saved.redrafted} unsent letter(s) now carry these details.`;
      toast(msg, 'ok');
      if (saved.tip) alert(saved.tip);
      go('letters');
    } catch (err) {
      showError($('#details-error'), err);
    } finally {
      busy(button, false);
    }
  });
}

function fillDetails() {
  const form = $('#details-form');
  const p = summary?.profile;
  if (!p) return;
  for (const key of ['name', 'email', 'email2', 'country', 'region', 'city', 'place']) {
    if (form.elements[key]) form.elements[key].value = p[key] || '';
  }
  form.elements.reply_only.checked = Boolean(p.reply_only);
  $('#reply-only-row').hidden = !form.elements.email2.value.trim();
}

// ---------- letters ----------

async function renderLetters() {
  await refreshSummary();
  const s = summary;
  $('#letters-summary').textContent =
    `${s.brokers_with_email.toLocaleString()} brokers have an email address. Your letters quote: ${s.law}. ` +
    `${s.status.requests} request(s) so far, ${s.unsent} letter(s) waiting to be sent.`;
  $('#to-send-btn').textContent = s.unsent ? `Send ${s.unsent} waiting letter(s) →` : 'Go to sending →';
}

function initLetters() {
  $('#write-btn').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    busy(button, true, 'Writing…');
    try {
      const limit = Math.max(1, Math.min(1000, Number($('#letters-limit').value) || 25));
      const result = await call('write_letters', limit, $('#letters-match').value.trim(), false);
      showError($('#letters-error'), null);
      if (!result.written) {
        toast('No new letters to write for this filter. Every matching broker already has one.', 'warn');
        await renderLetters();
        return;
      }
      toast(`Wrote ${result.written} letter(s).`, 'ok');
      go('send');
    } catch (err) {
      showError($('#letters-error'), err);
    } finally {
      busy(button, false);
    }
  });
}

// ---------- sending ----------

function protonLink(item) {
  // Proton Mail's web app handles mailto links at this address (what it registers as the browser's mail handler).
  // The whole letter fits: unlike desktop mail apps, a browser URL has no ~2,000 character limit.
  return `https://mail.proton.me/inbox/#mailto=${encodeURIComponent(item.mailto_full)}`;
}

function openLetter(item) {
  const method = prefs.method;
  if (method === 'proton') {
    window.open(protonLink(item), '_blank', 'noopener');
  } else if (method === 'mailto') {
    window.location.href = item.mailto;
    if (item.mailto_paste) {
      navigator.clipboard?.writeText(item.body).then(
        () => toast('This letter is too long for a mail link. The body was copied: paste it into the message.', 'warn'),
        () => toast('This letter is too long for a mail link. Use Copy body and paste it into the message.', 'warn'),
      );
    }
  }
  if (!prefs.opened.includes(item.id)) {
    prefs.opened.push(item.id);
    savePrefs();
  }
}

async function markSent(ids) {
  const done = await call('mark_sent', JSON.stringify(ids));
  prefs.opened = prefs.opened.filter((id) => !ids.includes(id));
  savePrefs();
  return done;
}

function updatePlaywrightPanel() {
  const showRunner = hasLocalPlaywright && prefs.method === 'proton';
  $('#playwright-panel').hidden = !showRunner;
  $('#playwright-hint').hidden = hasLocalPlaywright || prefs.method !== 'proton';
  if (showRunner) {
    const count = summary?.unsent || 0;
    const limit = Math.max(1, Number($('#runner-limit').value) || 40);
    const batchCount = Math.min(count, limit);
    const runBtn = $('#run-all-proton-btn');
    const draftBtn = $('#draft-all-proton-btn');
    runBtn.textContent = count
      ? (batchCount < count ? `Run next ${batchCount} of ${count} through Proton Mail` : `Run all ${count} through Proton Mail`)
      : 'Run all through Proton Mail';
    if (!runnerPollTimer) {
      runBtn.disabled = count === 0;
      draftBtn.disabled = count === 0;
    }
  }
}

async function startPlaywrightRun(mode) {
  const allItems = await call('queue');
  if (allItems.length === 0) {
    toast('No waiting letters to send.', 'warn');
    return;
  }
  const limit = Math.max(1, Number($('#runner-limit').value) || 40);
  const items = allItems.slice(0, limit);
  const delaySeconds = Math.max(0, Number($('#runner-delay').value) || 0);
  const keepSignature = $('#runner-keep-sig').checked;

  recordedRunnerIds.clear();
  $('#run-all-proton-btn').disabled = true;
  $('#draft-all-proton-btn').disabled = true;
  $('#stop-proton-btn').hidden = false;
  $('#runner-status').hidden = false;
  $('#runner-paused').hidden = true;
  $('#runner-status-text').textContent = 'Starting Chromium…';
  $('#runner-progress').max = items.length;
  $('#runner-progress').value = 0;

  try {
    const res = await fetch('/api/proton/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, delaySeconds, mode, keepSignature }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not start runner');
    pollPlaywrightStatus();
  } catch (err) {
    toast(String(err.message || err), 'error');
    $('#stop-proton-btn').hidden = true;
    updatePlaywrightPanel();
  }
}

async function pollPlaywrightStatus() {
  clearTimeout(runnerPollTimer);
  runnerPollTimer = null;

  try {
    const res = await fetch('/api/proton/status');
    const { job } = await res.json();

    // Mark any newly sent letters in Pyodide/IndexedDB and remove their cards live
    const newlySent = (job.sentIds || []).filter((id) => !recordedRunnerIds.has(id));
    if (newlySent.length > 0) {
      await markSent(newlySent);
      for (const id of newlySent) {
        recordedRunnerIds.add(id);
        const card = $(`#queue .letter[data-id="${CSS.escape(id)}"]`);
        card?.remove();
      }
      await refreshSummary();
      $('#queue-count').textContent = summary.unsent
        ? `${summary.unsent} letter(s) waiting to be sent from ${summary.profile.email}.`
        : 'All sent. Write the next batch when your mailbox allows.';
    }

    const doneCount = (job.sentIds?.length || 0) + (job.draftIds?.length || 0) + (job.skippedIds?.length || 0);
    $('#runner-progress').max = Math.max(1, job.total || 1);
    $('#runner-progress').value = doneCount;
    $('#runner-log').textContent = (job.logs || []).join('\n');

    const statusEl = $('#runner-status-text');
    const pausedEl = $('#runner-paused');
    pausedEl.hidden = job.state !== 'paused';

    if (job.state === 'starting') {
      statusEl.textContent = 'Launching Chromium…';
    } else if (job.state === 'waiting_login') {
      statusEl.textContent = 'Waiting for Proton Mail login in the Chromium window…';
    } else if (job.state === 'sending') {
      statusEl.textContent = `[${job.index}/${job.total}] ${job.mode === 'draft' ? 'Saving draft' : 'Sending'} to ${job.currentBroker} (${job.currentTo})…`;
    } else if (job.state === 'waiting_delay') {
      statusEl.textContent = `Waiting ${job.waitSecondsLeft}s before next letter (${doneCount}/${job.total} done)…`;
    } else if (job.state === 'paused') {
      statusEl.textContent = `Paused on ${job.currentBroker}. Check the Chromium window.`;
      $('#runner-pause-reason').textContent = job.pauseReason || 'Manual action needed in Chromium.';
    } else if (job.state === 'done') {
      statusEl.textContent = `Done! Sent: ${job.sentIds.length}, Drafts: ${job.draftIds.length}, Skipped: ${job.skippedIds.length}.`;
      toast(`Proton runner finished (${job.sentIds.length} sent).`, 'ok');
      $('#stop-proton-btn').hidden = true;
      updatePlaywrightPanel();
      return;
    } else if (job.state === 'stopped') {
      statusEl.textContent = `Stopped. Sent: ${job.sentIds.length}, Drafts: ${job.draftIds.length}, Skipped: ${job.skippedIds.length}.`;
      toast('Proton runner stopped.', 'warn');
      $('#stop-proton-btn').hidden = true;
      updatePlaywrightPanel();
      return;
    } else if (job.state === 'error') {
      statusEl.textContent = `Error: ${job.error}`;
      toast(`Proton runner error: ${job.error}`, 'error');
      $('#stop-proton-btn').hidden = true;
      updatePlaywrightPanel();
      return;
    }

    runnerPollTimer = setTimeout(pollPlaywrightStatus, 1000);
  } catch (err) {
    $('#runner-status-text').textContent = `Lost connection to local runner: ${err.message}`;
    $('#stop-proton-btn').hidden = true;
    updatePlaywrightPanel();
  }
}

async function renderQueue() {
  const container = $('#queue');
  container.replaceChildren();
  const items = await call('queue');
  await refreshSummary();
  updatePlaywrightPanel();
  $('#queue-count').textContent = items.length
    ? `${items.length} letter(s) waiting to be sent from ${summary.profile.email}.`
    : 'Nothing waiting. Write more letters, or check the status page.';

  const tpl = $('#letter-tpl');
  for (const item of items) {
    const node = tpl.content.firstElementChild.cloneNode(true);
    node.dataset.id = item.id;
    $('.broker', node).textContent = item.broker;
    $('.to', node).textContent = item.to;
    $('.label', node).textContent = item.label === 'request' ? 'first request' : item.label.replace(/[-_]/g, ' ');
    $('.subject', node).textContent = item.subject;
    $('.body', node).textContent = item.body;

    const opened = prefs.opened.includes(item.id);
    const pill = $('.state-pill', node);
    pill.textContent = opened ? 'opened' : 'ready';
    pill.classList.toggle('opened', opened);

    const openBtn = $('.open-btn', node);
    const updateOpenLabel = () => {
      openBtn.hidden = prefs.method === 'copy';
      openBtn.textContent = prefs.method === 'proton' ? 'Open in Proton Mail' : 'Open in mail app';
    };
    updateOpenLabel();
    node.updateOpenLabel = updateOpenLabel;

    const confirmBox = $('.confirm', node);
    openBtn.addEventListener('click', () => {
      openLetter(item);
      pill.textContent = 'opened';
      pill.classList.add('opened');
      if (prefs.autoAdvance) confirmBox.hidden = false;
    });

    const finish = async () => {
      try {
        await markSent([item.id]);
        node.classList.add('done');
        toast(`Recorded: letter to ${item.broker} sent. The reply clock is running.`, 'ok');
        setTimeout(async () => {
          node.remove();
          await refreshSummary();
          $('#queue-count').textContent = summary.unsent
            ? `${summary.unsent} letter(s) waiting to be sent from ${summary.profile.email}.`
            : 'All sent. Write the next batch when your mailbox allows.';
          updatePlaywrightPanel();
          const next = $('#queue .letter:not(.done) .open-btn');
          next?.focus();
        }, 400);
      } catch (err) {
        toast(String(err.message || err), 'error');
      }
    };
    $('.sent-btn', node).addEventListener('click', finish);
    $('.yes', node).addEventListener('click', finish);
    $('.no', node).addEventListener('click', () => { confirmBox.hidden = true; });

    $('.copy-to', node).addEventListener('click', (e) => copy(item.to, e.currentTarget));
    $('.copy-subject', node).addEventListener('click', (e) => copy(item.subject, e.currentTarget));
    $('.copy-body', node).addEventListener('click', (e) => copy(item.body, e.currentTarget));

    const skipBtn = $('.skip-btn', node);
    skipBtn.hidden = item.label !== 'request';
    skipBtn.addEventListener('click', async () => {
      if (!confirm(`Never write to ${item.broker}? Its unsent letter will be discarded.`)) return;
      try {
        await call('skip', item.ref);
        node.remove();
        toast(`${item.broker} skipped.`);
        await refreshSummary();
        $('#queue-count').textContent = summary.unsent
          ? `${summary.unsent} letter(s) waiting to be sent from ${summary.profile.email}.`
          : 'Nothing waiting. Write more letters, or check the status page.';
        updatePlaywrightPanel();
      } catch (err) {
        toast(String(err.message || err), 'error');
      }
    });

    container.append(node);
  }
}

function initSend() {
  for (const radio of $$('input[name=method]')) {
    radio.checked = radio.value === prefs.method;
    radio.addEventListener('change', () => {
      prefs.method = radio.value;
      savePrefs();
      $$('#queue .letter').forEach((n) => n.updateOpenLabel?.());
      updatePlaywrightPanel();
    });
  }
  const auto = $('#auto-advance');
  auto.checked = prefs.autoAdvance;
  auto.addEventListener('change', () => { prefs.autoAdvance = auto.checked; savePrefs(); });

  $('#run-all-proton-btn').addEventListener('click', () => startPlaywrightRun('send'));
  $('#draft-all-proton-btn').addEventListener('click', () => startPlaywrightRun('draft'));
  $('#runner-limit').addEventListener('input', updatePlaywrightPanel);
  $('#stop-proton-btn').addEventListener('click', () => fetch('/api/proton/stop', { method: 'POST' }));
  $('#runner-resume-sent').addEventListener('click', () =>
    fetch('/api/proton/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'sent' }) }));
  $('#runner-resume-skip').addEventListener('click', () =>
    fetch('/api/proton/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'skip' }) }));
  $('#runner-resume-stop').addEventListener('click', () =>
    fetch('/api/proton/resume', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'stop' }) }));
}

// ---------- replies ----------

let lastReplyRef = '';

async function renderReplies() {
  const select = $('#reply-ref');
  const prev = select.value;
  select.replaceChildren();
  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = 'Auto-detect from pasted reply (looks for req-… or company name)';
  select.append(autoOpt);

  const rows = await call('sent_requests');
  for (const r of rows) {
    const opt = document.createElement('option');
    opt.value = r.ref;
    opt.textContent = `${r.broker} — ${r.ref} (${r.state})`;
    select.append(opt);
  }
  if (prev) select.value = prev;
}

function showReplyResult(res) {
  const box = $('#reply-result');
  box.hidden = false;
  lastReplyRef = res.ref || lastReplyRef;
  $('#reply-broker').textContent = `${res.broker || 'Broker'} (${lastReplyRef})`;
  $('#reply-kind').textContent = (res.kind || 'classified').replace(/_/g, ' ');
  $('#reply-meaning').textContent = res.meaning || '';

  const showFormPushback = res.kind === 'use_form' || res.kind === 'click_link';
  $('#reply-form-actions').hidden = !showFormPushback;

  const answer = res.answer;
  const answerBox = $('#reply-answer-box');
  if (answer && answer.body) {
    answerBox.hidden = false;
    $('#reply-answer-subject').textContent = answer.subject || '';
    $('#reply-answer-body').textContent = answer.body;
  } else {
    answerBox.hidden = true;
  }
}

function initReplies() {
  $('#reply-submit').addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const ref = $('#reply-ref').value.trim();
    const text = $('#reply-text').value;
    busy(btn, true, 'Analyzing…');
    try {
      const out = await call('read_reply', ref, text);
      showError($('#reply-error'), null);
      await refreshSummary();
      showReplyResult(out.result);
      toast(out.result.answer ? 'Pushback letter queued in Send!' : `Recorded reply (${out.result.kind}).`, 'ok');
      await renderReplies();
    } catch (err) {
      showError($('#reply-error'), err);
    } finally {
      busy(btn, false);
    }
  });

  $('#reply-clear').addEventListener('click', () => {
    $('#reply-text').value = '';
    $('#reply-ref').value = '';
    $('#reply-result').hidden = true;
    showError($('#reply-error'), null);
  });

  $('#reply-copy-answer').addEventListener('click', (e) => {
    copy($('#reply-answer-body').textContent, e.currentTarget);
  });

  const runPushback = async (reason) => {
    if (!lastReplyRef) return;
    try {
      const out = await call('form_pushback', lastReplyRef, reason);
      await refreshSummary();
      const ans = out.result?.answer || out.result;
      if (ans?.body) {
        $('#reply-answer-box').hidden = false;
        $('#reply-answer-subject').textContent = ans.subject || '';
        $('#reply-answer-body').textContent = ans.body;
      }
      $('#reply-form-actions').hidden = true;
      toast('Email pushback letter queued in your Send tab!', 'ok');
      await renderReplies();
    } catch (err) {
      toast(String(err.message || err), 'error');
    }
  };

  $('#pushback-details').addEventListener('click', () => runPushback('details'));
  $('#pushback-broken').addEventListener('click', () => runPushback('broken'));
  $('#pushback-noid').addEventListener('click', () => runPushback('noid'));
}

// ---------- status ----------

const STATUS_LABELS = {
  you: 'You',
  brokers_known: 'Brokers known',
  brokers_with_email: 'Brokers with an email address',
  requests: 'Requests',
  overdue: 'Overdue (no answer in time)',
};

async function renderStatus() {
  await refreshSummary();
  const s = summary.status || {};
  const list = $('#status-list');
  list.replaceChildren();
  const row = (k, v) => {
    const dt = document.createElement('dt');
    dt.textContent = k;
    const dd = document.createElement('dd');
    dd.textContent = v;
    list.append(dt, dd);
  };
  for (const [key, label] of Object.entries(STATUS_LABELS)) {
    if (key in s) row(label, typeof s[key] === 'number' ? s[key].toLocaleString() : s[key]);
  }
  for (const [state, count] of Object.entries(s.by_state || {})) row(`· ${state}`, count);
  if (s.note) row('Remember', s.note);
}

function initStatus() {
  $('#export-btn').addEventListener('click', async () => {
    const text = await call('export_state');
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `delete-me-sender-state-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#import-file').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    if (!confirm('Replace everything in this browser with this backup?')) return;
    try {
      await call('import_state', await file.text());
      toast('Backup restored.', 'ok');
      await renderStatus();
    } catch (err) {
      toast(String(err.message || err), 'error');
    } finally {
      event.target.value = '';
    }
  });
  $('#reset-btn').addEventListener('click', async () => {
    if (!confirm('Erase your details and every record of what was sent from this browser? Download a backup first if you may need it.')) return;
    await call('reset');
    prefs.opened = [];
    savePrefs();
    await refreshSummary();
    toast('Erased.');
    go('start');
  });
}

// ---------- boot ----------

async function main() {
  fetch('py/UPSTREAM_COMMIT').then((r) => r.text()).then((t) => { $('#upstream-commit').textContent = t.trim().slice(0, 7); }).catch(() => {});
  fetch('/api/health').then((r) => r.ok ? r.json() : null).then((d) => {
    hasLocalPlaywright = Boolean(d?.playwright);
    updatePlaywrightPanel();
  }).catch(() => {});
  let info;
  try {
    await bootEngine();
    info = await call('info');
    await refreshSummary();
  } catch (err) {
    setLoading(`Could not start: ${err.message || err}. Check your connection and reload.`);
    $('#loading .spinner')?.remove();
    return;
  }
  if (summary.brokers_known) $('#broker-count').textContent = summary.brokers_with_email.toLocaleString();

  initStart(info);
  initDetails(info);
  initLetters();
  initSend();
  initReplies();
  initStatus();

  $$('[data-goto]').forEach((el) => el.addEventListener('click', () => go(el.dataset.goto)));
  $$('#stepnav li').forEach((li) => li.addEventListener('click', () => { if (allowed(li.dataset.step)) go(li.dataset.step); }));

  $('#loading').hidden = true;
  const wanted = location.hash.slice(1);
  go(STEPS.includes(wanted) ? wanted : (summary.profile && prefs.accepted ? 'send' : 'start'));
}

main();
