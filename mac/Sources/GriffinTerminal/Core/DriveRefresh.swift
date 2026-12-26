import Foundation

// Keeping a copy on the drive current.
//
// The pull used to ask one question of a project file: is a file of
// this name on the drive? If so it moved on. So the first version a
// member received was the version they kept, and a report that had
// been saved a dozen times still opened from Finder as its first,
// empty save.
//
// Replacing a file on somebody's disk is the one thing in this engine
// that can lose their work, so every rule here fails toward leaving
// the copy alone. Three things make a replacement safe:
//
//   A record. Once the drive knows which stored file a copy was made
//   from, and that the copy has not been touched since, a different
//   stored file on the server can only be a newer one.
//
//   A real clock for the first look. A copy with no record yet is
//   judged against when the server's file was WRITTEN, which the
//   storage layer knows. The artifact's updatedAt is no use for this:
//   it moves when text is extracted or a title changes, and on one
//   real drive it called four in ten untouched files changed.
//
//   A copy kept. Whatever is replaced is first copied off the drive
//   and held for thirty days, so a wrong call costs a trip to a folder
//   rather than the file.
enum DriveRefresh {

    // MARK: What is known about one copy

    /// What the drive last agreed with the server about one file: the
    /// stored file the copy was made from, and how the copy looked on
    /// disk at that moment. A copy that still looks like its record is
    /// a copy nobody has edited.
    struct Record: Codable, Equatable, Sendable {
        var item: String
        var size: Int
        var mtime: Double

        init(item: String, size: Int, mtime: Double) {
            self.item = item
            self.size = size
            self.mtime = mtime
        }

        init(item: String, matching local: Local) {
            self.init(item: item, size: local.size, mtime: local.mtime)
        }

        /// A copy that was changed here and never reached the server.
        /// It can match nothing on disk, so it is never read as clean
        /// and never replaced. A later push writes a real record over
        /// it.
        static func edited(basedOn item: String) -> Record {
            Record(item: item, size: -1, mtime: 0)
        }
    }

    /// A file as the disk reports it.
    struct Local: Equatable, Sendable {
        var size: Int
        /// Content modification, seconds since 1970.
        var mtime: Double
        /// The latest moment anything put these bytes here: modified,
        /// created or added to the folder. A file dragged in by Finder
        /// keeps the modification date it had elsewhere, so that date
        /// alone would make a paper dropped in yesterday look years
        /// older than the upload it caused.
        var arrived: Double

        func matches(_ record: Record) -> Bool {
            record.size == size && abs(record.mtime - mtime) < 0.01
        }
    }

    /// Read from the disk, not from the URL.
    ///
    /// A URL remembers the resource values it was last asked for, so
    /// asking the same URL again after the file changed returns the
    /// size and date from BEFORE the change. Every check here is a
    /// second look at a path already looked at once, which makes that
    /// memory exactly wrong: a copy saved a moment ago read as
    /// untouched, and a copy just replaced was recorded as it used to
    /// be. A fresh URL has nothing to remember.
    static func stat(_ url: URL) -> Local? {
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey,
                                         .creationDateKey, .addedToDirectoryDateKey,
                                         .isRegularFileKey]
        var fresh = URL(fileURLWithPath: url.path)
        fresh.removeAllCachedResourceValues()
        guard let v = try? fresh.resourceValues(forKeys: keys),
              v.isRegularFile == true,
              let size = v.fileSize,
              let modified = v.contentModificationDate else { return nil }
        let m = modified.timeIntervalSince1970
        let arrived = [v.creationDate, v.addedToDirectoryDate]
            .compactMap { $0?.timeIntervalSince1970 }
            .reduce(m, max)
        return Local(size: size, mtime: m, arrived: arrived)
    }

    // MARK: The two decisions

    enum Known: Equatable {
        /// The copy was made from the file the server holds now.
        case current
        /// The server holds a different file and the copy is untouched.
        case replace
        /// The server holds a different file and the copy was changed
        /// here. Local edits win; that is the engine's first rule.
        case keep
    }

    /// With a record, no question has to be asked of the server.
    static func decide(record: Record, serverItem: String, local: Local) -> Known {
        if record.item == serverItem { return .current }
        return local.matches(record) ? .replace : .keep
    }

    enum First: Equatable {
        /// Same file: remember it, touch nothing.
        case adopt
        /// Same size, but stored after this copy was written. Rare, and
        /// worth one download to be sure.
        case compare
        /// A different file, stored after this copy was written.
        case replace
        /// A different file, and this copy is clearly the newer of the
        /// two: an edit that never went up.
        case edited
        /// Not enough to go on. Leave the copy alone, and remember
        /// nothing, so the question is asked again when the server's
        /// file next changes.
        case unknown
    }

    /// How much later the server's file must be than the copy before it
    /// counts as newer. An upload lands a few seconds after the save
    /// that caused it, so without slack every file a member ever pushed
    /// would look older than its own upload.
    static let slack: TimeInterval = 60

    /// The first look at a copy with no record, from the server's size
    /// for the stored file and when that file was written.
    ///
    /// Two different files written within the slack of each other are
    /// called neither way. "Edited" is a verdict that lasts: a copy
    /// marked so is never replaced again. A download followed half a
    /// minute later by a new save on the server looks exactly like an
    /// edit by the clock, and marking it one would freeze the member on
    /// the old version for good.
    static func decide(serverSize: Int?, serverCreated: Date?, local: Local) -> First {
        guard let serverSize else { return .unknown }
        let ahead = serverCreated.map { $0.timeIntervalSince1970 - local.arrived }
        if serverSize == local.size {
            return (ahead ?? 0) > slack ? .compare : .adopt
        }
        guard let ahead else { return .unknown }
        if ahead > slack { return .replace }
        if ahead < -slack { return .edited }
        return .unknown
    }

    /// A copy that is exactly the first part of the full file, and
    /// shorter than it. Nobody edits a document into a strict prefix of
    /// its other version by accident of typing; a download that stopped
    /// early produces exactly that.
    static func isCutOff(_ copy: Data, of full: Data) -> Bool {
        copy.count < full.count && full.prefix(copy.count) == copy
    }

    /// Written in one go and not touched since: created and last
    /// modified at the same moment. Every file this app downloads
    /// looks like that. A document somebody has worked on almost never
    /// does, because a save moves the second date and leaves the first.
    static func writtenOnce(_ url: URL) -> Bool {
        var fresh = URL(fileURLWithPath: url.path)
        fresh.removeAllCachedResourceValues()
        guard let v = try? fresh.resourceValues(forKeys: [.creationDateKey,
                                                          .contentModificationDateKey]),
              let made = v.creationDate, let changed = v.contentModificationDate else { return false }
        return abs(changed.timeIntervalSince(made)) <= 2
    }

    /// One file artifact, as much of it as deciding ownership needs.
    struct Titled: Equatable, Sendable {
        var id: Int
        var title: String
        var updated: String?
    }

    /// Which row owns the file on the drive, for each title.
    ///
    /// The row touched last, and the higher id between two touched
    /// together. The server writes every timestamp in one fixed form,
    /// so they order as text.
    static func owners(of rows: [Titled]) -> [String: Int] {
        var best: [String: Titled] = [:]
        for row in rows {
            guard let held = best[row.title] else {
                best[row.title] = row
                continue
            }
            let a = (row.updated ?? "", row.id)
            let b = (held.updated ?? "", held.id)
            if a > b { best[row.title] = row }
        }
        return best.mapValues(\.id)
    }

    /// Storage times arrive with and without fractional seconds.
    static func date(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: iso) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: iso)
    }

    // MARK: Open documents

    /// The lock files an office suite may keep beside an open document.
    ///
    /// Excel and PowerPoint put "~$" in front of the whole name. Word
    /// does the same for short names and overwrites the first one or
    /// two characters of longer ones. All are checked: a false match
    /// only delays a refresh, and a miss would swap the file out from
    /// under an open document, whose next save would then put the old
    /// text back on the server.
    ///
    /// Pages, Numbers and TextEdit keep no lock file and cannot be seen
    /// this way. They notice the change themselves and ask before
    /// saving over it.
    static func lockNames(for name: String) -> [String] {
        // LibreOffice writes ".~lock.Report.docx#".
        var out = ["~$" + name, ".~lock." + name + "#"]
        if name.count > 1 { out.append("~$" + name.dropFirst(1)) }
        if name.count > 2 { out.append("~$" + name.dropFirst(2)) }
        return out
    }

    static func isOpenInOffice(_ url: URL) -> Bool {
        let dir = url.deletingLastPathComponent()
        return lockNames(for: url.lastPathComponent).contains {
            FileManager.default.fileExists(atPath: dir.appendingPathComponent($0).path)
        }
    }

    // MARK: The write

    enum Outcome: Equatable, Sendable {
        /// The bytes were already these. Nothing was written.
        case same(Local)
        /// The new bytes are on disk; this is how they look there.
        case replaced(Local)
        /// The copy changed while we were fetching, or is open. Left
        /// exactly as it was.
        case busy
        case failed
    }

    /// Put `bytes` where `dest` is, if and only if the copy is still
    /// the one the decision was made about.
    ///
    /// The old copy is copied to `keep` first, and a failure to keep it
    /// stops the replacement: the kept copy is the whole safety of a
    /// wrong call. It goes outside the drive on purpose. The drive's
    /// own Trash is read as a request to remove the file from the
    /// project, which is the last thing a refresh should ask for.
    static func replace(at dest: URL, with bytes: Data,
                        expecting was: Local, keepOldAt keep: URL) -> Outcome {
        let fm = FileManager.default
        guard let now = stat(dest), now.size == was.size,
              abs(now.mtime - was.mtime) < 0.01 else { return .busy }
        if isOpenInOffice(dest) { return .busy }
        if now.size == bytes.count, let old = try? Data(contentsOf: dest), old == bytes {
            return .same(now)
        }
        do {
            try fm.createDirectory(at: keep.deletingLastPathComponent(),
                                   withIntermediateDirectories: true)
            if fm.fileExists(atPath: keep.path) { try fm.removeItem(at: keep) }
            try fm.copyItem(at: dest, to: keep)
        } catch {
            return .failed
        }
        // Once more, as late as it can be asked. Reading and copying the
        // old file took time, and a save that landed during it is in
        // neither the kept copy nor the new bytes.
        guard let late = stat(dest), late == now, !isOpenInOffice(dest) else {
            try? fm.removeItem(at: keep)
            return .busy
        }
        do {
            try bytes.write(to: dest, options: .atomic)
        } catch {
            try? fm.removeItem(at: keep)
            return .failed
        }
        guard let after = stat(dest) else { return .failed }
        return .replaced(after)
    }

    // MARK: Kept copies

    private static var support: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory,
                                            in: .userDomainMask)[0]
            .appendingPathComponent("Griffin Terminal", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        return base
    }

    /// Where replaced copies are held, one folder a day.
    static var keptRoot: URL { support.appendingPathComponent("Replaced files", isDirectory: true) }

    static let keptDays = 30

    private static func dayFormatter(_ zone: TimeZone, _ format: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = zone
        f.dateFormat = format
        return f
    }

    /// `<root>/2026-12-26/ACME/Reports/Report 16.52.07.docx`: the day,
    /// then the path as it sat on the drive, with the time in the name
    /// so two replacements of one file in a day keep both.
    static func keptURL(root: URL, volumePath: String, at date: Date,
                        zone: TimeZone = .current) -> URL {
        let day = dayFormatter(zone, "yyyy-MM-dd").string(from: date)
        let time = dayFormatter(zone, "HH.mm.ss").string(from: date)
        let path = volumePath as NSString
        let name = path.lastPathComponent as NSString
        let ext = name.pathExtension
        let stem = name.deletingPathExtension
        let kept = ext.isEmpty ? "\(stem) \(time)" : "\(stem) \(time).\(ext)"
        return root
            .appendingPathComponent(day, isDirectory: true)
            .appendingPathComponent(path.deletingLastPathComponent, isDirectory: true)
            .appendingPathComponent(kept)
    }

    /// Drop the day folders older than the holding period. Only folders
    /// named as days are touched, so nothing a person put here by hand
    /// is ever removed.
    static func prune(_ root: URL, now: Date = Date(), zone: TimeZone = .current) {
        let fm = FileManager.default
        let f = dayFormatter(zone, "yyyy-MM-dd")
        let cutoff = now.addingTimeInterval(-Double(keptDays) * 86_400)
        for name in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] {
            guard name.count == 10, let day = f.date(from: name), day < cutoff else { continue }
            try? fm.removeItem(at: root.appendingPathComponent(name, isDirectory: true))
        }
    }

    // MARK: The records on disk

    /// Kept across launches. Held only in memory, every launch would
    /// start with no records and ask the server about every file on
    /// the drive again.
    static var recordsURL: URL { support.appendingPathComponent("drive-records.json") }

    static func load(_ url: URL) -> [String: Record] {
        guard let data = try? Data(contentsOf: url),
              let out = try? JSONDecoder().decode([String: Record].self, from: data)
        else { return [:] }
        return out
    }

    static func save(_ records: [String: Record], to url: URL) {
        guard let data = try? JSONEncoder().encode(records) else { return }
        try? data.write(to: url, options: .atomic)
    }
}
