// Licensed under GPL-3.0. See LICENSE.
//
//  DarkSites.swift
//  Nook
//
//  "Darken light sites": a site's own choice, the verdict cached for it, and the rule that turns
//  the switch, the choice, a Boost and the verdict into what a page gets.
//

import Foundation

/// A site's choice. Automatic follows the switch in Settings and is never stored.
public enum DarkSiteChoice: String, Codable, CaseIterable, Sendable {
    case automatic
    case alwaysDark
    case never

    public var displayName: String {
        switch self {
        case .automatic: return "Automatic"
        case .alwaysDark: return "Always Dark"
        case .never: return "Never on This Site"
        }
    }
}

/// What a site looked like the last time it was measured.
public enum DarkSiteVerdict: String, Codable, Sendable {
    case light
    case dark
}

/// What a page gets: nothing, a forced dark rendering, or a measurement first.
public enum DarkSitesMode: Equatable, Sendable {
    case off
    case on
    case detect(DarkSiteVerdict?)
}

public enum DarkSitesPolicy {
    public static func mode(
        appearanceIsDark: Bool,
        switchOn: Bool,
        choice: DarkSiteChoice,
        boostDarkPage: Bool,
        verdict: DarkSiteVerdict?
    ) -> DarkSitesMode {
        if !appearanceIsDark || boostDarkPage { return .off }
        switch choice {
        case .never: return .off
        case .alwaysDark: return .on
        case .automatic: return switchOn ? .detect(verdict) : .off
        }
    }
}

/// Verdicts by host, capped so the file cannot grow forever: the oldest goes first.
public struct DarkSiteVerdicts: Codable, Sendable {
    public static let cap = 2000

    private struct Entry: Codable, Sendable {
        var verdict: DarkSiteVerdict
        var date: Date
    }

    private var entries: [String: Entry] = [:]

    public init() {}

    public var count: Int { entries.count }

    public func verdict(for host: String) -> DarkSiteVerdict? {
        entries[SitePermissionRecord.key(for: host)]?.verdict
    }

    public mutating func record(_ verdict: DarkSiteVerdict, for host: String, now: Date) {
        entries[SitePermissionRecord.key(for: host)] = Entry(verdict: verdict, date: now)
        while entries.count > Self.cap, let oldest = entries.min(by: { $0.value.date < $1.value.date })?.key {
            entries[oldest] = nil
        }
    }

    public mutating func removeAll() { entries = [:] }
}
