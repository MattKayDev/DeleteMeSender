import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { simpleParser } from 'mailparser';

/**
 * Recursively find all .eml files in a directory, sorted by relative path.
 */
export async function findEmlFiles(dir) {
  const results = [];

  async function walk(currentDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.eml')) {
        results.push(fullPath);
      }
    }
  }

  await walk(dir);
  results.sort((a, b) => a.localeCompare(b));
  return results;
}

function extractAddresses(addressObj) {
  if (!addressObj) return [];
  const items = Array.isArray(addressObj) ? addressObj : [addressObj];
  const emails = new Set();

  for (const item of items) {
    if (item?.value && Array.isArray(item.value)) {
      for (const entry of item.value) {
        if (entry?.address) {
          emails.add(entry.address.trim());
        }
      }
    }
  }

  return [...emails];
}

function htmlToPlainText(html) {
  if (!html) return '';
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Parse a single .eml file into a normalized email object.
 */
export async function parseEmlFile(filePath, baseDir) {
  const raw = await fs.readFile(filePath);
  const hash = crypto.createHash('sha256').update(raw).digest('hex');
  const parsed = await simpleParser(raw);

  const to = extractAddresses(parsed.to);
  const cc = extractAddresses(parsed.cc);
  const bcc = extractAddresses(parsed.bcc);
  const subject = (parsed.subject || '').trim();

  let body = (parsed.text || '').trim();
  if (!body && parsed.html) {
    body = htmlToPlainText(parsed.html);
  }

  const attachments = (parsed.attachments || []).map((att) => att.filename || 'unnamed');

  return {
    filePath,
    relativePath: path.relative(baseDir, filePath),
    hash,
    to,
    cc,
    bcc,
    subject,
    body,
    attachments,
  };
}
