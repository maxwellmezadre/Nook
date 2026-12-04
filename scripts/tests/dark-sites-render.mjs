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
  await page.click('#showDrawer');
  await page.click('#loadPhoto');
  await page.waitForFunction(() => document.querySelector('#lazyImg').naturalWidth > 0);
  // A size change is seen after layout in one frame and marked in the next.
  await page.evaluate(() => new Promise((r) => { const f = (n) => (n ? requestAnimationFrame(() => f(n - 1)) : r()); f(4); }));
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
  // Dark Reader keeps vivid backgrounds anyway, so the text tells whether the marker kept the area.
  is('#lateVivid text (added after load: marked and kept)', await fg('#lateVivid'), 'rgb(255, 255, 255)');
  is('#yellowBtn text (kept)', await fg('#yellowBtn'), 'rgb(15, 17, 17)');
  const kept = (sel) => page.$eval(sel, (e) => e.hasAttribute('data-nook-keep'));
  // Marked while hidden, then shown: its content box stays empty (padding sizes it), its border box grows.
  is('#hiddenIcon kept once shown (a 24 px icon is no picture area)', await kept('#hiddenIcon'), false);
  above('#hiddenIcon text', await fg('#hiddenIcon'), 0.6);
  for (const sel of ['#oklchBrand', '#labBrand', '#p3Brand']) {
    is(`${sel} kept (a vivid colour in a modern syntax is a brand)`, await kept(sel), true);
    is(`${sel} text`, await fg(sel), 'rgb(17, 17, 17)');
  }
  // Text laid over an <img> that covers its card keeps its colour, as on a background picture.
  is('#photoCard kept (an img covers it)', await kept('#photoCard'), true);
  is('#photoTitle text (over the photo)', await fg('#photoTitle'), 'rgb(15, 17, 17)');
  is('#widthTile kept (100% auto, and the picture is as tall as the tile)', await kept('#widthTile'), true);
  is('#widthTitle text', await fg('#widthTitle'), 'rgb(15, 17, 17)');
  is('#stripTile kept (100% auto, a strip that leaves most of the box bare)', await kept('#stripTile'), false);
  is('#lazyCard kept (its img covers it once loaded)', await kept('#lazyCard'), true);
  is('#lazyTitle text', await fg('#lazyTitle'), 'rgb(15, 17, 17)');
  is('#productCard kept (its img covers only part of it)', await kept('#productCard'), false);
  is('#gradHeader kept (a gradient of vivid colours is a brand)', await kept('#gradHeader'), true);
  is('#gradSearch background (inside the brand: as designed)', await bg('#gradSearch'), 'rgb(255, 255, 255)');
  is('#softGrad kept (a gradient of light greys is no brand)', await kept('#softGrad'), false);
  is('#highlight kept (a vivid gradient sized to a thin underline is no brand)', await kept('#highlight'), false);
  above('#highlight text (the colour Dark Reader gives #333)', await fg('#highlight'), 0.4);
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
  // Its colour is an inline variable, its use in the sheet read later: Dark Reader reads the
  // inline style again once the sheet gives the variable its type (patch P5).
  is('late page #loyalty background (a vivid inline variable)', await late.$eval('#loyalty', (e) => getComputedStyle(e).backgroundColor), 'rgb(230, 0, 99)');
  if (!(await late.$eval('#loyalty', (e) => e.hasAttribute('data-nook-brand')))) fails.push('late page: #loyalty not marked as a brand');

  // Detector, hint and painted signal. Each page loads through a stand-in for Nook's bridge. It
  // answers config with "detect" and the verdict Nook has cached for the site (opts.verdict), or
  // opts.reply; at once, or when the test calls __reply(). It leaves opts.hint in the document-start
  // buffer and records what the page posts. On a verdict it switches the page as Nook does: on the
  // next task, and only when the verdict changes how the page looks, so a cached verdict that still
  // holds switches nothing. It counts the detector's reads, so the test waits for the last one
  // rather than a fixed time. The scripts are inlined, not evaluated, because csp.html forbids eval.
  const stub = (opts) => `const opts = ${JSON.stringify(opts)};
    const log = globalThis.__log = { verdicts: [], reads: 0, switches: 0, switching: 0, painted: 0, configs: 0 };
    // Each read adopts, for its own task, a sheet that holds every transition still.
    const adopted = Object.getOwnPropertyDescriptor(Document.prototype, 'adoptedStyleSheets');
    const still = (list) => list.some((s) => s.cssRules[0]?.cssText.includes('transition: none'));
    Object.defineProperty(Document.prototype, 'adoptedStyleSheets', { ...adopted, set(v) {
      if (still(v) && !still(adopted.get.call(this))) log.reads++;
      adopted.set.call(this, v);
    } });
    const replied = opts.waitForReply ? new Promise((r) => { globalThis.__reply = r; }) : Promise.resolve();
    globalThis.webkit = {
      buffers: opts.hint ? { nookDarkSites: { asUTF16String: () => JSON.stringify(opts.hint) } } : {},
      messageHandlers: { nookDarkSites: { postMessage(m) {
        if (m.type === 'config') log.configs++;
        if (m.type === 'config') return replied.then(() => ({ mode: 'detect', verdict: opts.verdict || null, fixesCSS: '', ...opts.reply }));
        if (m.type === 'painted') log.painted++;
        if (m.type === 'verdict') {
          log.verdicts.push(m.value);
          const on = m.value === 'light';
          if (on !== document.documentElement.hasAttribute('data-nook-dark')) {
            log.switches++;
            log.switching++;
            setTimeout(() => __nookDarkSites.setMode(on ? 'on' : 'off').then(() => log.switching--));
          }
        }
        return Promise.resolve();
      } } } };`;
  const atStart = ';\n__log.darkAtStart = document.documentElement.hasAttribute("data-nook-dark");';
  const detected = {};
  const open = async (name, file, opts = {}) => {
    const p = detected[name] = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
    p.on('pageerror', (e) => fails.push(`${name} page error: ${e.message}`));
    await p.route(/^https:\/\/(nook|other)\.example\//, (route) =>
      route.fulfill({ path: root + 'scripts/tests/fixtures/dark-sites/' + new URL(route.request().url()).pathname.slice(1) }));
    await p.addInitScript({ content: atDocumentStart(stub(opts) + scripts.join('\n;\n') + atStart) });
    await p.goto('https://nook.example/' + file);
  };
  const frames = (name, n) => detected[name].evaluate((n) => new Promise((r) => { const f = (k) => (k ? requestAnimationFrame(() => f(k - 1)) : r()); f(n); }), n);
  // The detector is done once Nook has switched the page (a switch ends it) or its last read has
  // run: three on a first visit (DOMContentLoaded, load, a second later), one at load when cached.
  const settled = (name, reads) => detected[name].waitForFunction((reads) =>
    (__log.switches && !__log.switching) || __log.reads >= reads, reads, { timeout: 10000 })
    .catch(() => fails.push(`${name}: the detector stopped before its read number ${reads}`));
  const firstVisits = ['dark.html', 'scheme.html', 'marca-viva.html', 'csp.html', 'transition.html', 'scrim.html', 'backdrop.html', 'hero.html', 'dark-wrapper.html'];
  await Promise.all([
    ...firstVisits.map((file) => open(file, file)),
    ...[['cached light', 'light.html', 'light'], ['cached light, now dark', 'dark.html', 'light'], ['cached dark, now light', 'light.html', 'dark']]
      .map(([name, file, verdict]) => open(name, file, { verdict, hint: { host: 'nook.example', mode: 'detect', verdict, fixesCSS: '' } })),
  ]);
  await Promise.all([
    ...firstVisits.map((file) => settled(file, 3)),
    ...['cached light', 'cached light, now dark', 'cached dark, now light'].map((name) => settled(name, 1)),
  ]);
  const logOf = (name) => detected[name].evaluate(() => globalThis.__log);
  const verdictsFor = (file) => detected[file].evaluate(() => JSON.stringify(globalThis.__log.verdicts));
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
  // html and body see-through: the canvas they show counts once, against the first screen.
  is('hero.html verdicts (a vivid hero over a see-through root, white below)', await verdictsFor('hero.html'), '["light"]');
  is('dark-wrapper.html verdicts (a dark wrapper over a see-through root)', await verdictsFor('dark-wrapper.html'), '["dark"]');
  is('marca-viva.html reads (DOMContentLoaded, load and a second later; one post)', (await logOf('marca-viva.html')).reads, 3);

  // A cached verdict, given at document start as Nook gives it: darkened or not from the start, read
  // once at load, posted only when it changed.
  is('cached light: verdicts (still light: nothing posted)', await verdictsFor('cached light'), '[]');
  is('cached light: reads', (await logOf('cached light')).reads, 1);
  is('cached light: darkened from the start', (await logOf('cached light')).darkAtStart, true);
  is('cached light: data-nook-dark', await hasDarkAttr('cached light'), true);
  is('cached light, now dark: verdicts', await verdictsFor('cached light, now dark'), '["dark"]');
  is('cached light, now dark: data-nook-dark (switched off)', await hasDarkAttr('cached light, now dark'), false);
  is('cached dark, now light: darkened from the start', (await logOf('cached dark, now light')).darkAtStart, false);
  is('cached dark, now light: verdicts', await verdictsFor('cached dark, now light'), '["light"]');
  is('cached dark, now light: data-nook-dark (switched on)', await hasDarkAttr('cached dark, now light'), true);
  // Only the browser's own pageshow (back from the back-forward cache) asks again; a page's does not.
  is('a pageshow the page dispatches asks nothing', await detected['cached light'].evaluate(() => {
    const before = __log.configs;
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    return __log.configs - before;
  }), 0);

  // The document-start hint (WebKit 27 buffers): used only when it is for this page's site, before
  // the reply; a reply that differs wins. The painted signal: once, from the main frame, after the
  // config is applied (from the hint or the reply) and the page has painted.
  const hint = (host, mode) => ({ host, mode, verdict: null, fixesCSS: '' });
  await Promise.all([
    open('hint', 'light.html', { hint: hint('nook.example', 'on'), waitForReply: true, reply: { mode: 'on' } }),
    open('hint for another site', 'light.html', { hint: hint('other.example', 'on'), waitForReply: true, reply: { mode: 'on' } }),
    open('hint, reply differs', 'light.html', { hint: hint('nook.example', 'on'), waitForReply: true, reply: { mode: 'off' } }),
    open('hint in a frame', 'frames.html', { hint: hint('nook.example', 'on'), waitForReply: true, reply: { mode: 'on' } }),
  ]);
  for (const name of Object.keys(detected).filter((n) => n.startsWith('hint'))) {
    await detected[name].waitForFunction(() => document.readyState === 'complete');
    await frames(name, 4);
  }
  const before = {};
  for (const name of ['hint', 'hint for another site', 'hint, reply differs']) before[name] = await logOf(name);
  is('hint: darkened at document start', before['hint'].darkAtStart, true);
  below('hint: body background before the reply', await detected['hint'].$eval('body', (e) => getComputedStyle(e).backgroundColor), 0.05);
  is('hint: painted before the reply', before['hint'].painted, 1);
  is('hint for another site: darkened at document start', before['hint for another site'].darkAtStart, false);
  is('hint for another site: painted before the reply (nothing applied yet)', before['hint for another site'].painted, 0);
  is('hint, reply differs: darkened at document start', before['hint, reply differs'].darkAtStart, true);
  const otherSite = await (await detected['hint in a frame'].$('#frame')).contentFrame();
  const frameLog = await otherSite.evaluate(() => globalThis.__log);
  is('hint in a frame: the frame (another site) darkened at document start, by its top site', frameLog.darkAtStart, true);
  is('hint in a frame: the frame never says painted', frameLog.painted, 0);
  is('hint in a frame: the main frame says painted', (await logOf('hint in a frame')).painted, 1);
  // A frame with no viewport (display: none) is left alone until it shows.
  const hiddenFrame = await (await detected['hint in a frame'].$('#hidden')).contentFrame();
  const hiddenDark = () => hiddenFrame.evaluate(() => document.documentElement.hasAttribute('data-nook-dark'));
  is('hint in a frame: a hidden frame is not darkened', await hiddenDark(), false);
  await detected['hint in a frame'].evaluate(() => { document.getElementById('hidden').style.display = 'block'; });
  await hiddenFrame.waitForFunction(() => document.documentElement.hasAttribute('data-nook-dark'), null, { timeout: 3000 }).catch(() => {});
  is('hint in a frame: the frame is darkened once shown', await hiddenDark(), true);
  for (const name of ['hint', 'hint for another site', 'hint, reply differs']) {
    await detected[name].evaluate(() => __reply());
    await detected[name].waitForFunction(() => __log.painted > 0).catch(() => {});
    await frames(name, 2);
  }
  is('hint: data-nook-dark after an agreeing reply', await hasDarkAttr('hint'), true);
  is('hint: painted once', (await logOf('hint')).painted, 1);
  is('hint for another site: data-nook-dark after the reply', await hasDarkAttr('hint for another site'), true);
  is('hint for another site: painted once, after the reply', (await logOf('hint for another site')).painted, 1);
  is('hint, reply differs: data-nook-dark after the reply', await hasDarkAttr('hint, reply differs'), false);

  // Nook switches a page live by calling setMode in every frame. A frame with no viewport keeps the
  // last switch, not the config it started with, and applies it only once it shows.
  const pageHint = (verdict) => ({ host: 'nook.example', mode: 'detect', verdict, fixesCSS: '' });
  await Promise.all([
    open('switched off while hidden', 'frames.html', { hint: pageHint(null) }),
    open('switched on while hidden', 'frames.html', { verdict: 'dark', hint: pageHint('dark') }),
  ]);
  await Promise.all([settled('switched off while hidden', 3), settled('switched on while hidden', 1)]);
  const liveSwitch = (name, mode) => Promise.all(detected[name].frames().map((f) => f.evaluate((m) => { __nookDarkSites.setMode(m); }, mode)));
  const hiddenOf = async (name) => (await detected[name].$('#hidden')).contentFrame();
  const darkIn = (f) => f.evaluate(() => document.documentElement.hasAttribute('data-nook-dark'));
  const show = async (name) => {
    await detected[name].evaluate(() => { document.getElementById('hidden').style.display = 'block'; });
    await frames(name, 6);
  };
  const offFrame = await hiddenOf('switched off while hidden'), onFrame = await hiddenOf('switched on while hidden');
  await liveSwitch('switched off while hidden', 'off');
  await liveSwitch('switched on while hidden', 'on');
  await frames('switched off while hidden', 2);
  await frames('switched on while hidden', 2);
  is('switched on while hidden: the hidden frame is not darkened yet', await darkIn(onFrame), false);
  await show('switched off while hidden');
  await show('switched on while hidden');
  is('switched off while hidden: the frame stays light once shown (its page is off)', await darkIn(offFrame), false);
  is('switched on while hidden: the frame is darkened once shown (its page is on)', await darkIn(onFrame), true);
} finally {
  await browser.close();
}
if (fails.length) {
  console.error('dark-sites-render: FAIL\n  ' + fails.join('\n  '));
  process.exit(1);
}
console.log('dark-sites-render: ok');
