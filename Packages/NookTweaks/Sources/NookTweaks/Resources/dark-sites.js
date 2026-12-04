// Dark sites: helpers shared by the page script and the patched Dark Reader (darkreader.js),
// then the runtime that turns Dark Reader on and off. The helpers are pure (no DOM), and the
// runtime touches nothing until called or answered by Nook, so scripts/check-dark-sites.mjs
// runs this file in a bare node vm.
(function () {
  // Keeps an element out of Dark Reader's rules. The marker below writes data-nook-keep on every
  // element whose nearest mark is a brand or a picture area, so the test is on the element alone.
  const SCOPE = ':where(:not([data-nook-keep]))';

  // A brand colour: saturated, neither near-black nor near-white, and mostly opaque.
  function isVivid(r, g, b, a = 1) {
    if (a < 0.9) return false;
    const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255;
    const l = (max + min) / 2;
    const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
    return s >= 0.45 && l >= 0.30 && l <= 0.85;
  }

  // A picture area: big enough to carry text (short side), not the page's backdrop (share of the
  // viewport), and painted by a background picture that fills its box. Bullets, icons and sprites
  // fail one of these and are left to Dark Reader.
  const PICTURE_MIN_SIDE = 64, PICTURE_MAX_SHARE = 0.5;

  const full = (v) => /^[\d.]+%$/.test(v) && parseFloat(v) >= 100;

  // True when a layer's computed background-size fills its box: cover, contain or ≥ 100% both ways,
  // and auto too for a gradient, which has no size of its own.
  function fillsBox(size, gradient) {
    const [w, h = 'auto'] = size.split(' '), whole = (v) => full(v) || (gradient && v === 'auto');
    return size === 'cover' || size === 'contain' || (whole(w) && whole(h));
  }

  // True when a url() layer of these computed values is sized cover, contain or ≥ 100% both ways.
  // A layer sized 100% one way and auto the other fills the box only when the picture's shape does
  // (Amazon's tiles): covers(url, side) says, side being the one at 100% (by default it does not).
  function fillsWithPicture(backgroundImage, backgroundSize, covers = () => false) {
    const sizes = splitTop(backgroundSize);
    return splitTop(backgroundImage).some((layer, i) => {
      const size = sizes[i % sizes.length].trim(), [w, h = 'auto'] = size.split(' ');
      if (!layer.includes('url(')) return false;
      if (fillsBox(size, false)) return true;
      const url = /url\("(.*?)"\)/.exec(layer)?.[1];
      return !!url && ((full(w) && h === 'auto' && covers(url, 'width')) || (w === 'auto' && full(h) && covers(url, 'height')));
    });
  }

  // Index after the string or comment that starts at i, or i when none does.
  function skipQuoted(t, i) {
    const c = t[i];
    if (c === '"' || c === "'") {
      for (i++; i < t.length && t[i] !== c; i++) if (t[i] === '\\') i++;
      return i + 1;
    }
    if (c === '/' && t[i + 1] === '*') {
      const e = t.indexOf('*/', i + 2);
      return e < 0 ? t.length : e + 2;
    }
    return i;
  }

  // Splits on commas outside (), [] and strings.
  function splitTop(sel) {
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < sel.length;) {
      const j = skipQuoted(sel, i);
      if (j !== i) { i = j; continue; }
      const c = sel[i];
      if (c === '\\') i++;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) { parts.push(sel.slice(start, i)); start = i + 1; }
      i++;
    }
    parts.push(sel.slice(start));
    return parts;
  }

  // Index of the first pseudo-element in one selector, or -1.
  function pseudoElementAt(sel) {
    let depth = 0;
    for (let i = 0; i < sel.length;) {
      const j = skipQuoted(sel, i);
      if (j !== i) { i = j; continue; }
      const c = sel[i];
      if (c === '\\') i++;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ':' && depth === 0) {
        if (sel[i + 1] === ':') return i;
        if (/^:(before|after|first-line|first-letter)(?![\w-])/i.test(sel.slice(i))) return i;
      }
      i++;
    }
    return -1;
  }

  // html or :root alone (with classes, attributes, pseudo-classes), never with a combinator.
  const ROOT = /^(?:html|:root)(?![\w-])(?:[.#:\[][^\s>+~]*)*$/i;

  // WebKit never matches :host combined with :where(), so a rightmost :host compound stays as it is.
  function rightmostIsHost(text) {
    let depth = 0, start = 0;
    for (let i = 0; i < text.length;) {
      const j = skipQuoted(text, i);
      if (j !== i) { i = j; continue; }
      const c = text[i];
      if (c === '\\') i++;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (depth === 0 && (c === ' ' || c === '>' || c === '+' || c === '~' || c === '\t' || c === '\n')) start = i + 1;
      i++;
    }
    return /^:host(?![\w-])|^:host-context\(/i.test(text.slice(start));
  }

  function scopeOne(piece) {
    const text = piece.trim();
    if (!text || ROOT.test(text) || rightmostIsHost(text)) return piece;
    const lead = piece.length - piece.trimStart().length;
    const end = lead + text.length;
    const pe = pseudoElementAt(text);
    const at = pe < 0 ? end : lead + pe;
    return piece.slice(0, at) + SCOPE + piece.slice(at);
  }

  function scopeSelector(selectorList) {
    return splitTop(selectorList).map(scopeOne).join(',');
  }

  // Index of the "}" that closes the block whose "{" is at open.
  function blockEnd(t, open) {
    let depth = 0;
    for (let i = open; i < t.length;) {
      const j = skipQuoted(t, i);
      if (j !== i) { i = j; continue; }
      if (t[i] === '\\') i++;
      else if (t[i] === '{') depth++;
      else if (t[i] === '}' && --depth === 0) return i;
      i++;
    }
    return t.length;
  }

  // Scopes the style rules of a simple stylesheet; @media, @supports and @layer are entered, other at-rules kept.
  function scopeCSS(css) {
    let out = '', start = 0, parenDepth = 0;
    for (let i = 0; i < css.length;) {
      const j = skipQuoted(css, i);
      if (j !== i) { i = j; continue; }
      const c = css[i];
      if (c === '\\') i++;
      else if (c === '(' || c === '[') parenDepth++;
      else if (c === ')' || c === ']') parenDepth--;
      else if (c === ';' && parenDepth === 0) { out += css.slice(start, i + 1); start = i + 1; }
      else if (c === '{') {
        const prelude = css.slice(start, i), close = blockEnd(css, i);
        const body = css.slice(i + 1, close);
        const at = prelude.trim();
        if (/^@(media|supports|layer)(?![\w-])/i.test(at)) out += prelude + '{' + scopeCSS(body) + css.slice(close, close + 1);
        else if (at[0] === '@') out += prelude + '{' + body + css.slice(close, close + 1);
        else out += scopeSelector(prelude) + '{' + body + css.slice(close, close + 1);
        i = start = close + 1;
        continue;
      }
      i++;
    }
    return out + css.slice(start);
  }

  // "light" when the weighted relative luminance of the see-through-filtered samples is above 0.5.
  function pageVerdict(samples) {
    const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    let sum = 0, weights = 0;
    for (const { r, g, b, a, weight } of samples) {
      if (a < 0.5) continue;
      sum += weight * (0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b));
      weights += weight;
    }
    return weights > 0 && sum / weights <= 0.5 ? 'dark' : 'light';
  }

  // Dark Reader's defaults: background #181a1b, text #e8e6e3.
  const THEME = { mode: 1, brightness: 100, contrast: 100, sepia: 0, grayscale: 0 };
  const fixes = { url: [], invert: [], css: '', ignoreInlineStyle: [], ignoreImageAnalysis: [], ignoreCSSUrl: [] };
  // A kept area inherits the darkened text colour and the dark color-scheme from the page around
  // it, so its topmost element gets the page's own back. --nook-color comes from patch P4; with no
  // page rule up the tree the page's colour was the default black. An overlay inside a kept area
  // would inherit that dark colour onto its darkened background, so it gets Dark Reader's text
  // colour and the dark scheme instead. Zero specificity: any rule on the element itself still wins.
  const KEEP_CSS = ':where([data-nook-keep]:not([data-nook-keep] > *)) { color: var(--nook-color, #000); color-scheme: light; }\n' +
    ':where([data-nook-keep] [data-nook-overlay]) { color: #e8e6e3; color-scheme: dark; }\n';
  // Present only in Nook's isolated world; a test page drives setMode without it.
  const bridge = globalThis.webkit?.messageHandlers?.nookDarkSites;
  let darkened = false, cspChecked = false;

  // True when the page's CSP forbids <style> elements: WebKit applies it to this world too, and
  // a blocked style element gets no sheet.
  function inlineStylesBlocked() {
    const probe = document.createElement('style');
    document.documentElement.appendChild(probe);
    const blocked = !probe.sheet;
    probe.remove();
    return blocked;
  }

  // Constructed sheets are not bound by CSP, so each Dark Reader style gets one, adopted by the
  // document and kept in step with the element. The elements get a type WebKit does not parse, so
  // they never reach the CSP check (no console error, no violation report to the site). Dark
  // Reader darkens the page's own adopted sheets, so in this world document.adoptedStyleSheets
  // leaves these out. Only this world sees the changed prototypes.
  // shortcut: styles in shadow roots stay blocked, and a page that replaces its adoptedStyleSheets
  // drops these; extend if a strict-CSP site needs either.
  function adoptBlockedStyles() {
    const own = (o, p) => Object.getOwnPropertyDescriptor(o, p);
    const sheetOf = own(HTMLStyleElement.prototype, 'sheet'), text = own(Node.prototype, 'textContent');
    const adopted = own(Document.prototype, 'adoptedStyleSheets'), create = Document.prototype.createElement;
    Document.prototype.createElement = function (name, options) {
      const el = create.call(this, name, options);
      if (el instanceof HTMLStyleElement) el.type = 'text/x-nook-dark';
      return el;
    };
    const made = new Map();   // Dark Reader style element -> its constructed sheet
    const nook = new WeakSet();   // every sheet made here, removed ones included
    const blocked = (n) => n instanceof HTMLStyleElement && n.classList.contains('darkreader') &&
      n.isConnected && n.getRootNode() === document && !sheetOf.get.call(n);
    const byPosition = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    // Ordered as the styles they stand for sit in the page, so the cascade is the one Dark Reader
    // builds: its base styles first, each sheet's override after that sheet's, the site fixes last.
    function mine() {
      for (const el of made.keys()) if (!el.isConnected) made.delete(el);
      return [...made.keys()].sort(byPosition).map((el) => made.get(el));
    }
    // The page's own adopted sheets, then these; written only when the list changes.
    function order() {
      const list = adopted.get.call(document), next = [...list.filter((s) => !nook.has(s)), ...mine()];
      if (next.length !== list.length || next.some((s, i) => s !== list[i])) adopted.set.call(document, next);
    }
    function constructed(el) {
      let s = made.get(el);
      if (!s) {
        s = new CSSStyleSheet();
        s.replaceSync(text.get.call(el));
        made.set(el, s);
        nook.add(s);
        order();
      }
      return s;
    }
    Object.defineProperty(HTMLStyleElement.prototype, 'sheet', { ...sheetOf, get() {
      return blocked(this) ? constructed(this) : sheetOf.get.call(this);
    } });
    Object.defineProperty(Node.prototype, 'textContent', { ...text, set(v) {
      text.set.call(this, v);
      if (blocked(this)) constructed(this).replaceSync(text.get.call(this));
    } });
    Object.defineProperty(Document.prototype, 'adoptedStyleSheets', { ...adopted,
      get() { return adopted.get.call(this).filter((s) => !nook.has(s)); },
      set(v) {
        const page = [...v].filter((s) => !nook.has(s));
        adopted.set.call(this, this === document ? [...page, ...mine()] : page);
      } });
    // Adopts styles that are inserted but never read, and follows moves and removals.
    new MutationObserver((records) => {
      for (const r of records) r.addedNodes.forEach((n) => { if (blocked(n)) constructed(n); });
      order();
    }).observe(document, { childList: true, subtree: true });
  }

  // One computed colour as sRGB bytes and alpha. rgb() and rgba() are read as they are; any other
  // syntax (oklch(), lab(), color(display-p3 ...), as Tailwind v4 writes them) is painted on one
  // canvas pixel, which maps it into sRGB.
  let pixel = null;
  function rgbaOf(color) {
    const c = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(color);
    if (c) return { r: +c[1], g: +c[2], b: +c[3], a: c[4] === undefined ? 1 : +c[4] };
    pixel ||= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
    pixel.clearRect(0, 0, 1, 1);
    // A colour the canvas cannot read leaves the fill as it was: transparent, not the last colour.
    pixel.fillStyle = '#0000';
    pixel.fillStyle = color;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
    return { r, g, b, a: a / 255 };
  }

  // A computed background that is only gradients, those that fill the box all of vivid colours
  // (Shopee's orange header): a brand colour too. A picture layer, a stop that is not vivid, or no
  // gradient that fills the box (a highlight drawn under a line of text), and it is not.
  function vividGradient(image, size) {
    if (!image.includes('gradient(') || image.includes('url(')) return false;
    const sizes = splitTop(size);
    const stops = splitTop(image).filter((layer, i) => fillsBox(sizes[i % sizes.length].trim(), true))
      .join(',').match(/(?:rgba?|oklch|oklab|lab|lch|color)\([^()]*\)/g);
    return !!stops && stops.every((s) => { const c = rgbaOf(s); return isVivid(c.r, c.g, c.b, c.a); });
  }

  // A photo card's photo: a child <img> (or the one in a child <picture>) of an element that holds
  // more than the photo, so text may be laid over it (Amazon's tiles). Reads no layout.
  function photoOf(el) {
    if (el.childElementCount < 2) return null;
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) {
      if (c.localName === 'img') return c;
      if (c.localName === 'picture') return c.querySelector('img');
    }
    return null;
  }

  // Marca viva marker (design.md, "Marca viva", steps 2, 4 and 5). Each element gets at most one
  // mark: data-nook-brand (vivid background), data-nook-picture (background picture, photo card) or
  // data-nook-overlay (laid out over the page from inside a brand or picture area). The nearest
  // mark at or above an element decides, which CSS cannot say, so the marker also writes the
  // outcome, data-nook-keep, on every element whose nearest mark is a brand or a picture.
  const KEEP = 'data-nook-keep', BRAND = 'data-nook-brand', PICTURE = 'data-nook-picture', OVERLAY = 'data-nook-overlay';
  let stopMarking = null;

  const markOf = (el) => (el.hasAttribute(BRAND) ? BRAND : el.hasAttribute(PICTURE) ? PICTURE
    : el.hasAttribute(OVERLAY) ? OVERLAY : '');

  // The brand or picture area el sits in, or null when an overlay is nearer or there is none.
  function keptBy(el, decided) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const m = decided.has(p) ? decided.get(p) : markOf(p);
      if (m) return m === OVERLAY ? null : p;
    }
    return null;
  }

  function startMarker() {
    if (stopMarking) return;
    const trees = new Set(), checks = new Set(), candidates = new Set(), observed = new WeakSet();
    let frame = 0;
    const queue = (set, el) => {
      set.add(el);
      if (!frame) frame = requestAnimationFrame(pass);
    };

    // Natural height / width of background pictures by URL, loaded once (from the cache: the page
    // has painted them). The elements that asked before it was known are looked at again then.
    const shapes = new Map();
    function shapeOf(url, el) {
      let s = shapes.get(url);
      if (!s) {
        shapes.set(url, s = { waiting: new Set() });
        const img = new Image();
        img.onload = img.onerror = () => {
          if (img.naturalWidth) s.value = img.naturalHeight / img.naturalWidth;
          s.waiting.forEach((e) => queue(checks, e));
          s.waiting = null;
        };
        img.src = url;
      }
      s.waiting?.add(el);
      return s.value;
    }

    // Reads only: which mark el should carry. kept is the area el sits in (see keptBy).
    function decide(el, kept) {
      const cs = getComputedStyle(el), c = rgbaOf(cs.backgroundColor);
      const vivid = isVivid(c.r, c.g, c.b, c.a) || vividGradient(cs.backgroundImage, cs.backgroundSize);
      const root = el === document.documentElement || el === document.body;
      // A picture 100% wide and as tall as its shape covers the box when it is at least as tall.
      const covers = (url, side) => {
        const shape = shapeOf(url, el), r = el.getBoundingClientRect(), box = r.height / r.width;
        return shape !== undefined && (side === 'width' ? shape >= box - 0.02 : shape <= box + 0.02);
      };
      const picture = !vivid && !root && fillsWithPicture(cs.backgroundImage, cs.backgroundSize, covers);
      // Popovers and dialogs are positioned fixed or absolute by WebKit's own styles.
      const over = !!kept && (cs.position === 'absolute' || cs.position === 'fixed');
      if (over) candidates.add(el);
      const photo = !vivid && !picture && !over && !root ? photoOf(el) : null;
      if (!vivid && !picture && !over && !photo) return '';
      const r = el.getBoundingClientRect(), laidOut = el.getClientRects().length > 0;
      // A box that is laid out but empty paints no background. One not laid out at all (inside
      // display: none) is marked now, so it is right when it shows: a hidden positioned element
      // in a brand area is most often a menu that will open over the page.
      if (laidOut && (!r.width || !r.height)) return '';
      if (vivid) return BRAND;
      const fits = Math.min(r.width, r.height) >= PICTURE_MIN_SIDE && r.width * r.height < PICTURE_MAX_SHARE * innerWidth * innerHeight;
      if (picture) return !laidOut || fits ? PICTURE : '';
      if (photo) {
        // A photo card when its photo covers it. Only once laid out: hidden, every box is empty.
        const i = photo.getBoundingClientRect();
        return laidOut && fits && i.left <= r.left + 2 && i.top <= r.top + 2 && i.right >= r.right - 2 &&
          i.bottom >= r.bottom - 2 ? PICTURE : '';
      }
      if (!laidOut) return OVERLAY;
      const k = kept.getBoundingClientRect();
      return r.width && (r.left < k.left - 1 || r.top < k.top - 1 || r.right > k.right + 1 || r.bottom > k.bottom + 1)
        ? OVERLAY : '';
    }

    function scan(el, kept, decided) {
      let m = decided.get(el);
      if (m === undefined) decided.set(el, m = decide(el, kept));
      const inner = m === OVERLAY ? null : m ? el : kept;
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) scan(c, inner, decided);
    }

    // Writes data-nook-keep from el down, given whether el's parent is kept.
    function resolve(el, keep) {
      const m = markOf(el);
      if (m) keep = m !== OVERLAY;
      if (keep !== el.hasAttribute(KEEP)) keep ? el.setAttribute(KEEP, '') : el.removeAttribute(KEEP);
      for (let c = el.firstElementChild; c; c = c.nextElementSibling) resolve(c, keep);
    }

    // Every read before any write, so layout runs once per pass.
    function pass() {
      frame = 0;
      const decided = new Map(), dirty = [];
      for (const el of trees) if (el.isConnected) { scan(el, keptBy(el, decided), decided); dirty.push(el); }
      for (const el of checks) if (el.isConnected && !decided.has(el)) decided.set(el, decide(el, keptBy(el, decided)));
      trees.clear();
      for (const [el, m] of decided) {
        const old = markOf(el);
        if (m !== old) {
          if (old) el.removeAttribute(old);
          if (m) el.setAttribute(m, '');
          dirty.push(el);
          // A new brand or picture area seen through a class or style change: the menus inside
          // it are looked for in the next frame.
          if (checks.has(el) && m && m !== OVERLAY) queue(trees, el);
        }
        if ((m || candidates.has(el)) && !observed.has(el)) { observed.add(el); sizes.observe(el, { box: 'border-box' }); }
      }
      checks.clear();
      for (const el of dirty) resolve(el, !!el.parentElement?.hasAttribute(KEEP));
      for (const c of candidates) if (!c.isConnected) { candidates.delete(c); sizes.unobserve(c); observed.delete(c); }
    }

    // class and style only: the marker's own data-nook-* writes never come back as work.
    const changes = new MutationObserver((records) => {
      for (const r of records) {
        // Dark Reader's loading fallback paints body's children dark, hiding brand colours, until
        // every sheet is read (possibly after load): measure the page again when it changes.
        if (r.target.classList?.contains('darkreader--fallback')) queue(trees, document.documentElement);
        else if (r.type === 'attributes') queue(checks, r.target);
        else for (const n of r.addedNodes) if (n.nodeType === 1) queue(trees, n);
      }
    });
    // A marked area that changes size can change the overlays inside it. The border box, so an
    // element marked while hidden is measured when it shows even if its content box stays empty
    // (an icon sized by its padding).
    const sizes = new ResizeObserver((entries) => {
      for (const { target } of entries) {
        if (!target.isConnected) { sizes.unobserve(target); observed.delete(target); candidates.delete(target); continue; }
        queue(checks, target);
        for (const c of candidates) if (target.contains(c)) queue(checks, c);
      }
    });
    // Elements parsed before their stylesheet arrived are measured again once it has.
    const loaded = () => queue(trees, document.documentElement);
    // An <img> that gets its size when it loads (Amazon's tiles) may now cover its card.
    const imageLoaded = ({ target }) => {
      const p = target.localName === 'img' && target.parentElement;
      const card = p && p.localName === 'picture' ? p.parentElement : p;
      if (card) queue(checks, card);
    };
    changes.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    document.addEventListener('load', imageLoaded, true);
    if (document.readyState !== 'complete') addEventListener('load', loaded, { once: true });
    trees.add(document.documentElement);
    pass();
    stopMarking = () => {
      changes.disconnect();
      sizes.disconnect();
      cancelAnimationFrame(frame);
      removeEventListener('load', loaded);
      document.removeEventListener('load', imageLoaded, true);
    };
  }

  function stopMarker() {
    if (!stopMarking) return;
    stopMarking();
    stopMarking = null;
    const marks = [KEEP, BRAND, PICTURE, OVERLAY];
    for (const el of document.querySelectorAll(marks.map((a) => `[${a}]`).join(','))) marks.forEach((a) => el.removeAttribute(a));
  }

  function sampleOf(el, weight) {
    return { ...rgbaOf(getComputedStyle(el).backgroundColor), weight };
  }

  // Holds every transition still while the sheets go off and back on. Otherwise a background
  // that fades starts from Dark Reader's colour, and that start is what a read would return.
  let still = null;

  // The page's own look, read in one synchronous task with Dark Reader's sheets off (Nook's
  // KEEP_CSS is one of them): nothing paints in between, so nothing flickers. The CSP copies are
  // what their style elements' sheet returns; the overrides of adopted sheets start with a
  // #__darkreader rule. html and body weigh twice a point of the viewport (tuned in Task 9).
  // shortcut: shadow trees are not looked into; sample inside them if a site needs it.
  function readPageVerdict() {
    if (!still) {
      still = new CSSStyleSheet();
      still.replaceSync('*, *::before, *::after { transition: none !important; }');
    }
    const sheets = [...document.querySelectorAll('style.darkreader')].map((s) => s.sheet)
      .concat(document.adoptedStyleSheets.filter((s) => s.cssRules[0]?.selectorText?.startsWith('#__darkreader')))
      .filter((s) => s && !s.disabled);
    // Adopted, not a <style>: no DOM change and no CSP check. Through the setter, so on a
    // strict-CSP page Nook's copies stay last and the page's own list keeps its order.
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
    sheets.forEach((s) => { s.disabled = true; });
    try {
      const root = document.documentElement, declared = getComputedStyle(root).colorScheme;
      const scheme = (declared && declared !== 'normal' ? declared
        : document.querySelector('meta[name="color-scheme"]')?.content || '').split(/\s+/);
      if (scheme.includes('dark') && !scheme.includes('light')) return 'dark';
      const samples = [root, document.body].filter(Boolean).map((el) => sampleOf(el, 2));
      // A see-through html and body (Tailwind's preflight) show the canvas: white, or WebKit's dark
      // canvas when the page takes the dark scheme. Weighed once, so a dark first screen still wins.
      if (samples.every((s) => s.a < 0.5)) {
        const c = scheme.includes('dark') && matchMedia('(prefers-color-scheme: dark)').matches ? 30 : 255;
        samples.push({ r: c, g: c, b: c, a: 1, weight: 2 });
      }
      for (const [x, y] of [[0.5, 0.5], [0.33, 0.33], [0.66, 0.33]]) {
        for (let el = document.elementFromPoint(x * innerWidth, y * innerHeight); el; el = el.parentElement) {
          // Only a solid layer: a see-through scrim or backdrop shows the page under it.
          const s = sampleOf(el, 1);
          if (s.a >= 0.95 && getComputedStyle(el).opacity === '1') { samples.push(s); break; }
        }
      }
      return pageVerdict(samples);
    } finally {
      sheets.forEach((s) => { s.disabled = false; });
      // Dark Reader's colours come back while transitions are still held, so none starts.
      getComputedStyle(document.documentElement).color;
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== still);
    }
  }

  // Set while a page in "detect" mode still checks itself. Any switch from Nook ends it: Nook
  // switches a page only when a verdict changes its mode or the user changes the site's mode.
  let detecting = false, detectRun = 0;

  // Checks the main frame at DOMContentLoaded, load and a second later (late single-page apps)
  // on a first visit, or once at load when the verdict is known, and posts each new verdict.
  function detect(cached) {
    let last = cached;
    const run = ++detectRun;
    detecting = true;
    const check = () => {
      if (!detecting || run !== detectRun) return;
      const value = readPageVerdict();
      if (value === last) return;
      last = value;
      bridge.postMessage({ type: 'verdict', value });
    };
    const loaded = () => { check(); if (!cached) setTimeout(check, 1000); };
    if (document.readyState === 'complete') return loaded();
    addEventListener('load', loaded, { once: true });
    if (cached) return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check, { once: true });
    else check();
  }

  // The look Nook last asked for, from the config or a live switch. A frame with no viewport keeps
  // it and applies it only once it has a size (see the bridge).
  let wanted = null, sized = true;
  function switchTo(mode) {
    wanted = mode;
    return sized ? setMode(mode) : Promise.resolve();
  }

  // Resolves once the new colours are painted (at once in a hidden page, which paints nothing).
  function setMode(mode) {
    detecting = false;
    const root = document.documentElement;
    if (mode === 'on' && !darkened) {
      darkened = true;
      if (!cspChecked) {
        cspChecked = true;
        if (inlineStylesBlocked()) adoptBlockedStyles();
      }
      root.setAttribute('data-nook-dark', '');
      // Before Dark Reader, so its first darkened paint already leaves brand areas alone.
      startMarker();
      // The page-world proxy wraps the page's prototypes on the first ping (none on a page never
      // darkened) and answers each with __darkreader__inlineScriptsAllowed.
      document.dispatchEvent(new CustomEvent('__nookDarkSites__proxyPing'));
      DarkReader.enable(THEME, { ...fixes, css: KEEP_CSS + fixes.css });
    } else if (mode === 'off' && darkened) {
      darkened = false;
      DarkReader.disable();
      stopMarker();
      root.removeAttribute('data-nook-dark');
    }
    return new Promise((resolve) => {
      if (document.hidden) resolve();
      else requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  }

  // Dark Reader hands over only the URL, then reads a stylesheet with text() and an image with
  // blob(), so the kind is known, and asked for, only when the body is read.
  function fetchThroughNook(url) {
    const load = (kind) => bridge.postMessage({ type: 'fetch', url: String(url), kind }).then((r) => {
      if (!r || !r.ok) throw new Error('Nook could not load ' + url);
      const body = kind === 'css' ? r.body
        : new Blob([Uint8Array.from(atob(r.body), (c) => c.charCodeAt(0))], { type: r.mime });
      return new Response(body, { headers: { 'Content-Type': r.mime } });
    });
    return Promise.resolve({
      text: () => load('css').then((r) => r.text()),
      blob: () => load('image').then((r) => r.blob()),
    });
  }

  // The config Nook left for the page it is opening (WebKit 27 buffers), read before the first
  // paint. Only when it is for this page's site: the buffer outlives the navigation it was for.
  function readHint() {
    try {
      const buffer = globalThis.webkit?.buffers?.nookDarkSites;
      if (!buffer) return null;
      const hint = JSON.parse(buffer.asUTF16String());
      const top = window === window.top ? location.origin : location.ancestorOrigins[location.ancestorOrigins.length - 1];
      return hint.host === new URL(top).hostname.replace(/^\[|\]$/g, '') ? hint : null;
    } catch {
      return null;
    }
  }

  if (bridge) {
    DarkReader.setFetchMethod(fetchThroughNook);
    let started = null;
    // Nook covers a new tab until its first page has painted with its config. The main frame
    // says so once the config is applied and the page has painted (or loaded with nothing to
    // paint), two frames later, so the painted frame is on screen first.
    let painted = false, told = false;
    const tell = () => {
      if (told || !started || !painted) return;
      told = true;
      requestAnimationFrame(() => requestAnimationFrame(() => bridge.postMessage({ type: 'painted' }).catch(() => {})));
    };
    if (window === window.top) {
      const onPaint = () => { painted = true; tell(); };
      try {
        new PerformanceObserver((list, observer) => { observer.disconnect(); onPaint(); }).observe({ type: 'paint', buffered: true });
      } catch {}
      addEventListener('load', onPaint, { once: true });
    }
    // A frame with no viewport (an iframe with display: none; Mercado Livre keeps eight) shows
    // nothing, yet Dark Reader in it keeps working every frame (Task 9: 13% of a core at rest).
    // It takes the last look asked for once it has a size: Nook's live switches reach every frame.
    sized = window === window.top || innerWidth > 0 || innerHeight > 0;
    if (!sized) {
      addEventListener('resize', function grow() {
        if (!innerWidth && !innerHeight) return;
        removeEventListener('resize', grow);
        sized = true;
        if (wanted) setMode(wanted);
      });
    }
    const start = (c) => {
      started = c;
      fixes.css = c.fixesCSS || '';
      // "detect" darkens until the page is measured, unless it is already known to be dark.
      switchTo(c.mode === 'on' || (c.mode === 'detect' && c.verdict !== 'dark') ? 'on' : 'off');
      // Only the main frame speaks for the site.
      if (c.mode === 'detect' && window === window.top) detect(c.verdict || null);
      tell();
    };
    // The reply still comes, so Nook learns of the document; an answer the hint gave changes nothing.
    const configure = (restore) => bridge.postMessage({ type: 'config', ...restore }).then((c) => {
      if (restore || !started || c.mode !== started.mode || c.verdict !== started.verdict || c.fixesCSS !== started.fixesCSS) start(c);
    }, () => {});
    const hint = readHint();
    if (hint) start(hint);
    configure();
    // A page back from the back-forward cache runs no script again, and the switches made while
    // it was away never reached it: every frame asks again. The main frame sends its own look,
    // read as it comes back, so the answer neither waits for a check nor flips it twice. Only the
    // browser's own event: a page or an ad frame could dispatch one to cancel switches.
    addEventListener('pageshow', (e) => {
      if (e.persisted && e.isTrusted) configure({ restored: true, verdict: window === window.top ? readPageVerdict() : undefined });
    });
  }

  globalThis.__nookDarkSites = { isVivid, fillsBox, fillsWithPicture, SCOPE, scopeSelector, scopeCSS, pageVerdict, readPageVerdict,
    setMode: switchTo, startMarker, stopMarker };
})();
