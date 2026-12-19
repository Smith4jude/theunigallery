'use strict';

/**
 * Headless UI smoke test for TheUniGallery.
 *
 * Starts an isolated server (temp SQLite DB + temp uploads, mock email),
 * creates a real student account through the registration/verification UI,
 * then opens every client route at 390px wide in both themes (dark / light),
 * both signed out and signed in.
 *
 * The run FAILS on:
 *   - any uncaught exception (pageerror)
 *   - any console error (including CSP violations and failed resource loads)
 *   - any route that renders a blank page (nothing inside #root)
 *   - the saved theme not being applied to <html> before the first frame
 *
 * Narrow, documented exception: Chromium logs expected 4xx API responses as
 * console errors. The known, intentionally-unfixed logged-out /api/session 401
 * (audit finding P1-03) and other expected "not found / no pending signup"
 * probes on error-state routes are listed in isExpectedNetworkProbeLog().
 * Everything else fails the run.
 *
 * Run with: npm run test:ui
 * Optional env: UI_BROWSER_PATH (browser executable) or UI_BROWSER_CHANNEL
 * (Playwright channel, e.g. "msedge" / "chrome"). By default system Edge or
 * Chrome is used; no browser is downloaded.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright-core');
const {
  createIsolatedTestDirectory,
  removeIsolatedTestDirectory,
} = require('./helpers/isolated-test-directory.cjs');
const { cleanupDatabaseArtifacts } = require('./helpers/database-cleanup.cjs');

const ROOT = path.resolve(__dirname, '..');
const VIEWPORT = { width: 390, height: 844 };
const THEMES = ['dark', 'light'];
const ROUTE_SETTLE_MS = 300;

// Every route declared in react-client/src/App.jsx, including redirect aliases,
// parameterized routes exercised with dummy values, and the catch-all fallback.
const ROUTES = [
  '/',
  '/login',
  '/register',
  '/privacy-policy',
  '/terms-of-service',
  '/google-onboarding',
  '/pair',
  '/pair/smoke-test-token',
  '/connected/1',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/accept-privacy',
  '/confirm-age',
  '/add-email',
  '/settings',
  '/friends',
  '/who-are-you',
  '/home',
  '/first-post',
  '/creator-setup',
  '/role-select',
  '/client',
  '/photographer',
  '/route-that-does-not-exist',
];

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function startServer() {
  const port = await findAvailablePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const rootDirectory = createIsolatedTestDirectory('gpc-ui-smoke-');
  const databaseDirectory = path.join(rootDirectory, 'db');
  const uploadsDirectory = path.join(rootDirectory, 'uploads');
  fs.mkdirSync(databaseDirectory);
  fs.mkdirSync(uploadsDirectory);
  const databasePath = path.join(databaseDirectory, 'ui-smoke.db');

  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      GPC_DB_PATH: databasePath,
      GPC_UPLOADS_DIR: uploadsDirectory,
      APP_BASE_URL: baseUrl,
      NODE_ENV: 'test',
      EMAIL_PROVIDER: 'mock',
      RESEND_API_KEY: '',
      EMAIL_FROM: '',
      EMAIL_VERIFICATION_HMAC_KEY: 'ui-smoke-email-verification-secret-key',
      GPC_TEST_LOG_EMAIL_CODES: 'true',
      GEMINI_API_KEY: '',
      FACE_MATCH_ENABLED: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });

  const deadline = Date.now() + 20000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) {
    child.kill();
    throw new Error(`Smoke test server did not start.\n${output}`);
  }

  return {
    baseUrl,
    databasePath,
    rootDirectory,
    getOutput: () => output,
    async stop() {
      if (child.exitCode === null) {
        child.kill();
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 3000);
          child.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      cleanupDatabaseArtifacts(databasePath);
      removeIsolatedTestDirectory(rootDirectory);
    },
  };
}

async function launchBrowser() {
  const candidates = [];
  if (process.env.UI_BROWSER_PATH) {
    candidates.push({ label: `UI_BROWSER_PATH=${process.env.UI_BROWSER_PATH}`, options: { executablePath: process.env.UI_BROWSER_PATH } });
  }
  if (process.env.UI_BROWSER_CHANNEL) {
    candidates.push({ label: `UI_BROWSER_CHANNEL=${process.env.UI_BROWSER_CHANNEL}`, options: { channel: process.env.UI_BROWSER_CHANNEL } });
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
  for (const candidate of candidates) {
    try {
      return await chromium.launch({ headless: true, ...candidate.options });
    } catch (error) {
      failures.push(`${candidate.label}: ${String(error?.message || error).split('\n')[0]}`);
    }
  }
  throw new Error(
    'Could not launch a headless browser. Install Chrome or Edge, or set UI_BROWSER_PATH.\n' +
    failures.join('\n'),
  );
}

async function createThemedContext(browser, theme, storageState) {
  const context = await browser.newContext({
    viewport: VIEWPORT,
    screen: VIEWPORT,
    deviceScaleFactor: 1,
    hasTouch: true,
    isMobile: true,
    locale: 'en-US',
    ...(storageState ? { storageState } : {}),
  });
  await context.addInitScript(({ selectedTheme }) => {
    try {
      window.localStorage.setItem('uni-theme', selectedTheme);
    } catch {
      // Storage unavailable; the app falls back to dark.
    }
    window.__smokeFirstFrameTheme = null;
    requestAnimationFrame(() => {
      window.__smokeFirstFrameTheme = document.documentElement.dataset.theme || null;
    });
  }, { selectedTheme: theme });
  return context;
}

function attachErrorCollectors(page) {
  const entries = [];
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    entries.push({
      kind: 'console',
      text: message.text(),
      url: message.location()?.url || '',
    });
  });
  page.on('pageerror', (error) => {
    entries.push({
      kind: 'pageerror',
      text: error?.stack || String(error),
      url: page.url(),
    });
  });
  return entries;
}

function isExpectedNetworkProbeLog(entry, { loggedIn, route }) {
  if (entry.kind !== 'console') return false;
  const statusMatch = /Failed to load resource: the server responded with a status of (\d{3})\b/.exec(entry.text);
  if (!statusMatch) return false;
  const status = Number(statusMatch[1]);
  let pathname = '';
  try {
    pathname = new URL(entry.url).pathname;
  } catch {
    return false;
  }

  // P1-03 (intentionally left as-is): AuthProvider probes /api/session on every
  // load; signed-out visitors receive 401 and Chromium logs the response.
  if (!loggedIn && status === 401 && pathname === '/api/session') return true;

  // /verify-email checks for a pending registration when signed out; without a
  // registration cookie the server answers 401 and the page redirects to /register.
  if (!loggedIn && status === 401 && pathname === '/api/registration/pending') return true;

  // /pair/:token and /connected/:pairingId are opened with dummy values to cover
  // the routes; the API correctly answers 404/401 and the pages render their
  // handled "link not found" error state.
  if (route.startsWith('/pair/') && status === 404 && /^\/api\/pair\/[^/]+\/preview$/.test(pathname)) return true;
  if (route.startsWith('/connected/') && (status === 401 || status === 404) && /^\/api\/pair\/\d+\/photos$/.test(pathname)) return true;

  return false;
}

async function waitForRenderedApp(page) {
  await page.waitForFunction(() => {
    const root = document.getElementById('root');
    if (!root || root.children.length === 0) return false;
    const text = (root.innerText || '').trim();
    return text.length > 0 && text !== 'Loading...';
  }, null, { timeout: 10000 });
}

async function waitForVerificationCode(server, outputStart) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const match = /\[TEST\] Email verification code: (\d{6})/.exec(server.getOutput().slice(outputStart));
    if (match) return match[1];
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Verification code was not logged by the test email provider.\n${server.getOutput()}`);
}

function formatEntries(entries) {
  return entries.map((entry) => `  [${entry.kind}] ${entry.text} (${entry.url})`).join('\n');
}

async function registerStudentThroughUi({ browser, server, baseUrl }) {
  const context = await createThemedContext(browser, 'dark');
  const page = await context.newPage();
  const entries = attachErrorCollectors(page);
  const suffix = Date.now().toString(36).slice(-6);
  const username = `smoke${suffix}`;
  const email = `${username}@example.test`;
  const password = 'Smoke-test-pass-123';

  try {
    await page.goto(`${baseUrl}/register`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#register-username', { timeout: 10000 });
    await page.fill('input[name="displayName"]', 'Smoke Tester');
    await page.fill('#register-username', username);
    await page.waitForFunction(
      (expectedUsername) => {
        const available = document.body.innerText.includes(`@${expectedUsername} is available`);
        const submit = document.querySelector('form button[type="submit"]');
        return available && submit && !submit.disabled;
      },
      username,
      { timeout: 10000 },
    );
    await page.fill('input[name="email"]', email);
    await page.fill('input[name="password"]', password);
    await page.check('input[name="ageConsent"]');
    await page.check('input[name="termsAccepted"]');

    const outputStart = server.getOutput().length;
    await page.click('form button[type="submit"]');
    await page.waitForURL(/\/verify-email$/, { timeout: 10000 });

    const code = await waitForVerificationCode(server, outputStart);
    await page.fill('input[name="code"]', code);
    await page.click('form button[type="submit"]');
    await page.waitForURL(/\/who-are-you$/, { timeout: 10000 });

    await page.locator('label.uni-role__choice', { hasText: 'STUDENT' }).click();
    await page.click('form button[type="submit"]');
    await page.waitForURL(/\/home$/, { timeout: 15000 });
    await waitForRenderedApp(page);
    await page.waitForTimeout(500);

    // The flow starts signed out (so the P1-03 /api/session 401 is expected)
    // and ends signed in; any real error while verifying or choosing a role fails.
    const unexpected = entries.filter((entry) => !isExpectedNetworkProbeLog(entry, { loggedIn: false, route: '/register' }));
    if (unexpected.length > 0) {
      throw new Error(`Console/page errors while creating the test account:\n${formatEntries(unexpected)}`);
    }

    const storageState = await context.storageState();
    return { username, email, password, storageState };
  } finally {
    await context.close();
  }
}

async function sweepRoutes({ browser, baseUrl, theme, loggedIn, storageState }) {
  const context = await createThemedContext(browser, theme, storageState);
  const page = await context.newPage();
  const entries = attachErrorCollectors(page);
  const label = `${loggedIn ? 'signed in' : 'signed out'} / ${theme} theme`;
  const failures = [];
  let routesOpened = 0;

  try {
    if (loggedIn) {
      const sessionResponse = await context.request.get(`${baseUrl}/api/session`);
      const session = await sessionResponse.json().catch(() => null);
      if (!session?.authenticated) {
        throw new Error('Signed-in context does not have an authenticated session.');
      }
    }

    for (const route of ROUTES) {
      const entryStart = entries.length;
      const routeFailures = [];
      try {
        await page.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await waitForRenderedApp(page);
        await page.waitForTimeout(ROUTE_SETTLE_MS);
        routesOpened += 1;

        const themeState = await page.evaluate(() => ({
          current: document.documentElement.dataset.theme || null,
          firstFrame: window.__smokeFirstFrameTheme || null,
        }));
        if (themeState.current !== theme) {
          routeFailures.push(`html[data-theme] is ${JSON.stringify(themeState.current)}, expected "${theme}"`);
        }
        if (themeState.firstFrame !== theme) {
          routeFailures.push(`theme at first animation frame is ${JSON.stringify(themeState.firstFrame)}, expected "${theme}" (theme flash or theme-init.js not applied before paint)`);
        }

        const newEntries = entries.slice(entryStart);
        const unexpected = newEntries.filter((entry) => !isExpectedNetworkProbeLog(entry, { loggedIn, route }));
        if (unexpected.length > 0) {
          routeFailures.push(`console/page errors:\n${formatEntries(unexpected)}`);
        } else if (!loggedIn) {
          const sessionProbe = newEntries.find((entry) => entry.kind === 'console' && /\/api\/session$/.test(entry.url) && /\b401\b/.test(entry.text));
          if (!sessionProbe) {
            routeFailures.push('logged-out /api/session probe did not log the known 401 (expected P1-03 behavior changed; update the smoke test allowlist)');
          }
        }
      } catch (error) {
        const newEntries = entries.slice(entryStart).filter((entry) => !isExpectedNetworkProbeLog(entry, { loggedIn, route }));
        routeFailures.push(`navigation/render failure: ${String(error?.message || error).split('\n')[0]}`);
        if (newEntries.length > 0) {
          routeFailures.push(`console/page errors:\n${formatEntries(newEntries)}`);
        }
      }
      if (routeFailures.length > 0) {
        failures.push(`${label} ${route} -> ${page.url().replace(baseUrl, '')}\n${routeFailures.map((line) => `  - ${line}`).join('\n')}`);
      }
    }
  } finally {
    await context.close();
  }

  return { label, routesOpened, failures };
}

async function checkSecurityHeaders(baseUrl) {
  const response = await fetch(`${baseUrl}/login`);
  assert.equal(response.status, 200, 'GET /login should return 200');
  const html = await response.text();
  const csp = response.headers.get('content-security-policy') || '';
  const scriptSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('script-src')) || '';
  assert.ok(scriptSrc.length > 0, `CSP is missing script-src: ${csp}`);
  assert.ok(!scriptSrc.includes("'unsafe-inline'"), `script-src must not allow 'unsafe-inline': ${scriptSrc}`);
  assert.ok(
    !/<script(?![^>]*\bsrc=)[^>]*>/i.test(html),
    'index.html must not contain inline <script> blocks (CSP script-src does not allow them)',
  );
  assert.ok(html.includes('<script src="/theme-init.js"></script>'), 'index.html must load the theme bootstrap from /theme-init.js');
  const themeInit = await fetch(`${baseUrl}/theme-init.js`);
  assert.equal(themeInit.status, 200, 'GET /theme-init.js should return 200');
  assert.match(themeInit.headers.get('content-type') || '', /^text\/javascript\b/, 'theme-init.js must be served as JavaScript');
}

async function main() {
  const server = await startServer();
  let browser = null;
  try {
    await checkSecurityHeaders(server.baseUrl);
    browser = await launchBrowser();
    const account = await registerStudentThroughUi({ browser, server, baseUrl: server.baseUrl });
    const results = [];
    for (const loggedIn of [false, true]) {
      for (const theme of THEMES) {
        results.push(await sweepRoutes({
          browser,
          baseUrl: server.baseUrl,
          theme,
          loggedIn,
          storageState: loggedIn ? account.storageState : undefined,
        }));
      }
    }

    const failures = results.flatMap((result) => result.failures);
    const routesOpened = results.reduce((total, result) => total + result.routesOpened, 0);
    if (failures.length > 0) {
      console.error(`UI smoke test failed (${failures.length} failing route visits out of ${ROUTES.length * results.length}):\n`);
      console.error(failures.join('\n\n'));
      console.error(`\nTest account: ${account.username} (temp DB: ${server.databasePath})`);
      process.exitCode = 1;
      return;
    }
    console.log(`UI smoke test passed: ${routesOpened} route visits (${ROUTES.length} routes x ${THEMES.length} themes x signed out/in) at ${VIEWPORT.width}px, 0 console errors, 0 uncaught exceptions, 0 blank pages.`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    await server.stop();
  }
}

main().catch((error) => {
  console.error(error?.stack || String(error));
  process.exitCode = 1;
});
