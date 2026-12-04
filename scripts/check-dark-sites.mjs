// Checks the dark-sites page helpers and that the vendored Dark Reader still carries Nook's patches.
//   node scripts/check-dark-sites.mjs
import { readFileSync } from 'fs';
import assert from 'assert';
import vm from 'vm';

const root = new URL('..', import.meta.url).pathname;
const res = root + 'Packages/NookTweaks/Sources/NookTweaks/Resources/';
const ctx = vm.createContext({}); vm.runInContext(readFileSync(res + 'dark-sites.js', 'utf8'), ctx);
const N = ctx.__nookDarkSites, S = N.SCOPE;
assert.equal(S, ':where(:not([data-nook-keep]))');   // the marker writes data-nook-keep (see dark-sites.js)
assert(N.isVivid(255, 230, 0));                       // Mercado Livre yellow #FFE600
assert(N.isVivid(255, 216, 20));                      // Amazon button #FFD814
assert(!N.isVivid(255, 255, 255) && !N.isVivid(245, 245, 245) && !N.isVivid(0, 0, 0));
assert(!N.isVivid(19, 25, 33));                       // Amazon navy #131921: dark, not vivid
assert(!N.isVivid(255, 230, 0, 0.5));                 // see-through
assert(N.fillsWithPicture('url("data:image/png;base64,a,b")', 'cover'));
assert(N.fillsWithPicture('linear-gradient(red, blue), url("x.jpg")', 'auto, contain'));
assert(N.fillsWithPicture('url("x.jpg")', '100% 120%'));
assert(!N.fillsWithPicture('url("bullet.svg")', 'auto'));               // a bullet or a sprite
assert(!N.fillsWithPicture('url("x.jpg")', '100%') && !N.fillsWithPicture('url("x.jpg")', '300px 200px'));
assert(!N.fillsWithPicture('url("x.jpg"), linear-gradient(red, blue)', 'auto, cover'));
// 100% one way and auto the other: as the picture's shape says.
const asked = [];
assert(N.fillsWithPicture('url("x.jpg")', '100% auto', (url, side) => (asked.push(url, side), true)));
assert.deepEqual(asked, ['x.jpg', 'width']);
assert(N.fillsWithPicture('url("y.jpg")', 'auto 100%', (url, side) => side === 'height'));
assert(!N.fillsWithPicture('url("x.jpg")', '100% auto', () => false) && !N.fillsWithPicture('url("x.jpg")', '50% auto', () => true));
assert(!N.fillsWithPicture('none', 'cover'));
// A gradient fills its box at auto (it has no size of its own); a picture does not. An underline does not.
assert(N.fillsBox('auto', true) && N.fillsBox('100% auto', true) && N.fillsBox('cover', false));
assert(!N.fillsBox('auto', false) && !N.fillsBox('100% 3.2px', true) && !N.fillsBox('50% 100%', true));
assert.equal(N.scopeSelector('a, b > c'), `a${S}, b > c${S}`);
assert.equal(N.scopeSelector('p::before'), `p${S}::before`);
assert.equal(N.scopeSelector('p:after'), `p${S}:after`);
assert.equal(N.scopeSelector('p:first-line'), `p${S}:first-line`);
assert.equal(N.scopeSelector('p:first-letter'), `p${S}:first-letter`);
assert.equal(N.scopeSelector('p::first-line'), `p${S}::first-line`);
assert.equal(N.scopeSelector(':is(a, b) span'), `:is(a, b) span${S}`);
assert.equal(N.scopeSelector('[data-x="a,b"]'), `[data-x="a,b"]${S}`);
assert.equal(N.scopeSelector('::placeholder'), `${S}::placeholder`);
assert.equal(N.scopeSelector('html, :root, body'), `html, :root, body${S}`);
assert.equal(N.scopeCSS('@media print { a { color: red } }'), `@media print { a${S} { color: red } }`);
assert.equal(N.scopeCSS('@keyframes k { from { color: red } } @font-face { font-family: x }'),
  '@keyframes k { from { color: red } } @font-face { font-family: x }');
assert.equal(N.scopeCSS('a{x:y}b,c{x:y}'), `a${S}{x:y}b${S},c${S}{x:y}`);
assert.equal(N.scopeCSS('@layer darkreader { html { x:y } a { x:y } ::selection { x:y } }'),
  `@layer darkreader { html { x:y } a${S} { x:y } ${S}::selection { x:y } }`);
assert.equal(N.scopeCSS('@layer a, b;'), '@layer a, b;');
for (const h of [':host', ':host(.x)', ':host-context(.dark)', ':host::before', ':host > :host(.y)']) assert.equal(N.scopeSelector(h), h);
assert.equal(N.scopeSelector(':host-context(.dark) a'), `:host-context(.dark) a${S}`);
assert.equal(N.pageVerdict([{r:255,g:255,b:255,a:1,weight:1}]), 'light');
assert.equal(N.pageVerdict([{r:24,g:26,b:27,a:1,weight:3},{r:255,g:255,b:255,a:1,weight:1}]), 'dark');
assert.equal(N.pageVerdict([]), 'light');
// Per-site fixes. Shopee paints its countdown box in the text colour (currentcolor, black), and
// Dark Reader turns that and the white digits light: the box takes the page's own colour back.
const siteFixes = JSON.parse(readFileSync(res + 'dark-sites-fixes.json', 'utf8'));
assert(siteFixes['amazon.com.br'].css.includes('mix-blend-mode: normal'));
assert(/^\.shopee-countdown-timer__number \{ background-color: var\(--nook-color, currentcolor\) !important; \}$/.test(siteFixes['shopee.com.br'].css));
const dr = readFileSync(res + 'darkreader.js', 'utf8');
assert(dr.includes('4.9.135') || readFileSync(res + 'DARKREADER-PATCHES.md', 'utf8').includes('4.9.135'));
assert.equal((dr.match(/__nookDarkSites\?\.isVivid/g) || []).length, 2, 'P1 in both colour functions');
assert(dr.includes('__nookDarkSites?.scopeSelector') && dr.includes('__nookDarkSites?.scopeCSS'), 'P2');
assert(!dr.includes('createOrUpdateScript("darkreader--proxy")'), 'P3');
assert(dr.includes('--nook-color: ${dec.sourceValue}'), 'P4');
assert(dr.includes('overrideInlineVarsOfTypes([...this.changedTypeVars])'), 'P5');
assert(!/dispatchEvent\(\s*new CustomEvent\("__darkreader__cleanUp"/.test(dr), 'P3 cleanUp');
const g = vm.createContext({});
vm.runInContext('globalThis.window = globalThis; globalThis.self = globalThis; globalThis.document = { hidden: false, addEventListener() {} }; globalThis.location = { hostname: "", href: "" }; globalThis.crypto = { randomUUID() { return "x"; } };', g);
vm.runInContext(dr, g);   // still parses and evaluates its top level
const proxy = readFileSync(res + 'darkreader-proxy.js', 'utf8');
assert(proxy.includes('data-nook-dark') && proxy.includes('__darkreader__inlineScriptsAllowed'));
assert(proxy.includes('__nookDarkSites__proxyPing'));
new vm.Script(proxy);
// The page-world proxy wraps nothing on a page that is not darkened, pinged or not. Once the page is
// darkened, Nook's ping wraps the prototypes, once, and tells Dark Reader it may use the proxy.
const proxyWorld = () => {
  const w = vm.createContext({ location: { hostname: 'example.com' } });
  vm.runInContext(`
    for (const n of ['CSSStyleSheet', 'Element', 'CustomElementRegistry', 'Document', 'ShadowRoot', 'CSSStyleDeclaration']) globalThis[n] = class {};
    CSSStyleDeclaration.prototype.setProperty = function setProperty() {};
    Object.defineProperty(Document.prototype, 'styleSheets', { get() { return []; }, configurable: true });
    globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
    const attrs = new Set(), on = {};
    globalThis.fired = [];
    globalThis.darken = () => attrs.add('data-nook-dark');
    globalThis.ping = () => document.dispatchEvent(new CustomEvent('__nookDarkSites__proxyPing'));
    globalThis.document = { documentElement: { hasAttribute: (a) => attrs.has(a) },
      addEventListener: (t, f) => (on[t] ||= []).push(f), removeEventListener() {},
      dispatchEvent: (e) => { fired.push(e.type); (on[e.type] || []).forEach((f) => f(e)); return true; } };`, w);
  w.native = w.CSSStyleDeclaration.prototype.setProperty;
  w.wrapped = () => w.CSSStyleDeclaration.prototype.setProperty !== w.native;
  return w;
};
const off = proxyWorld(), sheetsGetter = Object.getOwnPropertyDescriptor(off.Document.prototype, 'styleSheets').get;
vm.runInContext(proxy, off);
off.ping();
assert(!off.wrapped() && Object.getOwnPropertyDescriptor(off.Document.prototype, 'styleSheets').get === sheetsGetter,
  'proxy: prototypes untouched while the page is not darkened');
assert(!off.fired.includes('__darkreader__inlineScriptsAllowed'), 'proxy: says nothing while the page is not darkened');
off.darken(); off.ping();
const wrapped = off.CSSStyleDeclaration.prototype.setProperty;
assert(off.wrapped() && Object.getOwnPropertyDescriptor(off.Document.prototype, 'styleSheets').get !== sheetsGetter,
  'proxy: wraps once the darkened page pings');
assert(off.fired.includes('__darkreader__inlineScriptsAllowed'), 'proxy: tells Dark Reader on the ping');
off.fired.length = 0; off.ping();
assert(off.CSSStyleDeclaration.prototype.setProperty === wrapped && off.fired.includes('__darkreader__inlineScriptsAllowed'),
  'proxy: wraps only once, and answers every ping');
// The engine's world may run first and darken the page before this script listens: it wraps at once.
const early = proxyWorld();
early.darken();
vm.runInContext(proxy, early);
assert(early.wrapped() && early.fired.includes('__darkreader__inlineScriptsAllowed'), 'proxy: wraps at once on a page already darkened');
console.log('check-dark-sites: ok');
