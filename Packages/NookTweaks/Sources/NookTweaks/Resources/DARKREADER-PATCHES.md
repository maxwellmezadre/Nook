# Dark Reader patches

`darkreader.js` is Dark Reader 4.9.135 (UMD build of the `darkreader` npm package, MIT, see
`LICENSE-darkreader`) with the patches below. Each is marked `// Nook patch Pn` in the code.
They call `globalThis.__nookDarkSites` (defined by `dark-sites.js`) and do nothing without it.

- P1 `_modifyBackgroundColor(rgb, theme)` and `modifyGradientColor(rgb, theme)`: return the
  original colour (as the hex string those functions normally return) when
  `__nookDarkSites?.isVivid(rgb.r, rgb.g, rgb.b)`.
- P2 `setRule` (inside the style-sheet manager): `selectorText` goes through
  `__nookDarkSites?.scopeSelector` just before `ruleText` is built. `getModifiedUserAgentStyle`,
  `getModifiedFallbackStyle` and `getInlineOverrideStyle` are wrapped (the upstream bodies keep their
  name plus an `Upstream` suffix) so their result goes through `__nookDarkSites?.scopeCSS`.
  The `:root { --darkreader-... }` variables rules are not touched.
- P4 `setRule`: a rule that sets `color` also sets `--nook-color` to the page's own value
  (`sourceValue`, same `!important`). `dark-sites.js` gives the topmost element of each kept area
  `color: var(--nook-color, #000)` (through the fixes CSS), so text that inherits its colour from
  the darkened page around a brand area keeps the page's colour.
- P5 `VariablesStore.matchVariablesAndDependents`: once the variables whose type changed have
  told their subscribers, `overrideInlineVarsOfTypes` (new, next to `overrideInlineStyle`) reads
  again every inline style that sets one of them (elements matching `[style*="--"]`, cache entry dropped).
  Upstream subscribes only rules, so a variable set inline (`style="--bar: #e60063"`) and used in a
  stylesheet read later (a cross-origin sheet, fetched) stayed undarkened, and its uses fell back to
  the darkened default (Mercado Livre's meli+ bar turned grey instead of keeping its magenta).
- P3 `createStaticStyleOverrides` block that created `darkreader--proxy` (the
  `createOrUpdateScript("darkreader--proxy")` ... `proxyScript.remove()` block) is removed. Nook
  injects `darkreader-proxy.js` itself.

  Both `document.dispatchEvent(new CustomEvent("__darkreader__cleanUp"))` calls (in
  `createStaticStyleOverrides` and `removeProxy`) are removed too: Nook's proxy is a document-start user
  script that lives as long as the document. It wraps nothing until the document is first darkened, and
  its events stay quiet while `data-nook-dark` is absent.
- P2 also: `@layer` blocks are entered by `scopeCSS` (the user-agent sheet is wrapped in `@layer darkreader`),
  and selectors whose rightmost compound is `:host`/`:host(...)`/`:host-context(...)` stay unscoped.

`darkreader-proxy.js` is `injectProxy` copied from this version (MIT, see `LICENSE-darkreader`), with
every `document.dispatchEvent(` routed through a guard that fires only while `document.documentElement`
has `data-nook-dark`. As upstream, which injects the proxy only once Dark Reader is enabled, it calls
`injectProxy(true, true)` once, on the first `__nookDarkSites__proxyPing` while the page is darkened (or
at once, if the page is darkened already when the script runs). A page with the switch off keeps its
native prototypes.

Fetching needs no patch: Nook uses the public `DarkReader.setFetchMethod`.

Every later ping dispatches `__darkreader__inlineScriptsAllowed` again (through the same gate). Nook sets
`data-nook-dark`, fires the ping, then calls `DarkReader.enable`, because the at-injection event can fire
before darkreader.js listens.

## Notes

No white flash (Task 8). The under-page colour alone did not stop it: the white frames were the
page's own first paints (its `body { background: #fff }`), up to ten frames in a new tab, before the
config reply reached the boot. A document-start `html` background would leave the body's box white,
and `drawsBackground` changes only what shows behind the page. So Nook leaves the page's config in a
WebKit buffer (`window.webkit.buffers.nookDarkSites`, macOS and iOS 27) before the navigation commits,
and the boot starts the engine from it at document start, before the first paint. The reply still
comes and changes nothing when it agrees. On older systems the page waits for the reply as before.

A new view also shows a few blank white frames between its commit and its first paint, with the
switch off too and on a page that is dark itself. Neither the under-page colour, a background colour
nor `drawsBackground` set on the view changes them. So when Dark Sites is on for a new view's first
page, Nook lays a cover in the dark page colour over the view (it takes no clicks) until the boot
posts `painted`: the config is applied and the page has had its first contentful paint, or has
loaded, and two frames have passed. A failed or cancelled load lifts it, and so does a one-second
cap. With the switch off there is no cover, and the white frames stay as they were.
