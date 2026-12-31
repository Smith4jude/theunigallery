'use strict';

// Captures 390px screenshots for the People you may know prompt, card rail,
// and Settings section in dark and light themes. Uses an isolated temp
// database and server; never touches the real gpc.db.

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');
const Database = require('better-sqlite3');
const { newSessionId } = require('../auth');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(__dirname, 'screenshots');
const VIEWPORT = { width: 390, height: 844 };

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => {
      const { port } = listener.address();
      listener.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function launchBrowser() {
  const candidates = [];
  if (process.env.UI_BROWSER_PATH) {
    candidates.push({ label: 'UI_BROWSER_PATH', options: { executablePath: process.env.UI_BROWSER_PATH } });
  }
  if (process.env.UI_BROWSER_CHANNEL) {
    candidates.push({ label: 'UI_BROWSER_CHANNEL', options: { channel: process.env.UI_BROWSER_CHANNEL } });
  }
  candidates.push({ label: 'system Microsoft Edge', options: { channel: 'msedge' } });
  candidates.push({ label: 'system Google Chrome', options: { channel: 'chrome' } });
  for (const executablePath of [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ]) {
    if (fs.existsSync(executablePath)) {
      candidates.push({ label: executablePath, options: { executablePath } });
    }
  }
  const failures = [];
  return (async () => {
    for (const candidate of candidates) {
      try {
        return await chromium.launch({ headless: true, ...candidate.options });
      } catch (error) {
        failures.push(`${candidate.label}: ${String(error?.message || error).split('\n')[0]}`);
      }
    }
    throw new Error(`Could not launch a headless browser.\n${failures.join('\n')}`);
  })();
}

async function startServer(baseUrl, databasePath, uploadsDirectory) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(new URL(baseUrl).port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: baseUrl,
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'pymk-screenshot-email-verification-secret-key',
      GEMINI_API_KEY: '',
      FACE_MATCH_ENABLED: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/api/session`);
      if (response.status === 401) return child;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error(`Screenshot server did not start.\n${output}`);
}

function insertAccount(database, {
  username,
  displayName,
  hidePymk,
  suggestMe,
  promptAnswered,
}) {
  const userId = Number(database.prepare(`
    INSERT INTO users (
      username, email, email_verified, age_confirmed_at,
      privacy_policy_accepted_at, privacy_policy_version, terms_accepted_at, terms_version,
      password_hash, role, spot, phone, hide_pymk, suggest_me, pymk_prompt_answered
    ) VALUES (?, ?, 1, ?, ?, 'placeholder-v1', ?, 'placeholder-v1', 'test-hash', 'client', ?, '+233000000000', ?, ?, ?)
  `).run(
    username,
    `${username}@example.test`,
    Date.now(),
    Date.now(),
    Date.now(),
    displayName,
    hidePymk ? 1 : 0,
    suggestMe ? 1 : 0,
    promptAnswered ? 1 : 0,
  ).lastInsertRowid);
  const personalIdentityId = Number(database.prepare(`
    INSERT INTO profile_identities (account_id, identity_type, show_on_map, sharing_mode)
    VALUES (?, 'personal', 0, 'ghost')
  `).run(userId).lastInsertRowid);
  const sessionId = newSessionId();
  database.prepare(`
    INSERT INTO sessions (id, user_id, active_identity_id, expires_at)
    VALUES (?, ?, ?, ?)
  `).run(sessionId, userId, personalIdentityId, Date.now() + 24 * 60 * 60 * 1000);
  return { userId, sessionId };
}

function addFriendship(database, firstId, secondId) {
  const low = Math.min(firstId, secondId);
  const high = Math.max(firstId, secondId);
  const now = Date.now();
  database.prepare(`
    INSERT INTO friendships (
      user_low_id, user_high_id, requester_id, status, created_at, updated_at
    ) VALUES (?, ?, ?, 'accepted', ?, ?)
  `).run(low, high, firstId, now, now);
}

async function seedAccounts(database) {
  const friendOne = insertAccount(database, {
    username: 'shot-friend-one', displayName: 'Ama Mensah', hidePymk: true, suggestMe: false, promptAnswered: true,
  });
  const friendTwo = insertAccount(database, {
    username: 'shot-friend-two', displayName: 'Kwame Boateng', hidePymk: true, suggestMe: false, promptAnswered: true,
  });
  const candidateOne = insertAccount(database, {
    username: 'shot-candidate-one', displayName: 'Akosua Darko', hidePymk: true, suggestMe: true, promptAnswered: true,
  });
  const candidateTwo = insertAccount(database, {
    username: 'shot-candidate-two', displayName: 'Kojo Antwi', hidePymk: true, suggestMe: true, promptAnswered: true,
  });
  addFriendship(database, candidateOne.userId, friendOne.userId);
  addFriendship(database, candidateOne.userId, friendTwo.userId);
  addFriendship(database, candidateTwo.userId, friendOne.userId);
  addFriendship(database, candidateTwo.userId, friendTwo.userId);

  const makeViewer = (username, displayName, state) => {
    const account = insertAccount(database, { username, displayName, ...state });
    addFriendship(database, account.userId, friendOne.userId);
    addFriendship(database, account.userId, friendTwo.userId);
    return account;
  };
  return {
    promptViewers: {
      dark: makeViewer('shot-prompt-dark', 'Screenshot Student', {
        hidePymk: true, suggestMe: false, promptAnswered: false,
      }),
      light: makeViewer('shot-prompt-light', 'Screenshot Student', {
        hidePymk: true, suggestMe: false, promptAnswered: false,
      }),
    },
    cardViewers: {
      dark: makeViewer('shot-card-dark', 'Screenshot Student', {
        hidePymk: false, suggestMe: false, promptAnswered: true,
      }),
      light: makeViewer('shot-card-light', 'Screenshot Student', {
        hidePymk: false, suggestMe: false, promptAnswered: true,
      }),
    },
    settingsViewers: {
      dark: makeViewer('shot-settings-dark', 'Screenshot Student', {
        hidePymk: true, suggestMe: false, promptAnswered: true,
      }),
      light: makeViewer('shot-settings-light', 'Screenshot Student', {
        hidePymk: true, suggestMe: false, promptAnswered: true,
      }),
    },
  };
}

async function openContext(browser, baseUrl, sessionId, theme) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    screen: VIEWPORT,
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
    locale: 'en-US',
  });
  await context.addCookies([{
    name: 'gpc_sid',
    value: sessionId,
    url: baseUrl,
    httpOnly: true,
    sameSite: 'Lax',
  }]);
  await context.addInitScript(({ selectedTheme }) => {
    try {
      window.localStorage.setItem('uni-theme', selectedTheme);
    } catch {
      // Storage unavailable; default theme applies.
    }
  }, { selectedTheme: theme });
  return context;
}

async function openDiscover(page, baseUrl) {
  await page.goto(`${baseUrl}/home`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForFunction(() => {
    const root = document.getElementById('root');
    const text = (root?.innerText || '').trim();
    return text.length > 0 && text !== 'Loading...';
  }, null, { timeout: 15000 });
  await page.getByRole('button', { name: 'Discover' }).first().click();
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const port = await findAvailablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const testDirectory = createIsolatedTestDirectory('gpc-pymk-shots-');
  const uploadsDirectory = createIsolatedTestDirectory('gpc-pymk-shots-uploads-');
  const databasePath = path.join(testDirectory, 'shots.db');
  let child;
  let browser;
  try {
    child = await startServer(baseUrl, databasePath, uploadsDirectory);
    const database = new Database(databasePath);
    let accounts;
    try {
      database.pragma('foreign_keys = ON');
      accounts = await seedAccounts(database);
    } finally {
      database.close();
    }
    browser = await launchBrowser();
    const captured = [];
    for (const theme of ['dark', 'light']) {
      // Prompt sheet
      {
        const context = await openContext(browser, baseUrl, accounts.promptViewers[theme].sessionId, theme);
        const page = await context.newPage();
        await openDiscover(page, baseUrl);
        const dialog = page.getByRole('dialog');
        await dialog.waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForTimeout(600);
        const filePath = path.join(OUT_DIR, `pymk-prompt-${theme}-390.png`);
        await page.screenshot({ path: filePath });
        captured.push(filePath);
        await context.close();
      }
      // Card rail
      {
        const context = await openContext(browser, baseUrl, accounts.cardViewers[theme].sessionId, theme);
        const page = await context.newPage();
        await openDiscover(page, baseUrl);
        const rail = page.getByRole('region', { name: 'People you may know' });
        await rail.waitFor({ state: 'visible', timeout: 15000 });
        await rail.getByText('Akosua Darko').waitFor({ state: 'visible', timeout: 15000 });
        await page.waitForTimeout(600);
        const cardPath = path.join(OUT_DIR, `pymk-card-${theme}-390.png`);
        await page.screenshot({ path: cardPath });
        captured.push(cardPath);
        await context.close();
      }
      // Settings section with both opt-in toggles at their off defaults
      {
        const context = await openContext(browser, baseUrl, accounts.settingsViewers[theme].sessionId, theme);
        const page = await context.newPage();
        await page.goto(`${baseUrl}/settings?section=privacy`, { waitUntil: 'domcontentloaded', timeout: 20000 });
        const section = page.locator('section[aria-labelledby="settings-pymk-title"]');
        await section.waitFor({ state: 'visible', timeout: 15000 });
        await section.scrollIntoViewIfNeeded();
        await page.waitForTimeout(500);
        const settingsPath = path.join(OUT_DIR, `pymk-settings-${theme}-390.png`);
        await page.screenshot({ path: settingsPath });
        captured.push(settingsPath);
        await context.close();
      }
    }
    console.log(`Captured ${captured.length} screenshots at ${VIEWPORT.width}x${VIEWPORT.height}:`);
    for (const filePath of captured) {
      console.log(`  ${filePath}`);
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (child && child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    removeIsolatedTestDirectory(testDirectory);
    removeIsolatedTestDirectory(uploadsDirectory);
  }
}

main().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
