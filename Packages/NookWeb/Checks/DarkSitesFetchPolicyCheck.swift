// Licensed under GPL-3.0. See LICENSE.
//
//  DarkSitesFetchPolicyCheck.swift
//  Nook
//
//  What Dark Reader may ask Nook to fetch for a page:
//
//    swiftc Packages/NookWeb/Sources/NookWeb/LocalNetworkHost.swift \
//           Packages/NookWeb/Sources/NookWeb/DarkSitesFetchPolicy.swift \
//           Packages/NookWeb/Checks/DarkSitesFetchPolicyCheck.swift -o /tmp/dsfp && /tmp/dsfp
//

import Foundation

@main
struct DarkSitesFetchPolicyCheck {
    static func main() {
        let page = URL(string: "https://www.mercadolivre.com.br/")!, local = URL(string: "http://192.168.0.10/")!
        precondition(DarkSitesFetchPolicy.allows(URL(string: "https://http2.mlstatic.com/a.css")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "file:///etc/passwd")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "data:text/css,a{}")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "ftp://example.com/a.css")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "https://user:pw@example.com/a.css")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "http://192.168.0.1/style.css")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "http://localhost:8080/a.css")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "http://0.0.0.0/a.css")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "http://[::]/a.css")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "http://[::1]/a.css")!, pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "http://router.local/a.css")!, pageURL: page))
        precondition(DarkSitesFetchPolicy.allows(URL(string: "http://192.168.0.10/a.css")!, pageURL: local))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("10.0.0.1", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("::1", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("fe80::1%en0", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("0.0.0.0", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("::", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("127.0.0.1:8080", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("[::1]:443", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("::ffff:10.0.0.1", pageURL: page))
        precondition(DarkSitesFetchPolicy.allowsRemoteAddress("10.0.0.1", pageURL: local))
        precondition(DarkSitesFetchPolicy.allowsRemoteAddress("151.101.1.1", pageURL: page))
        precondition(DarkSitesFetchPolicy.allowsRemoteAddress("151.101.1.1:443", pageURL: page))
        precondition(DarkSitesFetchPolicy.allowsRemoteAddress("2606:4700::1111", pageURL: page))
        // CGNAT (100.64.0.0/10): Tailscale's addresses, where its MagicDNS names resolve, count as local.
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("100.64.0.1", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("100.101.102.103:443", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allowsRemoteAddress("::ffff:100.127.255.254", pageURL: page))
        precondition(!DarkSitesFetchPolicy.allows(URL(string: "http://100.100.100.100/a.css")!, pageURL: page))
        precondition(DarkSitesFetchPolicy.allowsRemoteAddress("100.63.255.255", pageURL: page))
        precondition(DarkSitesFetchPolicy.allowsRemoteAddress("100.128.0.1", pageURL: page))
        precondition(DarkSitesFetchPolicy.allows(URL(string: "https://100.64.0.1.example.com/a.css")!, pageURL: page))
        precondition(DarkSitesFetchPolicy.allows(URL(string: "http://100.64.0.2/a.css")!, pageURL: URL(string: "http://100.64.0.1/")!))
        precondition(DarkSitesFetchPolicy.accepts(mimeType: "text/css", kind: "css"))
        precondition(!DarkSitesFetchPolicy.accepts(mimeType: "text/html", kind: "css"))
        precondition(DarkSitesFetchPolicy.accepts(mimeType: "image/webp", kind: "image"))
        precondition(!DarkSitesFetchPolicy.accepts(mimeType: "application/json", kind: "image"))
        precondition(!DarkSitesFetchPolicy.accepts(mimeType: nil, kind: "css"))
        precondition(!DarkSitesFetchPolicy.accepts(mimeType: "text/css", kind: "other"))

        // The person's blocker: what it refuses the page, Nook does not fetch either, asked as its own type.
        var asked: [String] = []
        let blocker = { (url: String, source: String, type: String) -> Bool in
            asked.append("\(type) \(url) \(source)")
            return url.contains("ads.")
        }
        let ads = URL(string: "https://ads.example/a.css")!
        precondition(DarkSitesFetchPolicy.blockedByBlocker(ads, kind: "css", pageURL: page, blocking: true, matches: blocker))
        precondition(asked == ["stylesheet https://ads.example/a.css https://www.mercadolivre.com.br/"])
        precondition(DarkSitesFetchPolicy.blockedByBlocker(URL(string: "https://ads.example/b.png")!, kind: "image", pageURL: page,
                                                           blocking: true, matches: blocker))
        precondition(asked.last == "image https://ads.example/b.png https://www.mercadolivre.com.br/")
        precondition(!DarkSitesFetchPolicy.blockedByBlocker(URL(string: "https://http2.mlstatic.com/a.css")!, kind: "css", pageURL: page,
                                                            blocking: true, matches: blocker))
        // The blocker off, or off for this site or tab: nothing is refused, and the rules are not asked.
        asked = []
        precondition(!DarkSitesFetchPolicy.blockedByBlocker(ads, kind: "css", pageURL: page, blocking: false, matches: blocker))
        precondition(asked.isEmpty)

        // The fetch cache keeps each profile's and each top site's copies apart: the partition goes in the
        // fragment, which URLCache keys on and a request never sends. A hit in one partition never answers
        // another, so a page cannot time a sheet to learn what was visited elsewhere.
        let sheet = URL(string: "https://cdn.example/a.css?v=2#x")!
        let underA = DarkSitesFetchPolicy.cacheURL(sheet, partition: "profile-1/www.a.com")!
        let underB = DarkSitesFetchPolicy.cacheURL(sheet, partition: "profile-1/www.b.com")!
        let otherProfile = DarkSitesFetchPolicy.cacheURL(sheet, partition: "profile-2/www.a.com")!
        precondition(underA.scheme == sheet.scheme && underA.host == sheet.host && underA.path == sheet.path && underA.query == sheet.query)
        precondition(underA != underB && underA != otherProfile)
        let cache = URLCache(memoryCapacity: 1_000_000, diskCapacity: 0, directory: nil)
        let stored = HTTPURLResponse(url: underA, statusCode: 200, httpVersion: "HTTP/1.1",
                                     headerFields: ["Content-Type": "text/css", "Cache-Control": "max-age=600"])!
        cache.storeCachedResponse(CachedURLResponse(response: stored, data: Data("a{}".utf8)), for: URLRequest(url: underA))
        precondition(cache.cachedResponse(for: URLRequest(url: underA)) != nil)
        precondition(cache.cachedResponse(for: URLRequest(url: underB)) == nil)
        precondition(cache.cachedResponse(for: URLRequest(url: otherProfile)) == nil)
        precondition(cache.cachedResponse(for: URLRequest(url: sheet)) == nil)

        // CSS comes back as UTF-8 whatever the page declared.
        let latin1 = Data("a::before{content:\"caf\u{E9}\"}".utf8CSSBytes(.isoLatin1))
        precondition(DarkSitesFetchPolicy.utf8CSS(latin1, textEncodingName: "iso-8859-1").flatMap { String(data: $0, encoding: .utf8) }
                     == "a::before{content:\"caf\u{E9}\"}")
        let declared = Data("@charset \"iso-8859-1\";a::before{content:\"caf\u{E9}\"}".utf8CSSBytes(.isoLatin1))
        precondition(DarkSitesFetchPolicy.utf8CSS(declared, textEncodingName: nil).flatMap { String(data: $0, encoding: .utf8) }?
            .hasSuffix("caf\u{E9}\"}") == true)
        precondition(DarkSitesFetchPolicy.utf8CSS(Data("a{}".utf8), textEncodingName: "utf-8") == Data("a{}".utf8))
        precondition(DarkSitesFetchPolicy.utf8CSS(Data([0xEF, 0xBB, 0xBF]) + Data("a{}".utf8), textEncodingName: nil) == Data("a{}".utf8))
        precondition(DarkSitesFetchPolicy.utf8CSS(Data([0xFF, 0xFE, 0x61]), textEncodingName: nil) == nil)          // not UTF-8, undeclared
        precondition(DarkSitesFetchPolicy.utf8CSS(Data("a{}".utf8), textEncodingName: "no-such-charset") == nil)   // unknown name
        // Short or odd bodies must not trap.
        precondition(DarkSitesFetchPolicy.utf8CSS(Data("@charset \";a{}".utf8), textEncodingName: nil) == nil)       // the reviewer's trap input
        precondition(DarkSitesFetchPolicy.utf8CSS(Data("@charset \"".utf8), textEncodingName: nil) == nil)          // no closing quote
        precondition(DarkSitesFetchPolicy.utf8CSS(Data("@charset".utf8), textEncodingName: nil) != nil)
        precondition(DarkSitesFetchPolicy.utf8CSS(Data(), textEncodingName: nil) == Data())
        print("DarkSitesFetchPolicyCheck: ok")
    }
}

private extension String {
    func utf8CSSBytes(_ encoding: String.Encoding) -> Data { data(using: encoding)! }
}
