import path from 'node:path';
import { chromium } from 'playwright';

const PROTON_INBOX_URL = 'https://mail.proton.me/u/0/inbox';
const SELECT_ALL_SHORTCUT = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';

const SELECTORS = {
  composeButton: '[data-testid="sidebar:compose"], button:has-text("New message")',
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
};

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

export async function fillComposer(page, email, { keepSignature = false } = {}) {
  const composeBtn = page.locator(SELECTORS.composeButton).first();
  await composeBtn.click();

  // Wait for composer to open
  const subjectInput = page.locator(SELECTORS.subjectInput).first();
  await subjectInput.waitFor({ state: 'visible', timeout: 15_000 });

  // Fill To recipients
  const toInput = page.locator(SELECTORS.toInput).first();
  await toInput.waitFor({ state: 'visible', timeout: 10_000 });
  await addRecipients(page, toInput, email.to);

  // Fill CC recipients if present
  if (email.cc.length > 0) {
    const ccInput = page.locator(SELECTORS.ccInput).first();
    const ccVisible = await ccInput.isVisible().catch(() => false);
    if (!ccVisible) {
      const ccBtn = page.locator(SELECTORS.ccButton).first();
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
  const iframeCount = await page.locator(SELECTORS.roosterIframe).count();
  if (iframeCount > 0) {
    const frame = page.frameLocator(SELECTORS.roosterIframe).first();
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
    const plainEditor = page.locator(SELECTORS.plainTextEditor).first();
    await plainEditor.waitFor({ state: 'visible', timeout: 10_000 });
    await plainEditor.click();
    if (!keepSignature) {
      await plainEditor.fill(email.body);
    } else {
      const existing = await plainEditor.inputValue();
      await plainEditor.fill(`${email.body}\n\n${existing}`);
    }
  }
}

export async function clickSend(page) {
  const sendBtn = page.locator(SELECTORS.sendButton).first();
  await sendBtn.waitFor({ state: 'visible', timeout: 10_000 });
  await sendBtn.click();

  // Wait for composer to close (indicating message was queued/sent)
  // or detect if a verification challenge appeared
  const closed = await sendBtn
    .waitFor({ state: 'hidden', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);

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

  return { sent: true, needsManualAction: false };
}

export async function closeComposerAsDraft(page) {
  // Allow Proton's auto-save to settle
  await page.waitForTimeout(2000);
  const closeBtn = page.locator(SELECTORS.closeButton).first();
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click();
    await page.waitForTimeout(500);
  }
}
