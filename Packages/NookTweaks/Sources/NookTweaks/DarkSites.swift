// Licensed under GPL-3.0. See LICENSE.
//
//  DarkSites.swift
//  Nook
//
//  "Darken light sites": Dark Reader runs in its own world, and a handler in that world tells
//  each page its mode and fetches what the page itself cannot.
//

import Foundation
import NookSettings
import OSLog
import WebKit
#if os(macOS)
import AppKit
#endif

private let darkSitesLog = Logger(subsystem: Bundle.main.bundleIdentifier ?? "Nook", category: "DarkSites")

/// A stylesheet or image Dark Reader needs from another origin.
public struct DarkSitesFetchRequest: Sendable {
    public let url: URL
    public let kind: Kind
    /// The URL of the frame that asked.
    public let pageURL: URL
    public let isPrivate: Bool

    public enum Kind: String, Sendable { case css, image }
}

public struct DarkSitesFetchReply: Sendable {
    /// The stylesheet's text, or the image in base64, as the page gets it.
    public let body: String
    public let mimeType: String

    public init(body: String, mimeType: String) {
        self.body = body
        self.mimeType = mimeType
    }
}

public typealias DarkSitesFetch = @Sendable (DarkSitesFetchRequest) async -> DarkSitesFetchReply?

@MainActor
public enum DarkSites {
    private static let marker = "// Nook Dark Sites"
    private static let world = WKContentWorld.world(name: "NookDarkSites")
    private static let handlerName = "nookDarkSites"

    private static let installed = NSHashTable<WKUserContentController>.weakObjects()
    /// Every web view with a page, for live changes. Each one's `Page` lives on the view itself,
    /// so it goes with the view.
    private static let webViews = NSHashTable<WKWebView>.weakObjects()
    private static var pageKey: UInt8 = 0
    private static var observing = false
    #if os(macOS)
    private static var appearanceObservation: NSKeyValueObservation?
    #endif

    /// Posted with the web view as `object` whenever its main frame turns dark or back.
    public static let didChangeNotification = Notification.Name("NookDarkSitesDidChange")

    #if os(macOS)
    public static let pageBackground = NSColor(srgbRed: 0x18 / 255, green: 0x1a / 255, blue: 0x1b / 255, alpha: 1)
    #else
    public static let pageBackground = UIColor(red: 0x18 / 255, green: 0x1a / 255, blue: 0x1b / 255, alpha: 1)
    #endif

    /// What one web view's current document has told us.
    private final class Page {
        /// The subframes that asked for their config, so a live change reaches each one.
        var frames: [WKFrameInfo] = []
        /// The mode the main frame was last given.
        var mode: DarkSitesMode = .off
        /// The main frame's look, or the look it is switching to.
        var darkened = false
        /// Bumped by each switch and each new document: only the latest switch calls the page and fades.
        var generation = 0
        /// Bumped by each live refresh, so a page read that finishes after a newer refresh is dropped.
        var refreshes = 0
        /// False for a main-frame document no script runs in (a PDF, an image) until the next one asks.
        var hasEngine = true
        /// The under-page colour is Nook's dark one.
        var tinted = false
        #if os(macOS)
        /// The snapshot laid over the web view while a switch runs.
        var overlay: NSImageView?
        /// Hides a new view's blank frames until its first page has painted with its config.
        var cover: NSView?
        #endif
    }

    /// Dark Reader, then Nook's helpers and boot, in one script so the order is fixed.
    private static let engineSource: String? = {
        guard let engine = resource("darkreader", "js"), let page = resource("dark-sites", "js") else { return nil }
        return "\(marker)\n\(engine)\n\(page)"
    }()

    private static let proxySource: String? = resource("darkreader-proxy", "js").map { "\(marker) Proxy\n\($0)" }

    /// Per-site CSS from `dark-sites-fixes.json`, keyed like `SitePermissionRecord.key(for:)`.
    private static let fixes: [String: String] = {
        guard let text = resource("dark-sites-fixes", "json"),
              let json = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: [String: Any]]
        else { return [:] }
        return json.compactMapValues { $0["css"] as? String }
    }()

    private static func resource(_ name: String, _ ext: String) -> String? {
        guard let url = Bundle.module.url(forResource: name, withExtension: ext, subdirectory: "Resources"),
              let text = try? String(contentsOf: url, encoding: .utf8)
        else {
            darkSitesLog.warning("Failed to load \(name, privacy: .public).\(ext, privacy: .public) from NookTweaks")
            return nil
        }
        return text
    }

    /// Main-frame navigation hook, next to Boost's. Installs once per controller; each document
    /// then asks for its own mode at document start.
    public static func apply(for url: URL, in webView: WKWebView, settings: NookSettingsService, fetch: @escaping DarkSitesFetch) {
        guard let engineSource, let proxySource else { return }
        // A view no page has configured yet shows its under-page colour until the first paint.
        // A page already up stays until the next one paints, and the navigation may still be
        // cancelled after this (Peek, a download), so the next document's own config tints it.
        let fresh = existingPage(webView) == nil
        let ucc = webView.configuration.userContentController
        Task {
            let mode = await mode(for: url, in: webView, settings: settings)
            if fresh {
                tint(webView, darkens(mode))
                if mode != .off { cover(webView) }
            }
            hint(ucc, mode, for: url)
        }
        guard !installed.contains(ucc) else { return }
        installed.add(ucc)
        ucc.addScriptMessageHandler(Handler(settings: settings, fetch: fetch), contentWorld: world, name: handlerName)
        ucc.addUserScript(WKUserScript(source: engineSource, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world))
        // The page world's stylesheet proxy; it talks to the engine through DOM events only.
        ucc.addUserScript(WKUserScript(source: proxySource, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
        if !observing {
            observing = true
            observe(settings)
            #if os(macOS)
            appearanceObservation = NSApp.observe(\.effectiveAppearance) { [weak settings] _, _ in
                Task { @MainActor in if let settings { refresh(settings) } }
            }
            #endif
        }
    }

    public static func isDarkened(_ webView: WKWebView) -> Bool {
        existingPage(webView)?.darkened ?? false
    }

    /// Fires once per change, so it re-arms itself. `onChange` runs before the new value is stored.
    private static func observe(_ settings: NookSettingsService) {
        withObservationTracking {
            _ = settings.darkenLightSites
            _ = settings.sitePermissions
            _ = settings.boosts
        } onChange: { [weak settings] in
            Task { @MainActor in
                guard let settings else { return }
                observe(settings)
                refresh(settings)
            }
        }
    }

    /// Brings every open page to the mode the settings and the appearance now give it, switching
    /// only the pages whose look changes. A cached `dark` verdict keeps a `detect` page off.
    private static func refresh(_ settings: NookSettingsService) {
        for webView in webViews.allObjects {
            guard let url = webView.url else { continue }
            Task {
                var mode = await mode(for: url, in: webView, settings: settings)
                guard webView.url == url else { return }
                let page = page(webView)
                page.refreshes += 1
                let ticket = page.refreshes
                if mode == .detect(nil) {
                    switch page.mode {
                    case .detect(let known?):
                        // Measured on this page already; a private window keeps no verdict.
                        mode = .detect(known)
                    case .detect(nil):
                        // Its detector is still at work.
                        break
                    case .off, .on:
                        // The detector never ran here (switch off, Nook light, the site's own choice):
                        // the page's own look is read first, so a dark site is never darkened blindly.
                        let generation = page.generation
                        let raw = try? await webView.callAsyncJavaScript("return globalThis.__nookDarkSites?.readPageVerdict()",
                                                                         arguments: [:], in: nil, contentWorld: world)
                        // A newer refresh or switch, or a new document, came meanwhile: it decides.
                        guard webView.url == url, page.generation == generation, page.refreshes == ticket else { return }
                        if let value = (raw as? String).flatMap(DarkSiteVerdict.init(rawValue:)) {
                            if webView.configuration.websiteDataStore.isPersistent, let host = url.host {
                                settings.recordDarkSiteVerdict(value, for: host)
                            }
                            mode = .detect(value)
                        }
                    }
                }
                page.mode = mode
                guard isDarkened(webView) != darkens(mode) else { return }
                await transition(webView, to: mode)
            }
        }
    }

    /// The one path for a live change: switches every frame that asked for its config, under a
    /// crossfade on macOS. The target is set before any await, so a check made meanwhile sees it.
    static func transition(_ webView: WKWebView, to mode: DarkSitesMode) async {
        let page = page(webView)
        guard page.hasEngine else { return }
        let on = darkens(mode)
        page.generation += 1
        let generation = page.generation
        page.mode = mode
        setDarkened(webView, on)
        if let url = webView.url { hint(webView.configuration.userContentController, mode, for: url) }
        #if os(macOS)
        // A switch still running keeps its snapshot, which shows the look from before both. Under the
        // new-tab cover there is nothing to fade.
        if page.overlay == nil, page.cover == nil, webView.window != nil, !webView.isHiddenOrHasHiddenAncestor, !webView.bounds.isEmpty,
           let image = try? await webView.takeSnapshot(configuration: nil), page.generation == generation {
            let overlay = Snapshot(frame: webView.bounds)
            overlay.image = image
            overlay.imageScaling = .scaleAxesIndependently
            overlay.autoresizingMask = [.width, .height]
            webView.addSubview(overlay)
            page.overlay = overlay
        }
        #endif
        guard page.generation == generation else { return }
        let js = "return globalThis.__nookDarkSites?.setMode(mode)"
        let args: [String: Any] = ["mode": on ? "on" : "off"]
        for frame in page.frames where !frame.isMainFrame {
            webView.callAsyncJavaScript(js, arguments: args, in: frame, in: world) { result in
                // A frame that has left the page stops being switched.
                if case .failure(let error as WKError) = result, error.code == .javaScriptInvalidFrameTarget {
                    page.frames.removeAll { $0 === frame }
                }
            }
        }
        // setMode resolves once the new look is painted. A page that stops painting (hidden, or
        // gone into the back-forward cache) never resolves it, so the fade waits a second at most.
        let (painted, finish) = AsyncStream<Void>.makeStream()
        webView.callAsyncJavaScript(js, arguments: args, in: nil, in: world) { _ in finish.finish() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { finish.finish() }
        for await _ in painted {}
        guard page.generation == generation else { return }
        #if os(macOS)
        if let overlay = page.overlay {
            page.overlay = nil
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.2
                overlay.animator().alphaValue = 0
            } completionHandler: {
                MainActor.assumeIsolated { overlay.removeFromSuperview() }
            }
        }
        #endif
    }

    static func darkens(_ mode: DarkSitesMode) -> Bool {
        mode != .off && mode != .detect(.dark)
    }

    /// The mode for a page whose main frame shows `url`.
    static func mode(for url: URL, in webView: WKWebView, settings: NookSettingsService) async -> DarkSitesMode {
        // Only web pages: extension pages and local files keep their own look.
        guard let host = url.host, url.scheme == "http" || url.scheme == "https" else { return .off }
        await settings.waitForBoosts()
        let boostDarkPage = Boost.matching(url, in: settings.boosts).contains { $0.darkPage }
        let verdict = await settings.darkSiteVerdict(for: host)
        #if os(macOS)
        let appearanceIsDark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        #else
        let appearanceIsDark = webView.traitCollection.userInterfaceStyle == .dark
        #endif
        return DarkSitesPolicy.mode(appearanceIsDark: appearanceIsDark, switchOn: settings.darkenLightSites,
                                    choice: settings.darkSiteChoice(for: host), boostDarkPage: boostDarkPage, verdict: verdict)
    }

    /// The config the engine gets for a page whose main frame shows `host`.
    static func answer(_ mode: DarkSitesMode, host: String?) -> [String: Any] {
        let name: String, verdict: Any
        switch mode {
        case .off: (name, verdict) = ("off", NSNull())
        case .on: (name, verdict) = ("on", NSNull())
        case .detect(let v): (name, verdict) = ("detect", v?.rawValue ?? NSNull())
        }
        return ["mode": name, "verdict": verdict, "fixesCSS": fixesCSS(for: host)]
    }

    /// Leaves the config where the engine reads it at document start, so a page starts dark before
    /// its first paint instead of a round trip later, when it is still white. Only the isolated
    /// world sees the buffer. The host lets a document from another site ignore it. Older systems
    /// have no buffers: their pages wait for the reply.
    private static func hint(_ ucc: WKUserContentController, _ mode: DarkSitesMode, for url: URL) {
        guard #available(macOS 27, iOS 27, *), installed.contains(ucc), let host = url.host else { return }
        var config = answer(mode, host: host)
        config["host"] = host
        guard let data = try? JSONSerialization.data(withJSONObject: config), let json = String(data: data, encoding: .utf8) else { return }
        let units = Array(json.utf16)
        ucc.removeBuffer(named: handlerName, from: world)
        ucc.addBuffer(units.span.bytes, name: handlerName, to: world)
    }

    /// The fixes for `host` and the sites it belongs to.
    static func fixesCSS(for host: String?) -> String {
        guard let host else { return "" }
        let key = SitePermissionRecord.key(for: host)
        return fixes.filter { key == $0.key || key.hasSuffix("." + $0.key) }.map(\.value).sorted().joined(separator: "\n")
    }

    private static func existingPage(_ webView: WKWebView) -> Page? {
        objc_getAssociatedObject(webView, &pageKey) as? Page
    }

    private static func page(_ webView: WKWebView) -> Page {
        if let page = existingPage(webView) { return page }
        let page = Page()
        objc_setAssociatedObject(webView, &pageKey, page, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
        webViews.add(webView)
        return page
    }

    /// A new document in the main frame: its frames start over, and a switch still running was
    /// for the old one, so it stops and its snapshot goes. A page back from the back-forward cache
    /// keeps the frames: its subframes may have asked before it did, and a stale entry only fails.
    private static func startDocument(_ page: Page, restored: Bool) {
        if !restored { page.frames = [] }
        page.generation += 1
        #if os(macOS)
        page.overlay?.removeFromSuperview()
        page.overlay = nil
        #endif
    }

    /// A new view shows a few blank white frames between its commit and its first paint, whatever
    /// its under-page colour. A cover in the dark page colour hides them until the engine says the
    /// page has painted with its config. It takes no clicks.
    private static func cover(_ webView: WKWebView) {
        #if os(macOS)
        let page = page(webView)
        guard page.cover == nil else { return }
        let cover = Cover(frame: webView.bounds)
        cover.wantsLayer = true
        cover.layer?.backgroundColor = pageBackground.cgColor
        cover.autoresizingMask = [.width, .height]
        webView.addSubview(cover)
        page.cover = cover
        // A page that never says so (a hidden window, a load stopped before it asked) shows anyway.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak webView] in
            if let webView { uncover(webView) }
        }
        #endif
    }

    /// Lifts the cover: the page has painted, or its load failed or was cancelled.
    public static func uncover(_ webView: WKWebView) {
        #if os(macOS)
        guard let page = existingPage(webView), let cover = page.cover else { return }
        page.cover = nil
        cover.removeFromSuperview()
        #endif
    }

    #if os(macOS)
    private final class Cover: NSView {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }

    /// The crossfade's snapshot: clicks reach the page under it while it fades.
    private final class Snapshot: NSImageView {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }
    #endif

    /// A main-frame document with no engine: it shows its own look, and live changes pass it by
    /// until the next document asks for its config.
    public static func noEngine(_ webView: WKWebView) {
        uncover(webView)
        guard let page = existingPage(webView) else { return }
        startDocument(page, restored: false)
        page.hasEngine = false
        page.mode = .off
        setDarkened(webView, false)
    }

    /// Overscroll, and a view before its first paint, show the under-page colour. nil gives back
    /// WebKit's own, taken from the page. Only Nook's dark colour is undone: a sampled one stays.
    private static func tint(_ webView: WKWebView, _ on: Bool) {
        guard (existingPage(webView)?.tinted ?? false) != on else { return }
        page(webView).tinted = on
        webView.underPageBackgroundColor = on ? pageBackground : nil
    }

    private static func setDarkened(_ webView: WKWebView, _ on: Bool) {
        tint(webView, on)
        let page = page(webView)
        guard page.darkened != on else { return }
        page.darkened = on
        NotificationCenter.default.post(name: didChangeNotification, object: webView)
    }

    /// Answers the engine's messages. Only the isolated world can post here. The frame comes
    /// from WebKit's `frameInfo` and the mode from the main frame's URL, never from the message.
    private final class Handler: NSObject, WKScriptMessageHandlerWithReply {
        private weak var settings: NookSettingsService?
        private let fetch: DarkSitesFetch

        init(settings: NookSettingsService, fetch: @escaping DarkSitesFetch) {
            self.settings = settings
            self.fetch = fetch
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
            guard let webView = message.webView, let body = message.body as? [String: Any] else { return (nil, nil) }
            let frame = message.frameInfo
            switch body["type"] as? String {
            case "config":
                let page = DarkSites.page(webView)
                if frame.isMainFrame {
                    DarkSites.startDocument(page, restored: body["restored"] as? Bool == true)
                    page.hasEngine = true
                } else {
                    // WebKit gives a frame no public identity, so a frame that reloads comes back as
                    // a new entry. shortcut: only the newest 64 are kept; key them by frame if
                    // WebKit ever exposes a frame id.
                    page.frames.append(frame)
                    if page.frames.count > 64 { page.frames.removeFirst(page.frames.count - 64) }
                }
                guard let settings, let url = webView.url else {
                    if frame.isMainFrame { DarkSites.setDarkened(webView, false) }
                    return (["mode": "off", "verdict": NSNull(), "fixesCSS": ""], nil)
                }
                var mode = await DarkSites.mode(for: url, in: webView, settings: settings)
                // A page back from the back-forward cache sends its own look, measured as it came back.
                if frame.isMainFrame, case .detect(let cached) = mode,
                   let measured = (body["verdict"] as? String).flatMap(DarkSiteVerdict.init(rawValue:)), measured != cached {
                    if webView.configuration.websiteDataStore.isPersistent, let host = url.host {
                        settings.recordDarkSiteVerdict(measured, for: host)
                    }
                    mode = .detect(measured)
                }
                // A newer document may have asked meanwhile; its own answer sets the state.
                if frame.isMainFrame, webView.url == url {
                    page.mode = mode
                    DarkSites.setDarkened(webView, DarkSites.darkens(mode))
                }
                return (DarkSites.answer(mode, host: url.host), nil)

            case "fetch":
                guard let raw = body["url"] as? String, let url = URL(string: raw),
                      let kind = (body["kind"] as? String).flatMap(DarkSitesFetchRequest.Kind.init(rawValue:)),
                      let pageURL = frame.request.url
                else { return (["ok": false], nil) }
                let request = DarkSitesFetchRequest(url: url, kind: kind, pageURL: pageURL,
                                                    isPrivate: !webView.configuration.websiteDataStore.isPersistent)
                guard let reply = await fetch(request) else { return (["ok": false], nil) }
                return (["ok": true, "mime": reply.mimeType, "body": reply.body], nil)

            case "verdict":
                // Only the main frame speaks for the site; a private window leaves no trace.
                guard frame.isMainFrame, let host = frame.request.url?.host,
                      let value = (body["value"] as? String).flatMap(DarkSiteVerdict.init(rawValue:))
                else { return (nil, nil) }
                if webView.configuration.websiteDataStore.isPersistent { settings?.recordDarkSiteVerdict(value, for: host) }
                // Switch only a page still left to the detector, still on the host that measured
                // itself, and only when the verdict changes how it looks.
                guard let settings, let url = webView.url,
                      case .detect = await DarkSites.mode(for: url, in: webView, settings: settings),
                      webView.url?.host == host
                else { return (nil, nil) }
                DarkSites.page(webView).mode = .detect(value)
                guard DarkSites.isDarkened(webView) != DarkSites.darkens(.detect(value)) else { return (nil, nil) }
                await DarkSites.transition(webView, to: .detect(value))
                return (nil, nil)

            case "painted":
                if frame.isMainFrame { DarkSites.uncover(webView) }
                return (nil, nil)

            default:
                return (nil, nil)
            }
        }
    }
}
