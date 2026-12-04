// Licensed under GPL-3.0. See LICENSE.
//
//  DarkSitesFetchPolicy.swift
//  Nook
//
//  What Dark Reader may ask Nook to fetch. The page picks the URLs its CSS names and can read
//  the fetched CSS, so the rules are strict: http(s) only, no local-network hosts unless the
//  page itself is on the local network, and only the content type the request asked for.
//

import Foundation
import Network

enum DarkSitesFetchPolicy {
    static let maxBytes: [String: Int] = ["css": 5_000_000, "image": 10_000_000]

    /// Local-network hosts plus the unspecified addresses, which a connect treats as this machine.
    private static func isLocal(_ host: String) -> Bool {
        let bare = host.hasPrefix("[") && host.hasSuffix("]") ? String(host.dropFirst().dropLast()) : host
        if bare == "0.0.0.0" || bare == "::" { return true }
        // IPv4-mapped IPv6 (::ffff:10.0.0.1) reaches the IPv4 host.
        if let range = bare.lowercased().range(of: "::ffff:"), range.lowerBound == bare.startIndex,
           bare[range.upperBound...].contains(".") {
            return isLocal(String(bare[range.upperBound...]))
        }
        // CGNAT (100.64.0.0/10): Tailscale gives its devices these addresses, and MagicDNS names resolve there.
        if let v4 = IPv4Address(bare), v4.rawValue[0] == 100, (64...127).contains(v4.rawValue[1]) { return true }
        return LocalNetworkHost.contains(host)
    }

    /// True when the page is on the local network, where its fetches are not address-checked.
    static func isLocalPage(_ pageURL: URL) -> Bool { pageURL.host.map(isLocal) == true }

    private static func allowed(host: String, pageURL: URL) -> Bool {
        !isLocal(host) || pageURL.host.map(isLocal) == true
    }

    static func allows(_ url: URL, pageURL: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host, !host.isEmpty,
              url.user == nil, url.password == nil
        else { return false }
        return allowed(host: host, pageURL: pageURL)
    }

    /// An address from `URLSessionTaskTransactionMetrics.remoteAddress`, possibly with a port or zone.
    static func allowsRemoteAddress(_ address: String, pageURL: URL) -> Bool {
        var address = address
        if address.hasPrefix("["), let close = address.firstIndex(of: "]") {
            address = String(address[address.index(after: address.startIndex)..<close])
        } else if address.filter({ $0 == ":" }).count == 1, let colon = address.firstIndex(of: ":") {
            address = String(address[..<colon])
        }
        if let zone = address.firstIndex(of: "%") { address = String(address[..<zone]) }
        guard !address.isEmpty else { return false }
        return allowed(host: address, pageURL: pageURL)
    }

    /// True when the person's blocker refuses the page this stylesheet or image, so Nook does not
    /// fetch it either. `blocking` is false when the blocker is off, or off for the site or the tab;
    /// `matches` is `BlockerEngine.matches(url:sourceURL:type:)`.
    static func blockedByBlocker(_ url: URL, kind: String, pageURL: URL, blocking: Bool,
                                 matches: (_ url: String, _ sourceURL: String, _ type: String) -> Bool) -> Bool {
        blocking && matches(url.absoluteString, pageURL.absoluteString, kind == "css" ? "stylesheet" : "image")
    }

    /// The URL a fetch is made and cached under: the same resource, with the partition (data store and
    /// top site) as its fragment. URLCache keys on the whole URL and a request never sends its fragment,
    /// so a copy cached for one profile or top site never answers another, and a page cannot time a
    /// sheet to learn which sites were visited elsewhere.
    static func cacheURL(_ url: URL, partition: String) -> URL? {
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        components?.fragment = "nook-partition=" + partition
        return components?.url
    }

    static func accepts(mimeType: String?, kind: String) -> Bool {
        guard let mime = mimeType?.lowercased().split(separator: ";").first?.trimmingCharacters(in: .whitespaces) else { return false }
        switch kind {
        case "css": return mime == "text/css"
        case "image": return mime.hasPrefix("image/")
        default: return false
        }
    }

    /// CSS bytes as UTF-8, from the response's charset or a leading `@charset "…";`. Nil when the
    /// charset is unknown or the bytes do not fit it.
    static func utf8CSS(_ data: Data, textEncodingName: String?) -> Data? {
        let bom = Data([0xEF, 0xBB, 0xBF])
        let data = data.starts(with: bom) ? data.dropFirst(3) : data[...]
        var name = textEncodingName
        let lead = Array("@charset \"".utf8)
        let head = Array(data.prefix(100))
        // Bytes only, so a short or odd body cannot make an invalid range.
        if name == nil, head.starts(with: lead) {
            // A malformed @charset rule (no closing quote) is refused.
            guard let end = head[lead.count...].firstIndex(of: UInt8(ascii: "\"")) else { return nil }
            name = String(decoding: head[lead.count..<end], as: UTF8.self)
        }
        var encoding = String.Encoding.utf8
        if let name {
            let cf = CFStringConvertIANACharSetNameToEncoding(name as CFString)
            guard cf != kCFStringEncodingInvalidId else { return nil }
            encoding = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(cf))
        }
        if encoding == .utf8 { return String(data: data, encoding: .utf8) == nil ? nil : Data(data) }
        return String(data: data, encoding: encoding).map { Data($0.utf8) }
    }
}
