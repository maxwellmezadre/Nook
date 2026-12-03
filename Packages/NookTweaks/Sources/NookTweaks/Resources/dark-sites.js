// Dark sites: helpers shared by the page script and the patched Dark Reader (darkreader.js),
// then the runtime that turns Dark Reader on and off. The helpers are pure (no DOM), and the
// runtime touches nothing until called or answered by Nook, so scripts/check-dark-sites.mjs
// runs this file in a bare node vm.
(function () {
  // Keeps an element out of Dark Reader's rules. Task 5 settles the final value.
  const SCOPE = ':where(:not([data-nook-brand], [data-nook-brand] *))';

  // A brand colour: saturated, neither near-black nor near-white, and mostly opaque.
  function isVivid(r, g, b, a = 1) {
    if (a < 0.9) return false;
    const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255;
    const l = (max + min) / 2;
    const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
    return s >= 0.45 && l >= 0.30 && l <= 0.85;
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

  // Resolves once the new colours are painted (at once in a hidden page, which paints nothing).
  function setMode(mode) {
    const root = document.documentElement;
    if (mode === 'on' && !darkened) {
      darkened = true;
      if (!cspChecked) {
        cspChecked = true;
        if (inlineStylesBlocked()) adoptBlockedStyles();
      }
      root.setAttribute('data-nook-dark', '');
      // The page-world proxy answers with __darkreader__inlineScriptsAllowed, which Dark Reader
      // may have missed when the proxy was injected.
      document.dispatchEvent(new CustomEvent('__nookDarkSites__proxyPing'));
      DarkReader.enable(THEME, fixes);
    } else if (mode === 'off' && darkened) {
      darkened = false;
      DarkReader.disable();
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

  if (bridge) {
    DarkReader.setFetchMethod(fetchThroughNook);
    bridge.postMessage({ type: 'config' }).then((c) => {
      fixes.css = c.fixesCSS || '';
      // "detect" darkens until the page is measured, unless it is already known to be dark.
      if (c.mode === 'on' || (c.mode === 'detect' && c.verdict !== 'dark')) setMode('on');
    }, () => {});
  }

  globalThis.__nookDarkSites = { isVivid, SCOPE, scopeSelector, scopeCSS, pageVerdict, setMode };
})();
