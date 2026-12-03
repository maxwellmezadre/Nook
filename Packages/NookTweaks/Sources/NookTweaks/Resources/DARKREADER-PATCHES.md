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
- P3 `createStaticStyleOverrides` block that created `darkreader--proxy` (the
  `createOrUpdateScript("darkreader--proxy")` ... `proxyScript.remove()` block) is removed. Nook
  injects `darkreader-proxy.js` itself.

`darkreader-proxy.js` is `injectProxy` copied from this version, with every `document.dispatchEvent(`
routed through a guard that fires only while `document.documentElement` has `data-nook-dark`.
It is called as `injectProxy(true, true)`.

Fetching needs no patch: Nook uses the public `DarkReader.setFetchMethod`.
