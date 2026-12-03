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
        return LocalNetworkHost.contains(host)
    }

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
        if name == nil, let head = String(data: data.prefix(100), encoding: .isoLatin1),
           head.hasPrefix("@charset \""), let end = head.range(of: "\";") {
            name = String(head[head.index(head.startIndex, offsetBy: 10)..<end.lowerBound])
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
