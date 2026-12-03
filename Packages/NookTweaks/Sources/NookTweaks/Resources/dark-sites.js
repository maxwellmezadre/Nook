// Dark sites: helpers shared by the page script and the patched Dark Reader (darkreader.js).
// This part is pure (no DOM), so scripts/check-dark-sites.mjs runs it in a bare node vm.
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

  globalThis.__nookDarkSites = { isVivid, SCOPE, scopeSelector, scopeCSS, pageVerdict };
})();
