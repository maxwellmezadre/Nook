// Licensed under GPL-3.0. See LICENSE.
// swiftc Nook/Components/Browser/Window/PressureUnload.swift scripts/tests/PressureUnloadCheck.swift -o /tmp/pressure-unload && /tmp/pressure-unload

// Covers the rule alone. Which pages are out of use and which are pinned is decided in TabCompositorManager,
// which needs the app and has no check.

import Foundation

@main
struct PressureUnloadCheck {
    static func main() {
        var failures = 0
        func expect(_ got: [String], _ want: [String], _ what: String) {
            if got != want { failures += 1; print("FAIL \(what): got \(got), want \(want)") }
        }
        func pick(_ ordinary: [String], _ pinned: [String], critical: Bool, loaded: Int, keep: Int? = nil,
                  fraction: Double = 0.5) -> [String] {
            PressureUnload.pick(ordinary: ordinary, pinned: pinned, critical: critical, loaded: loaded, keepCount: keep,
                                fraction: fraction)
        }
        // A warning: the least important ordinary page, and no pinned page while an ordinary one is left.
        expect(pick(["a", "b"], ["P"], critical: false, loaded: 4), ["a"], "a warning takes one ordinary page")
        expect(pick(["a"], ["P", "Q"], critical: false, loaded: 4), ["a"], "a pinned page stays while an ordinary one is left")
        // No ordinary page left: the least important pinned page goes.
        expect(pick([], ["P", "Q"], critical: false, loaded: 3), ["P"], "a warning with pinned pages only")
        // Critical: the mode's share of the candidates, rounded up, and of one kind only.
        expect(pick(["a", "b", "c"], ["P"], critical: true, loaded: 5), ["a", "b"], "critical takes half, rounded up")
        expect(pick(["a", "b", "c", "d"], [], critical: true, loaded: 5, fraction: 0.25), ["a"], "critical takes a quarter in Performance")
        expect(pick([], ["P", "Q", "R"], critical: true, loaded: 4), ["P", "Q"], "critical with pinned pages only")
        expect(pick(["a"], ["P"], critical: true, loaded: 3), ["a"], "critical that takes the last ordinary page leaves the pinned one")
        // Power Saving at every level: all but the page on screen and its keep count.
        expect(pick(["a", "b", "c", "d"], ["P"], critical: false, loaded: 6, keep: 2), ["a", "b", "c"], "Power Saving keeps two besides the one on screen")
        expect(pick(["a"], [], critical: true, loaded: 3, keep: 2), [], "Power Saving with nothing above its keep count")
        expect(pick([], ["P", "Q", "R"], critical: false, loaded: 4, keep: 2), ["P"], "Power Saving reaches pinned pages last")
        expect(pick([], ["P", "Q", "R"], critical: true, loaded: 5, keep: 2), ["P", "Q"], "Power Saving, critical, pinned pages only")
        expect(pick(["a"], ["P", "Q"], critical: true, loaded: 5, keep: 2), ["a"], "Power Saving asking for more than the ordinary pages takes no pinned page in the same event")
        expect(pick(["a"], [], critical: false, loaded: 2, keep: 2), [], "Power Saving below its keep count")
        // Nothing out of use: nothing goes.
        expect(pick([], [], critical: true, loaded: 1), [], "nothing to give up")
        if failures > 0 { exit(1) }
        print("PressureUnloadCheck passed")
    }
}
