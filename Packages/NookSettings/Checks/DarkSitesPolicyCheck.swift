// Licensed under GPL-3.0. See LICENSE.
//
//  DarkSitesPolicyCheck.swift
//  Nook
//
//  Darken light sites: which mode a page gets from the switch, the site's choice, a Boost and the
//  cached verdict; the site choice record; and the verdict cache's cap and round trip. NookSettings
//  has no test target, so this compiles the shipped source directly:
//
//    swiftc Packages/NookSettings/Sources/NookSettings/SitePermission.swift \
//           Packages/NookSettings/Sources/NookSettings/DarkSites.swift \
//           Packages/NookSettings/Checks/DarkSitesPolicyCheck.swift -o /tmp/dark-sites-policy && /tmp/dark-sites-policy
//

import Foundation

@main
struct DarkSitesPolicyCheck {
    static func main() {
        let m = DarkSitesPolicy.mode
        precondition(m(false, true, .alwaysDark, false, nil) == .off)          // Nook light: always off
        precondition(m(true, true, .alwaysDark, true, nil) == .off)            // Boost Dark page wins
        precondition(m(true, true, .never, false, .light) == .off)
        precondition(m(true, false, .alwaysDark, false, nil) == .on)           // Always Dark with the switch off
        precondition(m(true, true, .alwaysDark, false, .dark) == .on)
        precondition(m(true, false, .automatic, false, .light) == .off)
        precondition(m(true, true, .automatic, false, nil) == .detect(nil))
        precondition(m(true, true, .automatic, false, .dark) == .detect(.dark))

        var sites: [String: SitePermissionRecord] = [:]
        sites.update("WWW.MercadoLivre.com.br") { $0.darkSite = .never }
        precondition(sites.darkSiteChoice(for: "mercadolivre.com.br") == .never)
        precondition(sites.darkSiteChoice(for: "other.com") == .automatic)
        sites.update("mercadolivre.com.br") { $0.darkSite = nil }
        precondition(sites.isEmpty)                                            // an empty record is dropped
        // A record saved before this field existed, in the shape the encoder really writes.
        let old = #"{"host":"a.com","policies":[],"autoplay":"never"}"#
        let decoded = try! JSONDecoder().decode(SitePermissionRecord.self, from: Data(old.utf8))
        precondition(decoded.darkSite == nil && decoded.autoplay == .never)

        var v = DarkSiteVerdicts()
        let t0 = Date(timeIntervalSince1970: 0)
        v.record(.light, for: "WWW.Amazon.com.br", now: t0)
        precondition(v.verdict(for: "amazon.com.br") == .light)
        for i in 0..<DarkSiteVerdicts.cap { v.record(.dark, for: "h\(i).com", now: t0.addingTimeInterval(Double(i + 1))) }
        precondition(v.count == DarkSiteVerdicts.cap && v.verdict(for: "amazon.com.br") == nil)   // the oldest goes first
        let back = try! JSONDecoder().decode(DarkSiteVerdicts.self, from: JSONEncoder().encode(v))
        precondition(back.count == v.count && back.verdict(for: "h5.com") == .dark)
        v.removeAll(); precondition(v.count == 0)
        print("DarkSitesPolicyCheck: ok")
    }
}
