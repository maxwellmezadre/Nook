// Renders fixtures/dark-sites/marca-viva.html in Playwright's WebKit with darkreader.js and
// dark-sites.js in the page and its iframe, turns them on, and checks which areas turn dark and
// which keep the site's own colours. Saves a screenshot under $TMPDIR for a person to look at.
//   node scripts/tests/dark-sites-render.mjs
// Needs the Playwright CLI under /opt/homebrew (for playwright-core) and its WebKit 2359.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const modules = '/opt/homebrew/lib/node_modules/@playwright/cli/node_modules/';
const exe = path.join(os.homedir(), 'Library/Caches/ms-playwright/webkit-2359/pw_run.sh');
let webkit;
try { ({ webkit } = createRequire(modules)('playwright-core')); } catch {
  console.error(`dark-sites-render: playwright-core not found under ${modules} (install the Playwright CLI with Homebrew's npm)`);
  process.exit(1);
}
if (!fs.existsSync(exe)) {
  console.error(`dark-sites-render: Playwright WebKit not found at ${exe}`);
  process.exit(1);
}

const root = new URL('../..', import.meta.url).pathname;
const res = root + 'Packages/NookTweaks/Sources/NookTweaks/Resources/';
const scripts = ['darkreader.js', 'dark-sites.js'].map((f) => fs.readFileSync(res + f, 'utf8'));
const shot = path.join(process.env.TMPDIR || os.tmpdir(), 'nook-dark-sites-render.png');

// Relative luminance of an rgb() or rgba() string.
function lum(s) {
  const [r, g, b] = s.match(/[\d.]+/g).slice(0, 3).map((v) => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const fails = [];
const is = (what, got, want) => { if (got !== want) fails.push(`${what}: ${got}, expected ${want}`); };
const below = (what, got, max) => { if (!(lum(got) < max)) fails.push(`${what}: ${got} (luminance ${lum(got).toFixed(3)}), expected below ${max}`); };
const above = (what, got, min) => { if (!(lum(got) > min)) fails.push(`${what}: ${got} (luminance ${lum(got).toFixed(3)}), expected above ${min}`); };

// Playwright's init scripts run before <html> exists; Nook's document-start scripts run once it does.
const atDocumentStart = (code) => `function start() {\n${code}\n}
  if (document.documentElement) start();
  else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); start(); } }).observe(document, { childList: true });`;

const browser = await webkit.launch({ executablePath: exe });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  page.on('pageerror', (e) => fails.push(`page error: ${e.message}`));
  await page.goto('file://' + root + 'scripts/tests/fixtures/dark-sites/marca-viva.html');
  const frame = await (await page.$('#frame')).contentFrame();
  for (const f of [page.mainFrame(), frame]) {
    for (const content of scripts) await f.addScriptTag({ content });
    await f.evaluate(() => globalThis.__nookDarkSites.setMode('on'));
  }
  await page.waitForTimeout(500);   // Dark Reader analyses the tile's picture asynchronously
  await page.click('#addLate');
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.screenshot({ path: shot });
  console.log('screenshot:', shot);

  const bg = (sel) => page.$eval(sel, (e) => getComputedStyle(e).backgroundColor);
  const fg = (sel) => page.$eval(sel, (e) => getComputedStyle(e).color);
  is('#header background', await bg('#header'), 'rgb(255, 230, 0)');
  is('#brandName text (inherited from the page: its own colour)', await fg('#brandName'), 'rgb(17, 17, 17)');
  is('#search background (inside the brand: as designed)', await bg('#search'), 'rgb(255, 255, 255)');
  is('#search text', await fg('#search'), 'rgb(51, 51, 51)');
  below('#menu background (a menu over the page turns dark)', await bg('#menu'), 0.1);
  above('#item text', await fg('#item'), 0.6);
  below('#suggest background (an overlay with no colour of its own)', await bg('#suggest'), 0.1);
  above('#suggestItem text', await fg('#suggestItem'), 0.6);
  is('#promo background (vivid inside the menu: kept)', await bg('#promo'), 'rgb(52, 131, 250)');
  is('#promo text', await fg('#promo'), 'rgb(255, 255, 255)');
  below('body background', await bg('body'), 0.05);
  below('#card background', await bg('#card'), 0.1);
  is('#yellowBtn background', await bg('#yellowBtn'), 'rgb(255, 216, 20)');
  above('#bullet text (a small picture bullet is not a picture area)', await fg('#bullet'), 0.6);
  is('#tileTitle text (text on a picture keeps its colour)', await fg('#tileTitle'), 'rgb(15, 17, 17)');
  below('#late background (added after load)', await bg('#late'), 0.1);
  is('#lateVivid background', await bg('#lateVivid'), 'rgb(255, 122, 0)');
  below('iframe body background', await frame.$eval('body', (e) => getComputedStyle(e).backgroundColor), 0.05);

  // Off leaves no mark behind (data-nook-dark belongs to setMode).
  await page.evaluate(() => globalThis.__nookDarkSites.setMode('off'));
  const left = await page.$$eval('*', (all) => all.flatMap((e) => e.getAttributeNames().filter((a) => a.startsWith('data-nook-'))));
  if (left.length) fails.push(`after off: ${left.join(', ')} still on the page`);
  is('#header background after off', await bg('#header'), 'rgb(255, 230, 0)');
  is('#card background after off', await bg('#card'), 'rgb(255, 255, 255)');

  // Document start, as in Nook: Dark Reader's loading fallback paints every body child dark until
  // it has read the cross-origin sheet (slowly, through the fetch method), which ends after load.
  const late = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  late.on('pageerror', (e) => fails.push(`late page error: ${e.message}`));
  await late.route(/^https:\/\/(cdn\.)?nook\.example\//, async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    if (file === 'slow.js') return setTimeout(() => route.fulfill({ body: '', contentType: 'text/javascript' }), 800);
    route.fulfill({ path: root + 'scripts/tests/fixtures/dark-sites/' + file, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await late.addInitScript({ content: `const sources = ${JSON.stringify(scripts)};\n` + atDocumentStart(`
      sources.forEach((s) => (0, eval)(s));
      DarkReader.setFetchMethod((url) => new Promise((r) => setTimeout(r, 1500)).then(() => fetch(url)));
      addEventListener('load', () => { window.fallbackAtLoad = !!document.querySelector('.darkreader--fallback')?.textContent; });
      __nookDarkSites.setMode('on');`) });
  await late.goto('https://nook.example/late-brand.html');
  await late.waitForFunction(() => document.querySelector('.darkreader--fallback')?.textContent === '', null, { timeout: 10000 });
  await late.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  if (!(await late.evaluate(() => window.fallbackAtLoad))) fails.push('late page: the fallback was gone by load, so this case tests nothing');
  if (!(await late.$eval('#header', (e) => e.hasAttribute('data-nook-brand')))) fails.push('late page: #header not marked once the fallback emptied');
  is('late page #search background', await late.$eval('#search', (e) => getComputedStyle(e).backgroundColor), 'rgb(255, 255, 255)');

  // Detector: each page loads in "detect" mode with no verdict, through a stand-in for Nook's
  // bridge that records the verdicts posted and, on the next task, switches the page as Nook does:
  // only when the verdict changes how it looks. The scripts are inlined, not evaluated, because
  // csp.html forbids eval.
  const stub = `const verdicts = globalThis.__verdicts = [];
    globalThis.webkit = { messageHandlers: { nookDarkSites: { postMessage(m) {
      if (m.type === 'config') return Promise.resolve({ mode: 'detect', verdict: null, fixesCSS: '' });
      if (m.type === 'verdict') {
        verdicts.push(m.value);
        const on = m.value === 'light';
        if (on !== document.documentElement.hasAttribute('data-nook-dark')) setTimeout(() => __nookDarkSites.setMode(on ? 'on' : 'off'));
      }
      return Promise.resolve();
    } } } };`;
  const detected = {};
  for (const file of ['dark.html', 'scheme.html', 'marca-viva.html', 'csp.html', 'transition.html', 'scrim.html', 'backdrop.html']) {
    const p = detected[file] = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
    p.on('pageerror', (e) => fails.push(`${file} page error: ${e.message}`));
    await p.route(/^https:\/\/nook\.example\//, (route) =>
      route.fulfill({ path: root + 'scripts/tests/fixtures/dark-sites/' + new URL(route.request().url()).pathname.slice(1) }));
    await p.addInitScript({ content: atDocumentStart(stub + scripts.join('\n;\n')) });
    await p.goto('https://nook.example/' + file);
    await p.waitForTimeout(1500);   // the last check runs a second after load
  }
  const verdictsFor = (file) => detected[file].evaluate(() => JSON.stringify(globalThis.__verdicts));
  const hasDarkAttr = (file) => detected[file].evaluate(() => document.documentElement.hasAttribute('data-nook-dark'));
  is('dark.html verdicts', await verdictsFor('dark.html'), '["dark"]');
  below('dark.html body background (left as is)', await detected['dark.html'].$eval('body', (e) => getComputedStyle(e).backgroundColor), 0.1);
  is('dark.html data-nook-dark', await hasDarkAttr('dark.html'), false);
  is('scheme.html verdicts (declares only the dark colour scheme)', await verdictsFor('scheme.html'), '["dark"]');
  is('marca-viva.html verdicts (read with the darkening off)', await verdictsFor('marca-viva.html'), '["light"]');
  is('marca-viva.html data-nook-dark (a light page stays darkened)', await hasDarkAttr('marca-viva.html'), true);
  is('csp.html verdicts (the adopted copies of the dark sheets are off too)', await verdictsFor('csp.html'), '["light"]');
  // A read leaves the darkened page as it was: same colours (so the copies keep their order), and
  // no transition started by the sheets going off and back on.
  const reread = (file, sels) => detected[file].evaluate((sels) => {
    const look = () => JSON.stringify(sels.map((s) => [getComputedStyle(document.querySelector(s)).backgroundColor, getComputedStyle(document.querySelector(s)).color]));
    const before = look(), verdict = __nookDarkSites.readPageVerdict();
    return JSON.stringify({ verdict, same: look() === before, running: document.getAnimations().length });
  }, sels);
  is('csp.html read again', await reread('csp.html', ['body', 'a', '.order', '.fixed']), '{"verdict":"light","same":true,"running":0}');
  is('transition.html verdicts (a fading background is read at its end)', await verdictsFor('transition.html'), '["light"]');
  is('transition.html read again', await reread('transition.html', ['body', 'h1']), '{"verdict":"light","same":true,"running":0}');
  is('scrim.html verdicts (a see-through scrim is looked through)', await verdictsFor('scrim.html'), '["light"]');
  is('backdrop.html verdicts (a backdrop with opacity is looked through)', await verdictsFor('backdrop.html'), '["light"]');
} finally {
  await browser.close();
}
if (fails.length) {
  console.error('dark-sites-render: FAIL\n  ' + fails.join('\n  '));
  process.exit(1);
}
console.log('dark-sites-render: ok');
