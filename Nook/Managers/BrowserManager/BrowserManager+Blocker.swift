// Licensed under GPL-3.0. See LICENSE.
//
//  BrowserManager+Blocker.swift
//  Nook
//
//  Wires NookBlocker to the app: live pages, the web view that owns one, the
//  shared user content controller, and the hook BrowserConfiguration runs on
//  every controller it mints.
//

import AppKit
import WebKit
import NookBlocker
import NookWeb

extension BrowserManager: ContentBlockerHost {
    public var blockablePages: [any BlockablePage] { tabs.sessions }

    public func blockablePage(for webView: WKWebView) -> (any BlockablePage)? {
        tabs.session(for: webView)
    }

    public var sharedUserContentController: WKUserContentController {
        BrowserConfiguration.shared.webViewConfiguration.userContentController
    }

    public func onNewUserContentController(_ handler: @escaping @MainActor (WKUserContentController) -> Void) {
        BrowserConfiguration.shared.contentRuleListApplicator = { controller in
            MainActor.assumeIsolated { handler(controller) }
        }
    }

    /// In front, with a key, pointer or scroll input somewhere on the Mac in the last five minutes. The first minute
    /// after launch counts as in front: the blocker asks before the app is active (measured: active 7 s after a slow
    /// launch, the first list already fetched by then).
    public var isInUse: Bool {
        let launching = NSRunningApplication.current.launchDate.map { Date().timeIntervalSince($0) < 60 } ?? false
        return (NSApp.isActive || launching)
            && CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: CGEventType(rawValue: ~0)!) < 300
    }
}
