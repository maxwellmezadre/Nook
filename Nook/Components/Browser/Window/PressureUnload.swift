// Licensed under GPL-3.0. See LICENSE.
import Foundation

/// Which pages a memory pressure event unloads.
enum PressureUnload {
    /// `ordinary` and `pinned` hold the pages nobody sees, hears or drives, least important first. Pinned tabs and
    /// favorites go only when no ordinary page is left: on a Mac short of memory they are often the largest pages,
    /// and nothing else ever lets go of them. They load again when visited. One event takes pages of one kind
    /// only: when it asks for more than the ordinary pages there are, the pinned ones wait for the next event.
    /// - Parameters:
    ///   - loaded: every page that is not unloaded, in any window, the ones on screen included.
    ///   - keepCount: Power Saving's number of pages to keep besides the one on screen; nil in the other modes.
    ///   - fraction: the share of the candidates a critical event unloads in the other modes.
    static func pick<Page>(
        ordinary: [Page], pinned: [Page], critical: Bool, loaded: Int, keepCount: Int?, fraction: Double
    ) -> [Page] {
        let candidates = ordinary.isEmpty ? pinned : ordinary
        let count: Int
        if !critical, keepCount == nil {
            // A warning asks for room, so the least important page goes and the rest stay.
            count = 1
        } else if let keepCount {
            // Power Saving at every level: all but the page on screen and the keepCount most recent.
            count = max(0, loaded - 1 - keepCount)
        } else {
            count = Int((Double(candidates.count) * fraction).rounded(.up))
        }
        return Array(candidates.prefix(count))
    }
}
