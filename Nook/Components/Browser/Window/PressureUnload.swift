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
    ///   - settled: for a level that was read and not sent: whether the page has been off screen long enough to go.
    static func pick<Page>(
        ordinary: [Page], pinned: [Page], critical: Bool, loaded: Int, keepCount: Int?, fraction: Double,
        settled: (Page) -> Bool = { _ in true }
    ) -> [Page] {
        // A pinned page is a candidate only while no ordinary page is out of use at all, whether that one may go
        // yet or not.
        let candidates = (ordinary.isEmpty ? pinned : ordinary).filter(settled)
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

/// The system's own memory pressure level, for an app the system seldom tells of it.
enum SystemMemoryPressure {
    enum Level: Equatable { case normal, warning, critical }

    /// A value of `kern.memorystatus_vm_pressure_level`: the bits the system sends with its events (1 normal,
    /// 2 warning, 4 critical).
    static func level(of raw: Int32) -> Level {
        raw & 4 != 0 ? .critical : raw & 2 != 0 ? .warning : .normal
    }

    /// Nil when the system does not answer.
    static func level() -> Level? {
        var raw: Int32 = 0
        var size = MemoryLayout<Int32>.size
        guard sysctlbyname("kern.memorystatus_vm_pressure_level", &raw, &size, nil, 0) == 0 else { return nil }
        return level(of: raw)
    }

    /// Whether a page last on screen at `lastOnScreen` has been away long enough for a read level to take it. A read
    /// level acts for as long as the pressure lasts, and must not unload the page a person has just left. A page of
    /// unknown history stays.
    static func settled(lastOnScreen: Date?, now: Date, for interval: TimeInterval) -> Bool {
        guard let lastOnScreen else { return false }
        return now.timeIntervalSince(lastOnScreen) >= interval
    }
}
