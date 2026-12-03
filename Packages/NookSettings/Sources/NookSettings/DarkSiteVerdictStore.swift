// Licensed under GPL-3.0. See LICENSE.
//
//  DarkSiteVerdictStore.swift
//  Nook
//
//  Verdicts live in DarkSiteVerdicts.json beside Boosts.json, read and written off the main thread.
//

import Foundation
import os

public final class DarkSiteVerdictStore: @unchecked Sendable {
    public let fileURL: URL
    private let queue = DispatchQueue(label: "com.gstudios.nook.dark-site-verdicts", qos: .utility)

    public init(fileURL: URL = DarkSiteVerdictStore.defaultFileURL) {
        self.fileURL = fileURL
    }

    public static var defaultFileURL: URL {
        BoostStore.defaultFileURL.deletingLastPathComponent().appendingPathComponent("DarkSiteVerdicts.json")
    }

    public static func read(from url: URL) -> DarkSiteVerdicts {
        guard let data = try? Data(contentsOf: url) else { return DarkSiteVerdicts() }
        if let decoded = try? JSONDecoder().decode(DarkSiteVerdicts.self, from: data) { return decoded }
        // Unreadable: keep a copy before the next save replaces it.
        let backup = url.appendingPathExtension("bak")
        try? FileManager.default.removeItem(at: backup)
        try? FileManager.default.copyItem(at: url, to: backup)
        Logger(subsystem: "com.gstudios.nook", category: "DarkSites")
            .error("DarkSiteVerdicts.json could not be decoded; copied to \(backup.lastPathComponent, privacy: .public)")
        return DarkSiteVerdicts()
    }

    public static func write(_ verdicts: DarkSiteVerdicts, to url: URL) {
        guard let data = try? JSONEncoder().encode(verdicts) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }

    public func load() async -> DarkSiteVerdicts {
        await withCheckedContinuation { cont in
            queue.async { cont.resume(returning: Self.read(from: self.fileURL)) }
        }
    }

    /// Returns once every queued write has finished.
    public func flush() { queue.sync {} }

    /// Writes run in order on one queue, so the last save is the file.
    public func save(_ verdicts: DarkSiteVerdicts) {
        queue.async { Self.write(verdicts, to: self.fileURL) }
    }
}
