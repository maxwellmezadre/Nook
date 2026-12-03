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
    public let data: Data
    public let mimeType: String

    public init(data: Data, mimeType: String) {
        self.data = data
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
    private static let pages = NSMapTable<WKWebView, Page>.weakToStrongObjects()

    /// Posted with the web view as `object` whenever its main frame turns dark or back.
    public static let didChangeNotification = Notification.Name("NookDarkSitesDidChange")

    #if os(macOS)
    public static let pageBackground = NSColor(srgbRed: 0x18 / 255, green: 0x1a / 255, blue: 0x1b / 255, alpha: 1)
    #endif

    /// What one web view's current document has told us.
    private final class Page {
        /// Every frame that asked for its config, so a live change reaches each one.
        var frames: [WKFrameInfo] = []
        var darkened = false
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
        let ucc = webView.configuration.userContentController
        guard !installed.contains(ucc), let engineSource, let proxySource else { return }
        installed.add(ucc)
        ucc.addScriptMessageHandler(Handler(settings: settings, fetch: fetch), contentWorld: world, name: handlerName)
        ucc.addUserScript(WKUserScript(source: engineSource, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: world))
        // The page world's stylesheet proxy; it talks to the engine through DOM events only.
        ucc.addUserScript(WKUserScript(source: proxySource, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
    }

    public static func isDarkened(_ webView: WKWebView) -> Bool {
        pages.object(forKey: webView)?.darkened ?? false
    }

    /// The one path for a live change: switches every frame that asked for its config.
    static func transition(_ webView: WKWebView, to mode: DarkSitesMode) async {
        let js = "return globalThis.__nookDarkSites?.setMode(mode)"
        let args: [String: Any] = ["mode": darkens(mode) ? "on" : "off"]
        for frame in page(webView).frames where !frame.isMainFrame {
            webView.callAsyncJavaScript(js, arguments: args, in: frame, in: world, completionHandler: nil)
        }
        _ = try? await webView.callAsyncJavaScript(js, arguments: args, in: nil, contentWorld: world)
        setDarkened(webView, darkens(mode))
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

    /// The fixes for `host` and the sites it belongs to.
    static func fixesCSS(for host: String?) -> String {
        guard let host else { return "" }
        let key = SitePermissionRecord.key(for: host)
        return fixes.filter { key == $0.key || key.hasSuffix("." + $0.key) }.map(\.value).sorted().joined(separator: "\n")
    }

    private static func page(_ webView: WKWebView) -> Page {
        if let page = pages.object(forKey: webView) { return page }
        let page = Page()
        pages.setObject(page, forKey: webView)
        return page
    }

    private static func setDarkened(_ webView: WKWebView, _ on: Bool) {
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
                // A main-frame config starts a new document, so its frames start over.
                if frame.isMainFrame { page.frames = [] }
                page.frames.append(frame)
                guard let settings, let url = webView.url else {
                    return (["mode": "off", "verdict": NSNull(), "fixesCSS": ""], nil)
                }
                let mode = await DarkSites.mode(for: url, in: webView, settings: settings)
                if frame.isMainFrame { DarkSites.setDarkened(webView, DarkSites.darkens(mode)) }
                let name: String, verdict: Any
                switch mode {
                case .off: (name, verdict) = ("off", NSNull())
                case .on: (name, verdict) = ("on", NSNull())
                case .detect(let v): (name, verdict) = ("detect", v?.rawValue ?? NSNull())
                }
                return (["mode": name, "verdict": verdict, "fixesCSS": DarkSites.fixesCSS(for: url.host)], nil)

            case "fetch":
                guard let raw = body["url"] as? String, let url = URL(string: raw),
                      let kind = (body["kind"] as? String).flatMap(DarkSitesFetchRequest.Kind.init(rawValue:)),
                      let pageURL = frame.request.url
                else { return (["ok": false], nil) }
                let request = DarkSitesFetchRequest(url: url, kind: kind, pageURL: pageURL,
                                                    isPrivate: !webView.configuration.websiteDataStore.isPersistent)
                guard let reply = await fetch(request) else { return (["ok": false], nil) }
                let text = kind == .css ? String(decoding: reply.data, as: UTF8.self) : reply.data.base64EncodedString()
                return (["ok": true, "mime": reply.mimeType, "body": text], nil)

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
                      webView.url?.host == host,
                      DarkSites.isDarkened(webView) != DarkSites.darkens(.detect(value))
                else { return (nil, nil) }
                await DarkSites.transition(webView, to: .detect(value))
                return (nil, nil)

            default:
                return (nil, nil)
            }
        }
    }
}
