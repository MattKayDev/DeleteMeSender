import path from 'node:path';
import { chromium } from 'playwright';

const PROTON_INBOX_URL = 'https://mail.proton.me/u/0/inbox';
const SELECT_ALL_SHORTCUT = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';

const SELECTORS = {
  composeButton: '[data-testid="sidebar:compose"], button:has-text("New message")',
  composer: '.composer-container',
  toInput: [
    '[data-testid="composer:to"] input',
    'input[data-testid="composer:to"]',
    'input[id^="to-composer-"]',
    'input[aria-label="To"]',
  ].join(', '),
  ccButton: '[data-testid="composer:cc-button"], button:has-text("CC")',
  ccInput: [
    '[data-testid="composer:cc"] input',
    'input[data-testid="composer:cc"]',
    'input[id^="cc-composer-"]',
    'input[aria-label="CC"]',
  ].join(', '),
  subjectInput: [
    '[data-testid="composer:subject"]',
    'input[placeholder="Subject"]',
    'input[aria-label="Subject"]',
  ].join(', '),
  roosterIframe: 'iframe[data-testid="rooster-iframe"]',
  roosterEditor: '#rooster-editor, [contenteditable="true"]',
  plainTextEditor: 'textarea[data-testid="editor-textarea"]',
  sendButton: '[data-testid="composer:send-button"]',
  closeButton: '[data-testid="composer:close-button"], button[title="Close"]',
  captchaOrChallenge: [
    '[data-testid="human-verification"]',
    'iframe[title*="captcha" i]',
    'iframe[src*="captcha" i]',
    'text="Human Verification"',
  ].join(', '),
  errorToast: '.notification-error, .notifications-container [role="alert"]',
};

const RATE_LIMIT_RE = /not for bulk|bulk spam|sending limit|too many|rate limit|abuse|temporarily blocked|cannot send|could not be sent/i;

export async function launchProtonBrowser(profileDir) {
  const absProfile = path.resolve(profileDir);
  const context = await chromium.launchPersistentContext(absProfile, {
    headless: false,
    viewport: { width: 1280, height: 860 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const page = context.pages()[0] || (await context.newPage());
  return { context, page };
}

export async function waitForProtonInbox(page) {
  console.log('\nOpening Proton Mail Web...');
  await page.goto(PROTON_INBOX_URL, { waitUntil: 'domcontentloaded' });

  const composeBtn = page.locator(SELECTORS.composeButton).first();
  const alreadyLoggedIn = await composeBtn.isVisible().catch(() => false);

  if (!alreadyLoggedIn) {
    console.log('Please log in to your Proton Mail account in the browser window.');
    console.log('Waiting up to 5 minutes for your inbox to load...');
    await composeBtn.waitFor({ state: 'visible', timeout: 5 * 60 * 1000 });
  }

  console.log('Proton Mail inbox is ready.\n');
}

async function addRecipients(page, inputLocator, addresses) {
  await inputLocator.click();
  for (const addr of addresses) {
    await inputLocator.fill(addr);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
  }
}

async function activeComposer(page) {
  const composers = page.locator(SELECTORS.composer);
  return (await composers.count()) > 0 ? composers.last() : page;
}

export async function fillComposer(page, email, { keepSignature = false } = {}) {
  // Wait briefly for any previous composer to finish closing; if one is stuck open, close it so it never intercepts clicks
  const existing = page.locator(SELECTORS.composer);
  if ((await existing.count()) > 0) {
    const gone = await existing
      .last()
      .waitFor({ state: 'hidden', timeout: 3_000 })
      .then(() => true)
      .catch(() => false);
    if (!gone) {
      const strayClose = existing.last().locator(SELECTORS.closeButton).first();
      if (await strayClose.isVisible().catch(() => false)) {
        await strayClose.click().catch(() => {});
        await page.waitForTimeout(400);
      }
    }
  }

  const beforeCount = await existing.count();
  const composeBtn = page.locator(SELECTORS.composeButton).first();
  await composeBtn.click();

  // Wait for the newly opened composer (scoped to .last() so an older composer underneath can never be targeted)
  await page.waitForFunction(
    ([sel, prev]) => document.querySelectorAll(sel).length > prev,
    [SELECTORS.composer, beforeCount],
    { timeout: 15_000 }
  ).catch(() => {});

  const scope = await activeComposer(page);

  // Wait for composer fields to appear inside the active composer
  const subjectInput = scope.locator(SELECTORS.subjectInput).first();
  await subjectInput.waitFor({ state: 'visible', timeout: 15_000 });

  // Fill To recipients
  const toInput = scope.locator(SELECTORS.toInput).first();
  await toInput.waitFor({ state: 'visible', timeout: 10_000 });
  await addRecipients(page, toInput, email.to);

  // Fill CC recipients if present
  if (email.cc.length > 0) {
    const ccInput = scope.locator(SELECTORS.ccInput).first();
    const ccVisible = await ccInput.isVisible().catch(() => false);
    if (!ccVisible) {
      const ccBtn = scope.locator(SELECTORS.ccButton).first();
      if (await ccBtn.isVisible().catch(() => false)) {
        await ccBtn.click();
      }
    }
    await ccInput.waitFor({ state: 'visible', timeout: 5_000 });
    await addRecipients(page, ccInput, email.cc);
  }

  // Fill Subject
  await subjectInput.click();
  await subjectInput.fill(email.subject);

  // Fill Body (Rooster rich-text iframe or plain-text fallback)
  const iframeCount = await scope.locator(SELECTORS.roosterIframe).count();
  if (iframeCount > 0) {
    const frame = scope.frameLocator(SELECTORS.roosterIframe).first();
    const editor = frame.locator(SELECTORS.roosterEditor).first();
    await editor.waitFor({ state: 'visible', timeout: 10_000 });
    await editor.click();

    if (!keepSignature) {
      await page.keyboard.press(SELECT_ALL_SHORTCUT);
      await page.keyboard.press('Backspace');
      await page.waitForTimeout(100);
    }

    const lines = email.body.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 0) {
        await page.keyboard.insertText(lines[i]);
      }
      if (i < lines.length - 1) {
        await page.keyboard.press('Enter');
      }
    }

    if (keepSignature) {
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
    }
  } else {
    const plainEditor = scope.locator(SELECTORS.plainTextEditor).first();
    await plainEditor.waitFor({ state: 'visible', timeout: 10_000 });
    await plainEditor.click();
    if (!keepSignature) {
      await plainEditor.fill(email.body);
    } else {
      const existingText = await plainEditor.inputValue();
      await plainEditor.fill(`${email.body}\n\n${existingText}`);
    }
  }
}

async function checkRateLimitToast(page) {
  const alerts = page.locator(SELECTORS.errorToast);
  const count = await alerts.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const el = alerts.nth(i);
    if (await el.isVisible().catch(() => false)) {
      const text = ((await el.innerText().catch(() => '')) || '').trim();
      if (text && RATE_LIMIT_RE.test(text)) {
        return text;
      }
    }
  }
  return null;
}

export async function clickSend(page) {
  const scope = await activeComposer(page);
  const sendBtn = scope.locator(SELECTORS.sendButton).first();
  await sendBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await sendBtn.click();

  // Wait for this composer to close (indicating message was queued/sent)
  // or detect if a verification challenge / rate-limit toast appeared
  const closed = await sendBtn
    .waitFor({ state: 'hidden', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);

  const toastError = await checkRateLimitToast(page);
  if (toastError) {
    return {
      sent: false,
      needsManualAction: true,
      reason: `Proton Mail rejected or limited sending: "${toastError}". Wait before sending more.`,
    };
  }

  if (!closed) {
    const challengeVisible = await page
      .locator(SELECTORS.captchaOrChallenge)
      .first()
      .isVisible()
      .catch(() => false);

    return {
      sent: false,
      needsManualAction: true,
      reason: challengeVisible
        ? 'Human verification / CAPTCHA detected in browser.'
        : 'Composer did not close after clicking Send (check for errors or rate-limit notices).',
    };
  }

  await page.waitForTimeout(400);
  const lateToastError = await checkRateLimitToast(page);
  if (lateToastError) {
    return {
      sent: false,
      needsManualAction: true,
      reason: `Proton Mail showed an error after send: "${lateToastError}". Check your Sent folder before continuing.`,
    };
  }

  return { sent: true, needsManualAction: false };
}

export async function closeComposerAsDraft(page) {
  // Allow Proton's auto-save to settle
  await page.waitForTimeout(2000);
  const scope = await activeComposer(page);
  const closeBtn = scope.locator(SELECTORS.closeButton).first();
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click();
    await page.waitForTimeout(500);
  }
}
