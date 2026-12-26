import Foundation
import AppKit

// The Griffin Fund folder, kept in step with the project in both
// directions.
//
// What this is not, yet: the cloud icon in the Finder sidebar with
// download-on-demand placeholders. That is a File Provider extension and
// it needs an App Group entitlement and a provisioning profile, which
// need an Apple ID signed into Xcode. There is a Developer ID on this
// machine but no account in Xcode and no profiles on disk, so an
// extension built today would be refused at load and the location would
// never appear at all.
//
// What this IS: the sync engine underneath it. Put a file in the folder
// and it becomes an artifact everyone sees; change one and the change
// goes up; add one in the terminal and it appears on disk. When the
// entitlement exists, the File Provider becomes a presentation layer
// over exactly this, rather than a rewrite.
//
// Two rules that keep it honest:
//
//   Local edits are pushed, never merged. If a file changed on both
//   sides, the local write wins and the remote version is left in
//   OneDrive rather than deleted, because silently losing somebody's
//   edit is worse than keeping a file nobody opens.
//
//   Nothing is ever deleted from either side. A file vanishing from a
//   watched folder is far more often a move, a rename or a Finder
//   accident than an instruction to remove it from the project.
@MainActor
final class GriffinDrive: ObservableObject {
    static let shared = GriffinDrive()

    struct Status {
        var running = false
        var lastPush: String?
        var lastPull: String?
        var pending = 0
        var error: String?
    }

    @Published private(set) var status = Status()

    private var stream: FSEventStreamRef?
    private var poller: Task<Void, Never>?
    private var activeObserver: NSObjectProtocol?
    private var projectId: Int?
    private var ticker: String?
    /// Path → size, as last reconciled. A file whose size matches what we
    /// last saw is a file we have already dealt with, which is what stops
    /// our own downloads from being read back as local edits.
    private var known: [String: Int] = [:]
    private var pushing = false
    /// True while a pull is materializing files. The download writes on a
    /// background executor and the parent records `known` only after the
    /// await returns, so an FSEvent firing in that gap sent scanAndPush
    /// to walk a just-written file, find it absent from `known`, and
    /// re-upload our own download as a duplicate. The flag closes the
    /// window: no push runs while a pull is landing bytes.
    private var pulling = false

    /// Volume path → which stored file the copy on disk was made from.
    /// This is what lets a pull see that the server now holds a newer
    /// file under a name the drive already has. Without it the first
    /// version a member received was the version they kept.
    private var records = DriveRefresh.load(DriveRefresh.recordsURL)
    private var recordsDirty = false

    /// Copies on the drive with no record yet, waiting for their first
    /// look. Asked about a few at a time: on the launch after this
    /// shipped that is every file on the drive, and asking all at once
    /// would spend the whole request allowance the panels share.
    private var unchecked: [String: Unchecked] = [:]
    private struct Unchecked: Sendable {
        let item: String
        let url: URL
        /// The project row changed after this copy was written. That is
        /// not proof the file did, but these are the only copies that
        /// can be stale, so they are looked at first: the member with a
        /// blank report should not wait behind a thousand files that
        /// cannot have changed.
        let suspect: Bool
        /// Hold off until then. A copy open in Word, or a server that
        /// did not answer, is worth another look in a minute and not in
        /// eight seconds.
        var notBefore: Date? = nil
        /// Looks that ended in "try again". Each one doubles the wait,
        /// to an hour: a copy that can never be settled (no room for
        /// the kept copy, say) must not cost a download a minute for as
        /// long as the app is open.
        var tries = 0
        /// When the copy got here, as read before this app renamed it.
        /// A rename can restamp the folder's "date added", and a stale
        /// copy that looks freshly arrived is judged an edit and kept
        /// for good.
        var arrivedBefore: Double? = nil
        /// How the copy looked the moment this run wrote it, and which
        /// stored file it was, when this run downloaded it. While it
        /// still looks like that nobody has touched it, so whatever
        /// the server holds now may replace it: a download that
        /// stopped early, or a newer file stored seconds later.
        var fresh: Fresh? = nil
    }
    private struct Fresh: Sendable {
        let wrote: DriveRefresh.Local
        let item: String
    }

    /// Copies a first look could not call either way, by the stored
    /// file that was asked about. Without it every pull of the project
    /// would queue them again and ask the same question for the same
    /// answer, eight a cycle, for as long as the app is open.
    private var leftAlone: [String: String] = [:]

    /// When this run last sent each file up. A project listing that
    /// was already on its way back when an upload landed still names
    /// the file from before it, and read naively that says the copy
    /// just sent is the old one.
    private var pushedAt: [String: Date] = [:]

    /// Pulls in a row that found a stale copy open, per project. The
    /// wait doubles to five minutes: a lock file left behind by a
    /// crash looks exactly like an open document, forever.
    private var openWaits: [Int: Int] = [:]
    private static let checksPerCycle = 8
    private var checking = false
    /// The server said to slow down. The first look is the one caller
    /// here that can wait an hour without anybody noticing.
    private var firstLookPausedUntil: Date?

    /// Volume paths the first look is working on right now. The watcher
    /// leaves these alone, so a copy we are in the middle of replacing
    /// is not read as a local edit and pushed straight back. Narrower
    /// than `pulling` on purpose: that flag stops every push, and the
    /// first look runs for minutes after a launch, during which a
    /// member's own save must still go up.
    private var incoming: Set<String> = []

    /// A copy the server has outgrown: which stored file to fetch, and
    /// how the copy looked when that was decided.
    private struct Stale: Sendable {
        let volKey: String
        let item: String
        let dest: URL
        let was: DriveRefresh.Local
    }

    /// Projects to pull again although nothing changed on the server,
    /// and when. A copy that was open in Word could not be replaced;
    /// the fingerprint will not move again to remind us.
    private var lookAgain: [Int: Date] = [:]

    var root: URL? { ticker.map { FinderSync.root(project: $0) } }

    /// Begin watching one project. Idempotent: starting twice on the same
    /// project is a no-op rather than a second watcher racing the first.
    /// Watch the whole volume and keep every project in it. One watcher
    /// on the root rather than one per project: the first path component
    /// is the ticker, so a single tree tells us which project a change
    /// belongs to.
    func startAll() {
        guard !status.running else { return }
        let base = GriffinVolume.mountPoint
        guard FileManager.default.fileExists(atPath: base.path) else { return }
        seedKnown(base)
        startWatching(base)
        DriveRefresh.prune(DriveRefresh.keptRoot)
        poller = Task { [weak self] in
            while !Task.isCancelled {
                await self?.pullAll()
                try? await Task.sleep(for: .seconds(8))
            }
        }
        // Sync the instant the app is brought to the front, so the volume
        // is fresh the moment you look at it instead of up to a poll stale.
        // Added once and kept for the app's life; syncNow no-ops when the
        // engine is stopped.
        if activeObserver == nil {
            activeObserver = NotificationCenter.default.addObserver(
                forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
            ) { [weak self] _ in
                Task { @MainActor in self?.syncNow() }
            }
        }
        status.running = true
    }

    /// Force an immediate whole-volume sync pass, outside the poll cadence.
    /// Used on app activation and available to any view that wants "sync
    /// now". A no-op while the engine is stopped.
    func syncNow() {
        guard status.running else { return }
        Task { await pullAll() }
    }

    /// Ticker → project id, so a change under LISN/ knows where to go.
    private var projectByTicker: [String: Int] = [:]

    /// Fingerprint per project, as last pulled. A project whose count
    /// and high-water mark both match is a project with nothing to
    /// fetch, and skipping it is the whole reason this can run often.
    private var seen: [Int: String] = [:]

    /// One at a time. The poller calls this every eight seconds and so
    /// does every return to the app, and two pulls of one project used
    /// to run side by side: each fetching the same files, each lowering
    /// the flag that keeps the watcher's hands off a download while the
    /// other was still writing. A call that arrives during a pull asks
    /// for one more pass after it, so "sync the moment I look" still
    /// holds.
    private var pullingAll = false
    private var pullAgain = false

    private func pullAll() async {
        if pullingAll {
            pullAgain = true
            return
        }
        pullingAll = true
        defer { pullingAll = false }
        repeat {
            pullAgain = false
            await pullAllOnce()
        } while pullAgain && !Task.isCancelled
    }

    private func pullAllOnce() async {
        struct P: Decodable {
            let id: Int; let ticker: String?
            let artifacts: Int?; let stamp: String?
            /// Count AND timestamp. The timestamp alone misses a
            /// removal; the count alone misses an edit in place.
            var fingerprint: String { "\(artifacts ?? -1)@\(stamp ?? "")" }
        }
        guard let data = try? await API.shared.get("/research/projects/manifest") else { return }
        let list = (try? await API.shared.decode([P].self, from: data)) ?? []
        let listedBefore = listed.count
        let hadProjects = projectsRead
        if !list.isEmpty { projectsRead = true }
        for p in list {
            guard let t = p.ticker, !t.isEmpty else { continue }
            projectByTicker[t.uppercased()] = p.id
            // Unchanged since the last cycle: do not spend a request, and
            // more importantly do not spend the 300KB. Unless a copy was
            // left stale because it was open, in which case the server
            // will not change again to tell us and the clock has to.
            if seen[p.id] == p.fingerprint {
                guard let due = lookAgain[p.id], due <= Date() else { continue }
            }
            lookAgain[p.id] = nil
            projectId = p.id
            ticker = t
            // Recorded only on a complete pull. The comment used to say
            // "a failed fetch is retried next cycle" while the code
            // stamped the fingerprint unconditionally — a transient
            // failure skipped the project until the server changed again.
            if await pull() {
                seen[p.id] = p.fingerprint
            }
        }
        // Once the index exists, and not only when a file happens to
        // change. Something dragged to the Trash while the app was shut
        // fires no filesystem event on the next launch, so without this
        // the gesture is simply lost — which is the bug this feature was
        // written to fix, reappearing one restart later.
        sweepTrash()
        // A save that was passed over goes up before any first look,
        // which would otherwise judge the member's new bytes as a copy
        // of the server's old file. A scan that finds work raises
        // `pushing`, and the first looks then wait a cycle.
        let arrived = listed.count > listedBefore || (projectsRead && !hadProjects)
        if scanWanted || (unlistedWaiting && arrived) { scanAndPush() }
        await checkUnchecked()
        saveRecords()
    }

    private func saveRecords() {
        guard recordsDirty else { return }
        DriveRefresh.save(records, to: DriveRefresh.recordsURL)
        recordsDirty = false
    }

    func start(projectId: Int, ticker: String?) {
        guard self.projectId != projectId || !status.running else { return }
        stop()
        self.projectId = projectId
        self.ticker = ticker
        let base = FinderSync.root(project: ticker)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        seedKnown(base)
        startWatching(base)
        poller = Task { [weak self] in
            while !Task.isCancelled {
                await self?.pull()
                try? await Task.sleep(for: .seconds(12))
            }
        }
        status.running = true
    }

    func stop() {
        if let s = stream {
            FSEventStreamStop(s)
            FSEventStreamInvalidate(s)
            FSEventStreamRelease(s)
            stream = nil
        }
        poller?.cancel()
        poller = nil
        status.running = false
    }

    // MARK: Local → remote

    /// Everything already on disk counts as reconciled at startup.
    /// Without this, the first scan reads every previously synced file as
    /// a brand new local addition and uploads the entire folder back.
    private func seedKnown(_ base: URL) {
        known = [:]
        for (path, size) in Self.walk(base) { known[path] = size }
    }

    private func startWatching(_ base: URL) {
        var ctx = FSEventStreamContext(
            version: 0,
            info: Unmanaged.passUnretained(self).toOpaque(),
            retain: nil, release: nil, copyDescription: nil)
        let callback: FSEventStreamCallback = { _, info, _, _, _, _ in
            guard let info else { return }
            let me = Unmanaged<GriffinDrive>.fromOpaque(info).takeUnretainedValue()
            Task { @MainActor in me.scanAndPush() }
        }
        // A latency of one second coalesces a save that writes a temp file
        // and renames it — which is what Excel and Word both do — into a
        // single event instead of three.
        guard let s = FSEventStreamCreate(
            nil, callback, &ctx,
            [base.path] as CFArray,
            FSEventStreamEventId(kFSEventStreamEventIdSinceNow),
            1.0,
            UInt32(kFSEventStreamCreateFlagFileEvents | kFSEventStreamCreateFlagNoDefer))
        else { return }
        FSEventStreamSetDispatchQueue(s, DispatchQueue.main)
        FSEventStreamStart(s)
        stream = s
    }

    private func scanAndPush() {
        guard !pushing, !pulling else {
            scanWanted = true
            return
        }
        scanWanted = false
        unlistedWaiting = false
        // The volume root, not one project's folder: a single watcher
        // covers every project and the first path segment says which.
        let base = GriffinVolume.mountPoint
        // Before the early return. A trash is a REMOVAL from the tree, so
        // nothing about it shows up as a changed file — checking it after
        // the "nothing changed" guard would mean the sweep only ever ran
        // when something else happened to be saved at the same moment.
        sweepTrash()
        let current = Self.walk(base)
        let changed = current.filter { known[$0.key] != $0.value && !incoming.contains($0.key) }
        guard !changed.isEmpty else { return }
        pushing = true
        status.pending = changed.count
        Task {
            var done = 0
            for (path, size) in changed {
                let url = base.appendingPathComponent(path)
                // Office writes a lock file beside the document while it
                // is open. Uploading ~$Model.xlsx would put junk in the
                // project that nobody could open.
                let name = (path as NSString).lastPathComponent
                if name.hasPrefix("~$") || name.hasPrefix(".") { known[path] = size; continue }
                // Strip the ticker segment: the artifact's title is the
                // path WITHIN its project, and storing LISN/model/x.xlsx
                // would nest every project inside itself on the next pull.
                let segs = path.split(separator: "/").map(String.init)
                guard segs.count >= 2 else { known[path] = size; continue }
                guard let pid = projectByTicker[segs[0].uppercased()] else {
                    // A folder that is no project is settled and never
                    // asked about again. But before the list of projects
                    // has been read once, every folder looks like that,
                    // and a save made in the first seconds, or offline,
                    // was marked done here and never sent.
                    if projectsRead { known[path] = size } else { unlistedWaiting = true }
                    continue
                }
                // Not before the project's rows are in hand. `known` is
                // left alone, so the scan after the listing sees it again.
                guard listed.contains(pid) else {
                    unlistedWaiting = true
                    continue
                }
                let inProject = segs.dropFirst().joined(separator: "/")
                // Read before the upload reads the bytes. If the file is
                // saved again while it is going up, the copy on disk no
                // longer looks like this, and the record below rightly
                // reads as "changed here since".
                let before = DriveRefresh.stat(url)
                do {
                    let item = try await push(url: url, volumePath: path,
                                              path: inProject, projectId: pid)
                    known[path] = size
                    // The server now holds exactly these bytes, under a
                    // stored file it has just named. Without this the
                    // next pull would see a file it does not recognize
                    // behind a copy that changed, and could never again
                    // tell this copy was current.
                    if let item, let before {
                        records[path] = DriveRefresh.Record(item: item, matching: before)
                    } else {
                        records[path] = nil
                    }
                    unchecked[path] = nil
                    leftAlone[path] = nil
                    pushedAt[path] = Date()
                    recordsDirty = true
                    done += 1
                } catch {
                    status.error = "\(name): \(error.localizedDescription)"
                }
            }
            status.pending = 0
            if done > 0 { status.lastPush = "\(done) file\(done == 1 ? "" : "s") at \(Fmt.localStamp())" }
            pushing = false
            saveRecords()
        }
    }

    /// New file → a new artifact. Known file → replace its bytes, so one
    /// spreadsheet stays one row however many times it is saved.
    ///
    /// Returns the stored file the server made of the upload, when its
    /// answer names one.
    ///
    /// The artifact is looked up by the path ON THE VOLUME, among file
    /// artifacts only. Why both halves matter is on fileIdByVolumePath.
    private func push(url: URL, volumePath: String, path: String,
                      projectId pid: Int) async throws -> String? {
        struct Made: Decodable { let id: Int?; let fileRef: String? }
        if let id = fileIdByVolumePath[volumePath] {
            let data = try await API.shared.upload("/research/artifacts/\(id)/file", fileURL: url, fields: [:])
            let made = try? await API.shared.decode(Made.self, from: data)
            return DocumentViewer.itemId(from: made?.fileRef)
        } else {
            let data = try await API.shared.upload(
                "/research/projects/\(pid)/artifacts",
                fileURL: url,
                fields: ["title": path, "kind": Self.kind(for: url)])
            let made = try? await API.shared.decode(Made.self, from: data)
            if let id = made?.id {
                remoteIdByPath[path] = id
                artifactIdByVolumePath[volumePath] = id
                fileIdByVolumePath[volumePath] = id
            }
            return DocumentViewer.itemId(from: made?.fileRef)
        }
    }

    // MARK: Remote → local

    private var remoteIdByPath: [String: Int] = [:]

    /// Artifact id keyed by the path AS IT SITS ON THE VOLUME —
    /// "LISN/filings/complaint.pdf", ticker folder included.
    ///
    /// `remoteIdByPath` cannot serve this. It is keyed by the artifact
    /// title, which is the path WITHIN a project, so two projects each
    /// holding a "model.xlsx" collide and the last pull silently wins.
    /// Guessing wrong here does not render a stale row, it trashes
    /// somebody else's document.
    private var artifactIdByVolumePath: [String: Int] = [:]

    /// The same key, for artifacts that ARE a file, and only those.
    ///
    /// A push replaces through this one. The map above also holds the
    /// typed-in notes, so the Trash can find them, and a save of a
    /// note's copy must make a new artifact beside the note, never
    /// rewrite the note under its original byline. The title-keyed map
    /// a push used to read kept that rule but forgot the project: two
    /// projects each holding a "_README.md" shared one entry, and a
    /// save in one could replace the file in the other.
    private var fileIdByVolumePath: [String: Int] = [:]

    /// Projects whose rows have been read since launch. Until then the
    /// map above is empty for them, and a save would be filed as a new
    /// document beside the one it is a save of.
    private var listed: Set<Int> = []

    /// A scan was passed over, because a push or a pull was running or
    /// a project had not been listed yet. No second file event comes
    /// for a save that was passed over, so the end of the next pull
    /// runs the scan that event would have run.
    private var scanWanted = false

    /// A save is waiting for its project to be listed, or for the
    /// list of projects itself. Scanning again changes nothing until
    /// one of those arrives, so this alone does not ask for a scan.
    private var unlistedWaiting = false
    private var projectsRead = false

    /// Disk names that extend a bare artifact title with a sniffed
    /// extension ("Reports/Anglo" → "Reports/Anglo.pdf"), keyed by the
    /// project folder they belong to. Reconcile must treat these as the
    /// artifacts they are, but ONLY within their own project — a global
    /// set let a "Data/notes.md" in one project shield a stale
    /// same-named file in another from cleanup.
    private var extendedNames: [String: Set<String>] = [:]

    /// The extended names for one project folder, mutable in place.
    private func extendedNames(for project: String) -> Set<String> {
        extendedNames[project] ?? []
    }
    private func addExtended(_ name: String, for project: String) {
        extendedNames[project, default: []].insert(name)
    }

    /// The extensions a sniff can produce, in the order the existence
    /// check probes them. Small on purpose: research artifacts are
    /// papers, decks, sheets and images.
    private static let SNIFF_EXTS = ["pdf", "xlsx", "docx", "pptx", "png", "jpg", "zip", "csv", "txt", "md"]

    /// What the bytes say the file is. A title with no extension gets
    /// one from the CONTENT, because Finder identifies files by name
    /// and a real PDF called "Anglo American" renders as a "?" nobody
    /// can open.
    nonisolated static func sniffExtension(_ bytes: Data) -> String? {
        if bytes.starts(with: [0x25, 0x50, 0x44, 0x46]) { return "pdf" } // %PDF
        if bytes.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return "png" }
        if bytes.starts(with: [0xFF, 0xD8, 0xFF]) { return "jpg" }
        if bytes.starts(with: [0x50, 0x4B]) { // PK zip container
            // Office files are zips; telling them apart needs the
            // member list, which names the format in its first entries.
            let head = String(decoding: bytes.prefix(4096), as: UTF8.self)
            if head.contains("xl/") { return "xlsx" }
            if head.contains("word/") { return "docx" }
            if head.contains("ppt/") { return "pptx" }
            return "zip"
        }
        // Text has no magic number, which left every prose note — the
        // CHRW case summary, the ELMD filings pass — as a bare "?"
        // while the PDFs beside them healed. No NULs plus valid UTF-8
        // over the head is the honest test; .md because these notes
        // are written as markdown and Quick Look renders it.
        let head = bytes.prefix(4096)
        if !head.isEmpty, !head.contains(0),
           String(data: head, encoding: .utf8) != nil {
            return "md"
        }
        return nil
    }

    /// Trash entries already acted on, so a sweep that runs on every
    /// filesystem event does not re-post the same deletion. Keyed by the
    /// trashed path, because the file stays in the Trash until the user
    /// empties it and would otherwise be seen forever.
    private var trashHandled: Set<String> = []

    /// True when the project is fully mirrored; false when the fetch
    /// failed or any download was missed, so the caller retries next
    /// cycle instead of recording the fingerprint as done.
    @discardableResult
    private func pull() async -> Bool {
        guard let pid = projectId, let base = root else { return false }
        struct Wrap: Decodable {
            let artifacts: [Row]?
            struct Row: Decodable {
                let id: Int; let title: String; let fileRef: String?
                let body: String?
                let updatedAt: String?
            }
        }
        let asked = Date()
        guard let data = try? await API.shared.get("/research/projects/\(pid)"),
              let w = try? await API.shared.decode(Wrap.self, from: data) else { return false }

        // The shape first, the bytes after.
        //
        // Two hundred files fetched one at a time is minutes of an empty
        // folder, which reads as broken rather than busy — it is what
        // Thomas saw. Creating every directory up front costs
        // milliseconds and means opening the volume shows the whole
        // project immediately, with files filling in underneath.
        var wanted: [(row: Wrap.Row, item: String, dest: URL)] = []
        // A file already on the drive used to end the conversation.
        // Now it is asked one more thing: is it still a copy of the file
        // the server holds? With a record that needs no request. With
        // none, it joins the queue for a first look.
        var stale: [Stale] = []
        var leftOpen = false
        var raced = false
        // The soonest of the reasons to look again wins.
        func again(in seconds: TimeInterval) {
            let due = Date().addingTimeInterval(seconds)
            lookAgain[pid] = min(lookAgain[pid] ?? due, due)
        }
        func settleWaits() {
            if raced { again(in: 8) }
            if leftOpen {
                let n = openWaits[pid, default: 0]
                again(in: min(300, 60 * pow(2, Double(n))))
                openWaits[pid] = n + 1
            } else {
                openWaits[pid] = nil
            }
        }
        func consider(item: String, onDisk: URL, diskName: String, rowUpdated: String?,
                      arrivedBefore: Double? = nil) {
            let volKey = "\(base.lastPathComponent)/\(diskName)"
            guard let local = DriveRefresh.stat(onDisk) else { return }
            guard let record = records[volKey] else {
                let held = unchecked[volKey]
                let before = arrivedBefore ?? held?.arrivedBefore
                let arrived = before.map { max(local.mtime, $0) } ?? local.arrived
                let touched = DriveRefresh.date(rowUpdated).map {
                    $0.timeIntervalSince1970 > arrived + DriveRefresh.slack
                } ?? true
                // The same stored file as last asked about keeps its
                // place and its wait. A new one starts the question over.
                if held?.item != item, leftAlone[volKey] != item {
                    unchecked[volKey] = Unchecked(item: item, url: onDisk, suspect: touched,
                                                  arrivedBefore: before, fresh: held?.fresh)
                }
                return
            }
            switch DriveRefresh.decide(record: record, serverItem: item, local: local) {
            case .current, .keep:
                break
            case .replace:
                if let sent = pushedAt[volKey], sent >= asked {
                    // This listing left the server before our upload
                    // reached it. The file it names is the one the
                    // upload replaced, not a newer one.
                    raced = true
                } else if DriveRefresh.isOpenInOffice(onDisk) {
                    leftOpen = true
                } else {
                    stale.append(Stale(volKey: volKey, item: item, dest: onDisk, was: local))
                }
            }
        }
        // Two rows with one title are one file on the drive. Asked of
        // each row in turn, "is the copy yours?" is answered no by the
        // other one every time, and the copy would be swapped back and
        // forth on every pull. One row owns the file: the newest.
        let owner = DriveRefresh.owners(of: (w.artifacts ?? []).compactMap { row in
            DocumentViewer.itemId(from: row.fileRef) == nil
                ? nil : DriveRefresh.Titled(id: row.id, title: row.title, updated: row.updatedAt)
        })
        for row in w.artifacts ?? [] {
            guard let item = DocumentViewer.itemId(from: row.fileRef) else {
                // An artifact with no file is not an artifact with no
                // content: inline text bodies are the same list by
                // design, and skipping them left the SIG project's
                // entire Data folder — fifteen curated source notes —
                // invisible on the volume. They materialize as
                // markdown. Deliberately NOT registered for replace-
                // by-edit: a member editing one on disk creates a new
                // artifact beside it rather than silently rewriting a
                // curated note under its original byline.
                if let body = row.body, !body.isEmpty {
                    let hasExt = !(row.title as NSString).pathExtension.isEmpty
                    let diskName = hasExt ? row.title : row.title + ".md"
                    let dest = base.appendingPathComponent(diskName)
                    let bytes = Data(body.utf8)
                    let volKey = "\(base.lastPathComponent)/\(diskName)"
                    if !hasExt { addExtended(diskName, for: base.lastPathComponent) }
                    artifactIdByVolumePath[volKey] = row.id
                    // Materialize ONLY when the file is absent, NEVER
                    // overwrite. The size gate this replaces was a
                    // data-loss bug: a member's on-disk edit rebaselined
                    // known, the next pull saw known != the unchanged
                    // server body, and rewrote the file back to the
                    // original — destroying the edit. An existing file is
                    // left exactly as it is: if the member changed it,
                    // scanAndPush uploads it as a new artifact beside
                    // this note (the stated intent); if the note changed
                    // in the app, the app is the source of truth and the
                    // disk copy re-materializes if the file is removed.
                    if !FileManager.default.fileExists(atPath: dest.path) {
                        try? FileManager.default.createDirectory(
                            at: dest.deletingLastPathComponent(),
                            withIntermediateDirectories: true)
                        try? bytes.write(to: dest, options: .atomic)
                        known[volKey] = bytes.count
                    }
                }
                continue
            }
            guard owner[row.title] == row.id else { continue }
            remoteIdByPath[row.title] = row.id
            artifactIdByVolumePath["\(base.lastPathComponent)/\(row.title)"] = row.id
            fileIdByVolumePath["\(base.lastPathComponent)/\(row.title)"] = row.id
            let dest = base.appendingPathComponent(row.title)
            try? FileManager.default.createDirectory(
                at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
            if FileManager.default.fileExists(atPath: dest.path) {
                var onDisk = dest
                var onDiskName = row.title
                var arrivedBefore: Double? = nil
                // Heal an earlier pull that materialized a bare title:
                // read the head, name the file by its bytes, once. The
                // SIG reports sat as "?" icons for exactly this reason.
                if (row.title as NSString).pathExtension.isEmpty,
                   let fh = FileHandle(forReadingAtPath: dest.path),
                   let head = try? fh.read(upToCount: 4096),
                   let ext = Self.sniffExtension(head) {
                    try? fh.close()
                    let was = DriveRefresh.stat(dest)?.arrived
                    let newDest = dest.appendingPathExtension(ext)
                    if !FileManager.default.fileExists(atPath: newDest.path),
                       (try? FileManager.default.moveItem(at: dest, to: newDest)) != nil {
                        let diskName = "\(row.title).\(ext)"
                        let volOld = "\(base.lastPathComponent)/\(row.title)"
                        let volNew = "\(base.lastPathComponent)/\(diskName)"
                        addExtended(diskName, for: base.lastPathComponent)
                        remoteIdByPath[diskName] = row.id
                        artifactIdByVolumePath[volNew] = row.id
                        fileIdByVolumePath[volNew] = row.id
                        if let sz = known.removeValue(forKey: volOld) {
                            known[volNew] = sz
                        }
                        if let r = records.removeValue(forKey: volOld) {
                            records[volNew] = r
                            recordsDirty = true
                        }
                        onDisk = newDest
                        onDiskName = diskName
                        arrivedBefore = was
                    }
                } else {
                    // fh may be open with no sniffable head; close it.
                }
                consider(item: item, onDisk: onDisk, diskName: onDiskName,
                         rowUpdated: row.updatedAt, arrivedBefore: arrivedBefore)
                continue
            }
            // A bare title may live on disk under a sniffed extension
            // from an earlier pull; finding it under any candidate name
            // means it is already here.
            if (row.title as NSString).pathExtension.isEmpty {
                let hit = Self.SNIFF_EXTS.first { ext in
                    FileManager.default.fileExists(atPath: dest.path + "." + ext)
                }
                if let ext = hit {
                    let extended = "\(base.lastPathComponent)/\(row.title).\(ext)"
                    addExtended("\(row.title).\(ext)", for: base.lastPathComponent)
                    remoteIdByPath["\(row.title).\(ext)"] = row.id
                    artifactIdByVolumePath[extended] = row.id
                    fileIdByVolumePath[extended] = row.id
                    consider(item: item,
                             onDisk: URL(fileURLWithPath: dest.path + "." + ext),
                             diskName: "\(row.title).\(ext)",
                             rowUpdated: row.updatedAt)
                    continue
                }
            }
            wanted.append((row, item, dest))
        }
        // Before the early return, not after it. Reconciling only when
        // something was downloaded meant a pure rename — where every
        // file already exists under its new name and nothing needs
        // fetching — skipped the cleanup entirely, which is why the old
        // copies survived the CHRW filing.
        //
        // Which means the sweep runs while the downloads are still
        // queued, and it has to be told which directories are about to
        // be filled. Told nothing, it deletes the folders created a few
        // lines above as empty, the writes below land in a parent that
        // no longer exists, and the failure is swallowed — so the folder
        // does not come back on the next pull either. It is recreated,
        // swept and failed again, identically, forever. That is how the
        // CHRW project lost "3 Regulatory" and "4 Company filings", and
        // why they stayed lost.
        listed.insert(pid)
        let titles = Set((w.artifacts ?? []).map(\.title)).union(extendedNames(for: base.lastPathComponent))
        let awaiting = Self.awaitingDirectories(for: wanted.map { $0.dest }, under: base)
        reconcile(base: base, against: titles, awaiting: awaiting)
        guard !wanted.isEmpty || !stale.isEmpty else {
            settleWaits()
            return true
        }

        status.pending = wanted.count
        // Six at a time. Each fetch is our API waking OneDrive, so serial
        // is dominated by latency rather than bandwidth; unbounded would
        // open two hundred sockets and have Render rate-limit us.
        var pulled = 0
        var index = 0
        await withTaskGroup(of: (String, String, Int, Int, String)?.self) { group in
            func submit() {
                guard index < wanted.count else { return }
                let job = wanted[index]
                index += 1
                group.addTask {
                    guard let bytes = try? await API.shared.get("/files/\(Self.escape(job.item))") else { return nil }
                    do {
                        // Remade rather than assumed. The directory was
                        // created before the sweep ran, and one syscall
                        // is a cheap price for never writing into a
                        // parent that went away in between.
                        try FileManager.default.createDirectory(
                            at: job.dest.deletingLastPathComponent(),
                            withIntermediateDirectories: true)
                        // A title with no extension gets one from the
                        // bytes. The SIG project's reports arrived as
                        // prose titles, materialized as extension-less
                        // files, and rendered as a folder of "?" icons
                        // no double-click could open — real PDFs the
                        // Finder had no way to recognize.
                        var dest = job.dest
                        var diskName = job.row.title
                        if (job.row.title as NSString).pathExtension.isEmpty,
                           let ext = Self.sniffExtension(bytes) {
                            dest = dest.appendingPathExtension(ext)
                            diskName = "\(job.row.title).\(ext)"
                        }
                        try bytes.write(to: dest, options: .atomic)
                        return (job.row.title, diskName, bytes.count, job.row.id, job.item)
                    } catch { return nil }
                }
            }
            pulling = true
            for _ in 0..<min(6, wanted.count) { submit() }
            while let done = await group.next() {
                if let (title, diskName, size, rowId, item) = done {
                    // Recorded before the watcher can see it, or our own
                    // download is read back as a local edit and pushed
                    // straight up again. Volume-relative, matching what
                    // the watcher's walk produces — the bare title never
                    // matched, so every pull re-uploaded its own
                    // downloads and churned the whole club's sync.
                    known["\(base.lastPathComponent)/\(diskName)"] = size
                    // Not yet remembered as a clean copy of this stored
                    // file. That waits for the first look, which asks
                    // the storage how long the file is: a download that
                    // stopped early reports success like any other, and
                    // a record written here would vouch for it for good.
                    let key = "\(base.lastPathComponent)/\(diskName)"
                    let landed = base.appendingPathComponent(diskName)
                    if records.removeValue(forKey: key) != nil { recordsDirty = true }
                    leftAlone[key] = nil
                    unchecked[key] = Unchecked(
                        item: item, url: landed, suspect: false,
                        fresh: DriveRefresh.stat(landed).map { Fresh(wrote: $0, item: item) })
                    if diskName != title {
                        // The alias set is what keeps reconcile's hands
                        // off the extended name, and the id maps are
                        // what keep an edit or a trash of it pointed at
                        // the artifact it is.
                        addExtended(diskName, for: base.lastPathComponent)
                        remoteIdByPath[diskName] = rowId
                        artifactIdByVolumePath["\(base.lastPathComponent)/\(diskName)"] = rowId
                        fileIdByVolumePath["\(base.lastPathComponent)/\(diskName)"] = rowId
                    }
                    pulled += 1
                    status.pending = max(0, wanted.count - pulled)
                }
                submit()
            }
            pulling = false
        }
        status.pending = 0
        // Copies the server has outgrown, fetched after the new files.
        // Each is checked again at the moment of the write; what may
        // stop it there is set out on DriveRefresh.replace.
        var refreshed = 0
        var refreshMissed = 0
        if !stale.isEmpty {
            let kept = DriveRefresh.keptRoot
            var next = 0
            pulling = true
            await withTaskGroup(of: (Stale, DriveRefresh.Outcome).self) { group in
                func submit() {
                    guard next < stale.count else { return }
                    let job = stale[next]
                    next += 1
                    group.addTask {
                        guard let bytes = await Self.fetchWhole(job.item, expecting: nil) else {
                            return (job, .failed)
                        }
                        let keep = DriveRefresh.keptURL(root: kept, volumePath: job.volKey, at: Date())
                        return (job, DriveRefresh.replace(at: job.dest, with: bytes,
                                                          expecting: job.was, keepOldAt: keep))
                    }
                }
                for _ in 0..<min(4, stale.count) { submit() }
                while let (job, outcome) = await group.next() {
                    switch outcome {
                    case .replaced(let now):
                        records[job.volKey] = DriveRefresh.Record(item: job.item, matching: now)
                        known[job.volKey] = now.size
                        recordsDirty = true
                        // At once, not at the end of the pass. A quit
                        // in between would leave new bytes under an old
                        // record, which reads as a member's edit and is
                        // then kept through every later version.
                        saveRecords()
                        refreshed += 1
                    case .same(let now):
                        records[job.volKey] = DriveRefresh.Record(item: job.item, matching: now)
                        recordsDirty = true
                    case .busy:
                        leftOpen = true
                    case .failed:
                        refreshMissed += 1
                    }
                    submit()
                }
            }
            pulling = false
        }
        settleWaits()
        // A copy that could not be refreshed is not a pull that failed.
        // Returning false here pulls the whole project again in eight
        // seconds, and a refresh that cannot work (a kept copy that
        // cannot be written, say) would then fetch the same file every
        // eight seconds for as long as the app stayed open. Ten minutes,
        // and the copy on disk is still the one the member had.
        if refreshMissed > 0 { again(in: 600) }
        if pulled > 0 || refreshed > 0 {
            var parts: [String] = []
            if pulled > 0 { parts.append("\(pulled) file\(pulled == 1 ? "" : "s")") }
            if refreshed > 0 { parts.append("\(refreshed) updated") }
            status.lastPull = "\(parts.joined(separator: ", ")) at \(Fmt.localStamp())"
        }
        // Downloads that fail say so. Silence here is what let two
        // missing folders read as a filing decision for a day rather
        // than as the bug they were.
        let missed = wanted.count - pulled
        if missed > 0 {
            status.error = "\(missed) file\(missed == 1 ? "" : "s") did not download; the next sync retries"
        } else if refreshMissed > 0 {
            status.error = "\(refreshMissed) file\(refreshMissed == 1 ? "" : "s") could not be updated; trying again in ten minutes"
        }
        return missed == 0
    }

    /// Remove local files the project no longer has.
    ///
    /// "Never delete" was the rule and it was right in one direction
    /// only. A file disappearing from the volume is usually a move or a
    /// Finder accident, so a local deletion must not delete the artifact.
    /// But a rename on the SERVER is a delete-and-add from the volume's
    /// point of view, and without this every rename left the old copy
    /// behind — filing twenty-three CHRW artifacts into folders produced
    /// twenty-three duplicates sitting loose beside them.
    ///
    /// Three safeties, because the cost of getting this wrong is a
    /// member's only copy:
    ///
    /// 1. Only files the server has seen. `known` holds exactly the
    ///    paths that completed a push or arrived by pull, so a file
    ///    whose upload FAILED — over-limit, role-refused, a 500 — is not
    ///    in it and is never touched. The old age check keyed off mtime,
    ///    which a Finder drag-copy preserves, so a 2023 PDF dropped in
    ///    yesterday looked two years old and had no protection at all.
    /// 2. The age check stays, for the window between a drop and the
    ///    push recording it.
    /// 3. The Trash, never removeItem. A wrong call here must cost a
    ///    trip to the Trash, not the file.
    ///
    /// `awaiting` is the directories with a download still queued into
    /// them. They are on disk and hold nothing, which is indistinguishable
    /// from abandoned unless the caller says otherwise — and getting it
    /// wrong does not cost a redundant folder, it costs the files.
    private func reconcile(base: URL, against titles: Set<String>, awaiting: Set<String> = []) {
        let cutoff = Date().addingTimeInterval(-120)
        let project = base.lastPathComponent
        for (path, _) in Self.walk(base) where !titles.contains(path) {
            let url = base.appendingPathComponent(path)
            let name = (path as NSString).lastPathComponent
            if name.hasPrefix(".") || name.hasPrefix("~$") { continue }
            // walk(base) is project-relative here but known is keyed on
            // volume-relative paths; the unprefixed lookup matched
            // nothing, which is how the sync-state check was silently
            // absent from this path.
            let volKey = "\(project)/\(path)"
            guard known[volKey] != nil else { continue }
            let modified = (try? url.resourceValues(forKeys: [.contentModificationDateKey]))?
                .contentModificationDate ?? Date()
            guard modified < cutoff else { continue }
            if (try? FileManager.default.trashItem(at: url, resultingItemURL: nil)) != nil {
                known[volKey] = nil
                if records.removeValue(forKey: volKey) != nil { recordsDirty = true }
            }
        }
        // Directories a rename emptied. Only empty ones, only inside this
        // project, and only when they have stood empty past the same
        // two-minute window — a "New Folder" someone just made in Finder
        // must survive until they find the files to drag into it.
        if let e = FileManager.default.enumerator(at: base, includingPropertiesForKeys: [.isDirectoryKey]) {
            let dirs = (e.allObjects as? [URL] ?? []).filter {
                (try? $0.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
            }
            for dir in dirs.sorted(by: { $0.pathComponents.count > $1.pathComponents.count }) {
                let created = (try? dir.resourceValues(forKeys: [.creationDateKey]))?.creationDate
                    ?? Date()
                guard created < cutoff else { continue }
                let kids = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
                if Self.isSweepable(dir: dir.standardizedFileURL.path,
                                    children: kids, awaiting: awaiting) {
                    try? FileManager.default.removeItem(at: dir)
                }
            }
        }
    }


    // MARK: First look

    /// What became of one copy that had no record.
    private enum Checked: Sendable {
        /// Settled, and this is what to remember. `replaced` says
        /// whether new bytes went to disk, and `size` what is there now.
        case settled(DriveRefresh.Record, replaced: Bool, size: Int)
        /// Not settled, but may be in a minute: the copy is open, or
        /// the server did not answer.
        case retry
        /// The server is rate limiting us.
        case throttled
        /// Nothing to go on, or the server refused. Asked again only
        /// when the project is next pulled.
        case leave
    }

    /// Give a few copies their first look.
    ///
    /// A copy with no record is one the drive cannot vouch for. It may
    /// be current. It may be the first version of a file that has
    /// changed ten times since. It may be an edit that never went up.
    /// One small question to the server tells which, and only the
    /// second kind is fetched.
    private func checkUnchecked() async {
        guard !checking, !unchecked.isEmpty, !pushing, !pulling else { return }
        let now = Date()
        if let until = firstLookPausedUntil, until > now { return }
        let batch = unchecked
            .filter { ($0.value.notBefore ?? .distantPast) <= now }
            .sorted { $0.value.suspect && !$1.value.suspect }
            .prefix(Self.checksPerCycle)
            .map { ($0.key, $0.value) }
        guard !batch.isEmpty else { return }
        // pullAll runs from the poller and again whenever the app comes
        // to the front, so two of these can overlap. One at a time, or
        // the same copy is fetched and written twice.
        checking = true
        defer { checking = false }
        let kept = DriveRefresh.keptRoot
        var updated = 0
        var throttled = false
        for (volKey, _) in batch { incoming.insert(volKey) }
        await withTaskGroup(of: (String, Checked).self) { group in
            for (volKey, entry) in batch {
                group.addTask {
                    (volKey, await Self.firstLook(volKey: volKey, entry: entry, kept: kept))
                }
            }
            let asked = Dictionary(uniqueKeysWithValues: batch.map { ($0.0, $0.1.item) })
            for await (volKey, result) in group {
                // An answer about a stored file the server has since
                // replaced settles nothing about the new one.
                let stillAsked = unchecked[volKey]?.item == asked[volKey]
                switch result {
                case .settled(let record, let replaced, let size):
                    if replaced {
                        known[volKey] = size
                        updated += 1
                    }
                    guard stillAsked else { continue }
                    unchecked[volKey] = nil
                    records[volKey] = record
                    recordsDirty = true
                    if replaced { saveRecords() }
                case .retry:
                    guard stillAsked else { continue }
                    let tries = unchecked[volKey]?.tries ?? 0
                    unchecked[volKey]?.tries = tries + 1
                    unchecked[volKey]?.notBefore =
                        Date().addingTimeInterval(min(3600, 60 * pow(2, Double(tries))))
                case .throttled:
                    throttled = true
                case .leave:
                    if stillAsked {
                        unchecked[volKey] = nil
                        leftAlone[volKey] = asked[volKey]
                    }
                }
            }
        }
        for (volKey, _) in batch { incoming.remove(volKey) }
        if throttled { firstLookPausedUntil = Date().addingTimeInterval(60) }
        if updated > 0 { status.lastPull = "\(updated) updated at \(Fmt.localStamp())" }
        // A save that landed on one of these while it was held was
        // passed over by the watcher, and no second event is coming for
        // it. If a copy no longer has the size the watcher last dealt
        // with, run the scan that event would have run.
        let passedOver = batch.contains { volKey, entry in
            guard let size = DriveRefresh.stat(entry.url)?.size else { return false }
            return known[volKey] != size
        }
        if passedOver { scanAndPush() }
    }

    /// A stored file, and only if all of it arrived.
    ///
    /// The storage layer knows how long the file is. A download that is
    /// any other length is not that file, and writing it over a
    /// member's copy would trade a stale document for a broken one.
    /// This is not hypothetical: five text files on one drive were
    /// found cut to their first two fifths by a download that reported
    /// success.
    private nonisolated static func fetchWhole(_ item: String, expecting size: Int?) async -> Data? {
        var expected = size
        if expected == nil {
            struct Info: Decodable { let size: Int? }
            guard let data = try? await API.shared.get("/files/\(escape(item))/info"),
                  let info = try? JSONDecoder().decode(Info.self, from: data) else { return nil }
            expected = info.size
        }
        guard let expected,
              let bytes = try? await API.shared.get("/files/\(escape(item))"),
              bytes.count == expected else { return nil }
        return bytes
    }

    /// Past this size a copy is not fetched just to see whether it is a
    /// cut-off one. The cut-off copies found were text, and small.
    private nonisolated static let cutOffCheckLimit = 25 * 1024 * 1024

    /// Past this size, the same length is taken as the same file. A
    /// big upload takes over a minute, so big files are exactly the
    /// ones whose stored copy looks newer than the original, and
    /// fetching each one back to compare would hold it all in memory.
    private nonisolated static let compareLimit = 50 * 1024 * 1024

    private nonisolated static func firstLook(volKey: String, entry: Unchecked,
                                              kept: URL) async -> Checked {
        guard let local = DriveRefresh.stat(entry.url) else { return .leave }
        struct Info: Decodable { let size: Int?; let created: String? }
        let info: Info
        do {
            let data = try await API.shared.get("/files/\(escape(entry.item))/info")
            info = try JSONDecoder().decode(Info.self, from: data)
        } catch API.Failure.rateLimited {
            return .throttled
        } catch API.Failure.http(let code, _) where (400..<500).contains(code) {
            // Refused or gone. Asking again in a minute gets the same
            // answer, every minute, for as long as the app is open.
            return .leave
        } catch {
            return .retry
        }
        let item = entry.item
        // Judged by when the copy really got here. What is checked at
        // the moment of a write stays the disk's own reading.
        var judged = local
        if let before = entry.arrivedBefore { judged.arrived = max(local.mtime, before) }

        func swap(in bytes: Data) -> Checked {
            let keep = DriveRefresh.keptURL(root: kept, volumePath: volKey, at: Date())
            switch DriveRefresh.replace(at: entry.url, with: bytes, expecting: local, keepOldAt: keep) {
            case .same(let now):
                return .settled(DriveRefresh.Record(item: item, matching: now),
                                replaced: false, size: now.size)
            case .replaced(let now):
                return .settled(DriveRefresh.Record(item: item, matching: now),
                                replaced: true, size: now.size)
            case .busy, .failed:
                return .retry
            }
        }

        // Written by this run and untouched since. Then it is nobody's
        // work, whatever the dates say and however big it is: either
        // the download stopped early, or the server has stored another
        // file since, and in both cases the server's file belongs here.
        if let fresh = entry.fresh, fresh.wrote.size == local.size,
           abs(fresh.wrote.mtime - local.mtime) < 0.01, let full = info.size {
            if fresh.item == item, full == local.size {
                return .settled(DriveRefresh.Record(item: item, matching: local),
                                replaced: false, size: local.size)
            }
            guard let bytes = await fetchWhole(item, expecting: full) else { return .retry }
            return swap(in: bytes)
        }

        let verdict = DriveRefresh.decide(serverSize: info.size,
                                          serverCreated: DriveRefresh.date(info.created),
                                          local: judged)
        switch verdict {
        case .adopt:
            return .settled(DriveRefresh.Record(item: item, matching: local),
                            replaced: false, size: local.size)
        case .compare, .replace:
            if verdict == .compare, local.size > compareLimit {
                return .settled(DriveRefresh.Record(item: item, matching: local),
                                replaced: false, size: local.size)
            }
            if DriveRefresh.isOpenInOffice(entry.url) { return .retry }
            guard let bytes = await fetchWhole(item, expecting: info.size) else { return .retry }
            return swap(in: bytes)
        case .edited, .unknown:
            // Not clearly older than the server's file and not the same
            // as it. Usually an edit that never went up. Two other things
            // look like that, and both leave a copy that was written in
            // one go and never touched since, which is how a download
            // lands and not how a document somebody worked on looks.
            //
            // One is a download that stopped part way: the copy is then
            // exactly the first part of the server's file. The other is
            // a copy fetched seconds before its author saved again: too
            // close to call by the clock alone, but an untouched copy
            // that arrived before the server's file was stored cannot
            // be newer than it.
            //
            // A check that could not be made is made later. Settling the
            // copy as an edit on a dropped connection would leave half a
            // document, or yesterday's, in place for good.
            if let full = info.size, full != local.size, DriveRefresh.writtenOnce(entry.url) {
                let storedLater = verdict == .unknown
                    && (DriveRefresh.date(info.created).map {
                        $0.timeIntervalSince1970 > judged.arrived
                    } ?? false)
                let mayBeCutOff = full > local.size && full <= cutOffCheckLimit
                if storedLater || mayBeCutOff {
                    if DriveRefresh.isOpenInOffice(entry.url) { return .retry }
                    guard let bytes = await fetchWhole(item, expecting: full) else { return .retry }
                    if storedLater { return swap(in: bytes) }
                    if let mine = try? Data(contentsOf: entry.url),
                       DriveRefresh.isCutOff(mine, of: bytes) {
                        return swap(in: bytes)
                    }
                }
            }
            if verdict == .edited {
                return .settled(.edited(basedOn: item), replaced: false, size: local.size)
            }
            return .leave
        }
    }

    // MARK: The Trash

    /// A file dragged to the Trash is the one deletion we believe.
    ///
    /// The engine's founding rule is that nothing is ever deleted,
    /// because a file vanishing from a watched folder is usually a move,
    /// a rename, or a Finder accident. That rule is right, and it made
    /// the volume feel broken: dragging a document to the Trash left it
    /// sitting on the page in the terminal, and the next pull downloaded
    /// it straight back.
    ///
    /// Trashing is different from vanishing, and macOS tells us which is
    /// which. A file removed from a mounted volume goes to
    /// `.Trashes/<uid>/` ON THAT VOLUME, so its presence there is an
    /// explicit gesture and not an inference from absence. Nothing is
    /// guessed from a diff — which matters, because `known` is keyed
    /// inconsistently between push and pull and a diff would read half
    /// the project as deleted.
    ///
    /// Everything here fails toward keeping the file. An ambiguous match
    /// does nothing, an unreadable Trash does nothing, and the removal
    /// is soft on the server anyway.
    private func sweepTrash() {
        let vol = GriffinVolume.mountPoint
        let bin = vol.appendingPathComponent(".Trashes/\(getuid())", isDirectory: true)
        guard FileManager.default.fileExists(atPath: bin.path) else { return }

        // Every path inside the Trash, relative to it. A trashed FOLDER
        // arrives as one entry with its contents intact, so the tree is
        // walked rather than listed: dragging a folder of filings should
        // remove the filings.
        var suffixes: [String] = []
        let fm = FileManager.default
        for entry in (try? fm.contentsOfDirectory(atPath: bin.path)) ?? [] {
            if entry.hasPrefix(".") { continue }
            let url = bin.appendingPathComponent(entry)
            var isDir: ObjCBool = false
            fm.fileExists(atPath: url.path, isDirectory: &isDir)
            if isDir.boolValue {
                for (rel, _) in Self.walk(url) { suffixes.append("\(entry)/\(rel)") }
            } else {
                suffixes.append(entry)
            }
        }
        guard !suffixes.isEmpty else { return }

        for suffix in suffixes {
            guard !trashHandled.contains(suffix) else { continue }
            // Match on the tail of the volume path. The Trash is flat at
            // its top level, so "complaint.pdf" has lost the project
            // folder that would have identified it.
            let hits = Self.candidates(for: suffix, in: artifactIdByVolumePath)
            // Exactly one, or nothing. Two projects holding a file of the
            // same name is the case this guard exists for: removing the
            // wrong club's evidence is far worse than leaving a row on a
            // page, and the person can always remove it in the app.
            guard hits.count == 1, let (path, id) = hits.first else {
                if hits.count > 1 {
                    status.error = "\(suffix) matches \(hits.count) documents; remove it in the app instead"
                }
                continue
            }
            trashHandled.insert(suffix)
            Task { await self.trashRemotely(id: id, volumePath: path, suffix: suffix) }
        }
    }

    /// Which artifacts could this trashed path be?
    ///
    /// Split out and made static because it is the one piece here whose
    /// bugs are destructive rather than cosmetic, and because the whole
    /// safety of the feature rests on it returning MORE than one result
    /// when it is not sure.
    nonisolated static func candidates(for suffix: String, in index: [String: Int]) -> [(String, Int)] {
        let s = suffix.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return [] }
        return index
            // A path component boundary, never a bare string match:
            // "notes.pdf" must not match "meeting-notes.pdf", and
            // "model.xlsx" must not match "old/model.xlsx.bak".
            .filter { $0.key == s || $0.key.hasSuffix("/" + s) }
            .map { ($0.key, $0.value) }
    }

    private func trashRemotely(id: Int, volumePath: String, suffix: String) async {
        do {
            _ = try await API.shared.post("/research/artifacts/\(id)/trash", json: [:])
            artifactIdByVolumePath[volumePath] = nil
            fileIdByVolumePath[volumePath] = nil
            // The title is the path within the project, which is the
            // volume path minus its ticker folder.
            let title = volumePath.split(separator: "/").dropFirst().joined(separator: "/")
            remoteIdByPath[title] = nil
            known[volumePath] = nil
            status.lastPush = "removed \((suffix as NSString).lastPathComponent) at \(Fmt.localStamp())"
        } catch {
            let text = error.localizedDescription
            // A REFUSAL IS NOT A FAILURE, and retrying it is worse than
            // useless. The server now allows a member to remove only
            // what they uploaded; anything else needs a Portfolio
            // Manager. That answer will not change on the next
            // filesystem event, so retrying every few seconds would
            // hammer the API forever and bury the one message that
            // explains why the file came back.
            // Now that API.send lets 403 through as .http rather than
            // masking it as an expired session, the status code is the
            // reliable signal; the phrase matches stay as a belt for
            // refusals worded by older server builds.
            if case API.Failure.http(403, _) = error {
                status.error = "\((suffix as NSString).lastPathComponent): \(text)"
                return    // stays in trashHandled, so it is not tried again
            }
            if text.contains("403") || text.localizedCaseInsensitiveContains("Portfolio Manager")
                || text.localizedCaseInsensitiveContains("super admin") {
                status.error = "\((suffix as NSString).lastPathComponent): \(text)"
                return    // stays in trashHandled, so it is not tried again
            }
            trashHandled.remove(suffix)
            status.error = "could not remove \(suffix): \(text)"
        }
    }

    // MARK: Helpers

    /// Whether the sweep may remove a directory.
    ///
    /// Two ways to survive: hold something visible, or have something on
    /// its way in. The second is the one that was missing, and its
    /// absence is not a cosmetic bug — an emptied folder can never refill
    /// itself, because the pull that would refill it sweeps it first.
    nonisolated static func isSweepable(dir: String, children: [String],
                                        awaiting: Set<String>) -> Bool {
        guard !awaiting.contains(dir) else { return false }
        return children.filter { !$0.hasPrefix(".") }.isEmpty
    }

    /// Every directory on the way down to a queued download, so the sweep
    /// can tell "empty" from "not filled yet".
    ///
    /// Walks up to the project root rather than taking the immediate
    /// parent alone: an artifact titled "3 Regulatory/pocket guide"
    /// arriving into a project with nothing else in that folder leaves
    /// both the file's directory and every directory above it empty at
    /// the moment the sweep looks.
    nonisolated static func awaitingDirectories(for destinations: [URL],
                                                under base: URL) -> Set<String> {
        let root = base.standardizedFileURL.path
        var out: Set<String> = []
        for dest in destinations {
            var dir = dest.standardizedFileURL.deletingLastPathComponent()
            while dir.path != root, dir.path.hasPrefix(root + "/") {
                out.insert(dir.path)
                dir = dir.deletingLastPathComponent()
            }
        }
        return out
    }

    nonisolated static func escape(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? s
    }

    static func kind(for url: URL) -> String {
        switch url.pathExtension.lowercased() {
        case "xlsx", "xls", "csv", "zip": return "data"
        case "png", "jpg", "jpeg", "heic", "gif": return "photo"
        case "docx", "doc", "md", "txt": return "memo"
        default: return "document"
        }
    }

    /// Relative path → size for every file under a root, skipping the
    /// noise a filesystem keeps to itself.
    static func walk(_ base: URL) -> [String: Int] {
        var out: [String: Int] = [:]
        let fm = FileManager.default
        guard let e = fm.enumerator(at: base, includingPropertiesForKeys: [.fileSizeKey, .isDirectoryKey],
                                    options: [.skipsHiddenFiles]) else { return out }
        for case let url as URL in e {
            let vals = try? url.resourceValues(forKeys: [.fileSizeKey, .isDirectoryKey])
            if vals?.isDirectory == true { continue }
            guard let size = vals?.fileSize else { continue }
            let rel = url.path.replacingOccurrences(of: base.path + "/", with: "")
            if rel.hasPrefix(".") || rel.contains("/.") { continue }
            out[rel] = size
        }
        return out
    }
}
