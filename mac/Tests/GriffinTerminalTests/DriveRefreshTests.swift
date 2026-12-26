import XCTest
@testable import GriffinTerminal

// Replacing a file on a member's disk is the one thing the drive does
// that can lose their work, so these pin the rule from both sides: the
// stale copy IS replaced, and every copy that might hold somebody's
// edit is NOT.
//
// No network and no volume. The decisions are pure, and the write is
// exercised against a temporary folder.
final class DriveRefreshTests: XCTestCase {
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("drive-refresh-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: dir)
    }

    private func t(_ iso: String) -> Double {
        ISO8601DateFormatter().date(from: iso)!.timeIntervalSince1970
    }

    private func local(size: Int, at iso: String) -> DriveRefresh.Local {
        DriveRefresh.Local(size: size, mtime: t(iso), arrived: t(iso))
    }

    @discardableResult
    private func write(_ name: String, _ text: String) throws -> URL {
        let url = dir.appendingPathComponent(name)
        try Data(text.utf8).write(to: url)
        return url
    }

    // MARK: With a record

    func testSameStoredFileIsCurrent() {
        let l = local(size: 100, at: "2026-12-24T14:20:00Z")
        let r = DriveRefresh.Record(item: "A", matching: l)
        XCTAssertEqual(DriveRefresh.decide(record: r, serverItem: "A", local: l), .current)
    }

    func testNewStoredFileBehindAnUntouchedCopyIsReplaced() {
        let l = local(size: 100, at: "2026-12-24T14:20:00Z")
        let r = DriveRefresh.Record(item: "A", matching: l)
        XCTAssertEqual(DriveRefresh.decide(record: r, serverItem: "B", local: l), .replace)
    }

    func testNewStoredFileBehindAnEditedCopyIsKept() {
        let was = local(size: 100, at: "2026-12-24T14:20:00Z")
        let r = DriveRefresh.Record(item: "A", matching: was)
        // Edited to a new size.
        let grown = local(size: 140, at: "2026-12-26T09:00:00Z")
        XCTAssertEqual(DriveRefresh.decide(record: r, serverItem: "B", local: grown), .keep)
        // Edited to the SAME size. Size alone would call this untouched
        // and throw the edit away.
        let sameSize = local(size: 100, at: "2026-12-26T09:00:00Z")
        XCTAssertEqual(DriveRefresh.decide(record: r, serverItem: "B", local: sameSize), .keep)
    }

    func testACopyMarkedEditedIsNeverReplaced() {
        let r = DriveRefresh.Record.edited(basedOn: "A")
        for l in [local(size: 0, at: "1970-01-01T00:00:00Z"),
                  local(size: 100, at: "2026-12-26T09:00:00Z")] {
            XCTAssertFalse(l.matches(r))
            XCTAssertEqual(DriveRefresh.decide(record: r, serverItem: "B", local: l), .keep)
        }
    }

    // MARK: The first look

    /// The report that started this. A member's drive fetched the first,
    /// empty save on the 24th; the server's file was written on the 25th.
    func testTheBlankReportIsReplaced() {
        let blank = local(size: 11_902, at: "2026-12-24T14:20:00Z")
        let d = DriveRefresh.decide(serverSize: 15_660,
                                    serverCreated: DriveRefresh.date("2026-12-25T20:16:14Z"),
                                    local: blank)
        XCTAssertEqual(d, .replace)
    }

    /// The other side of the same rule. For five months a save of an
    /// existing file never reached the server, so drives hold edits the
    /// server has never seen. Those are newer than the server's file and
    /// differ from it, and they must stay.
    func testAnEditThatNeverWentUpIsKept() {
        let edited = local(size: 23_735, at: "2026-08-04T20:09:51Z")
        let d = DriveRefresh.decide(serverSize: 22_600,
                                    serverCreated: DriveRefresh.date("2026-08-01T01:21:40Z"),
                                    local: edited)
        XCTAssertEqual(d, .edited)
    }

    func testSameSizeAndNotNewerIsAdoptedWithoutAFetch() {
        let l = local(size: 500, at: "2026-12-01T10:00:00Z")
        XCTAssertEqual(DriveRefresh.decide(serverSize: 500,
                                           serverCreated: DriveRefresh.date("2026-11-30T10:00:00Z"),
                                           local: l), .adopt)
        // An old server that does not say when the file was written.
        XCTAssertEqual(DriveRefresh.decide(serverSize: 500, serverCreated: nil, local: l), .adopt)
    }

    func testSameSizeButNewerIsComparedNotAssumed() {
        let l = local(size: 500, at: "2026-12-01T10:00:00Z")
        XCTAssertEqual(DriveRefresh.decide(serverSize: 500,
                                           serverCreated: DriveRefresh.date("2026-12-02T10:00:00Z"),
                                           local: l), .compare)
    }

    /// The upload a save causes lands seconds after the save. Without
    /// slack, every file a member ever pushed would look older than its
    /// own upload and be fetched back.
    func testAnUploadSecondsAfterTheSaveIsNotNewer() {
        let saved = local(size: 500, at: "2026-12-25T20:16:12Z")
        let uploaded = DriveRefresh.date("2026-12-25T20:16:14Z")
        XCTAssertEqual(DriveRefresh.decide(serverSize: 500, serverCreated: uploaded, local: saved), .adopt)
        // A different file that close to the save is called neither
        // way: "edited" would last for good, and a download followed by
        // a new save on the server looks the same by the clock.
        XCTAssertEqual(DriveRefresh.decide(serverSize: 900, serverCreated: uploaded, local: saved), .unknown)
        let before = saved.arrived - DriveRefresh.slack + 5
        XCTAssertEqual(DriveRefresh.decide(serverSize: 900,
                                           serverCreated: Date(timeIntervalSince1970: before),
                                           local: saved), .unknown)
        let wellBefore = saved.arrived - DriveRefresh.slack - 5
        XCTAssertEqual(DriveRefresh.decide(serverSize: 900,
                                           serverCreated: Date(timeIntervalSince1970: wellBefore),
                                           local: saved), .edited)
    }

    func testWithoutEnoughToGoOnTheCopyIsLeftAlone() {
        let l = local(size: 500, at: "2026-12-01T10:00:00Z")
        XCTAssertEqual(DriveRefresh.decide(serverSize: nil,
                                           serverCreated: DriveRefresh.date("2026-12-02T10:00:00Z"),
                                           local: l), .unknown)
        // Sizes differ and nobody can say which is newer.
        XCTAssertEqual(DriveRefresh.decide(serverSize: 900, serverCreated: nil, local: l), .unknown)
    }

    /// A paper dragged in by Finder keeps the modification date it had
    /// where it came from. Judged on that date alone it would look years
    /// older than the upload it caused, and be fetched back.
    func testAFileDraggedInIsJudgedByWhenItArrived() {
        let dragged = DriveRefresh.Local(size: 500,
                                         mtime: t("2019-03-01T00:00:00Z"),
                                         arrived: t("2026-12-20T15:00:00Z"))
        XCTAssertEqual(DriveRefresh.decide(serverSize: 500,
                                           serverCreated: DriveRefresh.date("2026-12-20T15:00:03Z"),
                                           local: dragged), .adopt)
    }

    func testStatTakesTheLatestOfModifiedAndCreated() throws {
        let url = try write("paper.pdf", "x")
        let old = Date(timeIntervalSince1970: 1_000_000_000)
        try FileManager.default.setAttributes([.modificationDate: old], ofItemAtPath: url.path)
        let s = try XCTUnwrap(DriveRefresh.stat(url))
        XCTAssertEqual(s.mtime, 1_000_000_000, accuracy: 0.01)
        XCTAssertGreaterThan(s.arrived, Date().timeIntervalSince1970 - 120)
    }

    /// The same URL asked twice. Foundation remembers the first answer
    /// on the URL, and a check that trusts it sees a file that never
    /// changes.
    func testStatSeesAChangeThroughTheSameURL() throws {
        let url = try write("Report.docx", "blank")
        XCTAssertEqual(DriveRefresh.stat(url)?.size, 5)
        try Data("the report".utf8).write(to: url)
        XCTAssertEqual(DriveRefresh.stat(url)?.size, 10)
    }

    func testStorageTimesParseWithAndWithoutFractions() {
        XCTAssertEqual(DriveRefresh.date("2026-12-25T20:16:14Z")?.timeIntervalSince1970,
                       t("2026-12-25T20:16:14Z"))
        let frac = DriveRefresh.date("2026-12-25T20:16:14.713Z")?.timeIntervalSince1970
        XCTAssertEqual(try XCTUnwrap(frac), t("2026-12-25T20:16:14Z") + 0.713, accuracy: 0.001)
        XCTAssertNil(DriveRefresh.date(nil))
        XCTAssertNil(DriveRefresh.date(""))
        XCTAssertNil(DriveRefresh.date("yesterday"))
    }

    // MARK: Open documents

    func testLockNamesCoverWordAndExcel() {
        // Excel and PowerPoint: the whole name.
        XCTAssertTrue(DriveRefresh.lockNames(for: "Model.xlsx").contains("~$Model.xlsx"))
        // Word on a long name: the first two characters give way.
        XCTAssertTrue(DriveRefresh.lockNames(for: "ACME_Report.docx").contains("~$ME_Report.docx"))
    }

    func testAnOpenDocumentIsSeen() throws {
        let doc = try write("ACME_Report.docx", "report")
        XCTAssertFalse(DriveRefresh.isOpenInOffice(doc))
        try write("~$ME_Report.docx", "lock")
        XCTAssertTrue(DriveRefresh.isOpenInOffice(doc))
    }

    // MARK: The write

    func testReplaceWritesTheNewBytesAndKeepsTheOld() throws {
        let doc = try write("Report.docx", "blank")
        let was = try XCTUnwrap(DriveRefresh.stat(doc))
        let keep = dir.appendingPathComponent("kept/2026-12-26/ACME/Report 16.52.07.docx")
        let out = DriveRefresh.replace(at: doc, with: Data("the report".utf8),
                                       expecting: was, keepOldAt: keep)
        guard case .replaced(let now) = out else { return XCTFail("\(out)") }
        XCTAssertEqual(now.size, 10)
        XCTAssertEqual(try String(contentsOf: doc, encoding: .utf8), "the report")
        XCTAssertEqual(try String(contentsOf: keep, encoding: .utf8), "blank")
    }

    func testReplaceLeavesACopyThatChangedSinceTheDecision() throws {
        let doc = try write("Report.docx", "blank")
        let was = try XCTUnwrap(DriveRefresh.stat(doc))
        // Somebody saved it while the new bytes were on their way.
        try Data("my notes".utf8).write(to: doc)
        let keep = dir.appendingPathComponent("kept/Report.docx")
        let out = DriveRefresh.replace(at: doc, with: Data("the report".utf8),
                                       expecting: was, keepOldAt: keep)
        XCTAssertEqual(out, .busy)
        XCTAssertEqual(try String(contentsOf: doc, encoding: .utf8), "my notes")
        XCTAssertFalse(FileManager.default.fileExists(atPath: keep.path))
    }

    func testReplaceLeavesASameSizeEdit() throws {
        let doc = try write("Report.docx", "aaaaa")
        let was = try XCTUnwrap(DriveRefresh.stat(doc))
        try Data("bbbbb".utf8).write(to: doc)
        let later = Date(timeIntervalSince1970: was.mtime + 5)
        try FileManager.default.setAttributes([.modificationDate: later], ofItemAtPath: doc.path)
        let out = DriveRefresh.replace(at: doc, with: Data("the report".utf8), expecting: was,
                                       keepOldAt: dir.appendingPathComponent("kept/Report.docx"))
        XCTAssertEqual(out, .busy)
        XCTAssertEqual(try String(contentsOf: doc, encoding: .utf8), "bbbbb")
    }

    func testReplaceLeavesAnOpenDocument() throws {
        let doc = try write("ACME_Report.docx", "blank")
        let was = try XCTUnwrap(DriveRefresh.stat(doc))
        try write("~$ME_Report.docx", "lock")
        let out = DriveRefresh.replace(at: doc, with: Data("the report".utf8), expecting: was,
                                       keepOldAt: dir.appendingPathComponent("kept/ACME_Report.docx"))
        XCTAssertEqual(out, .busy)
        XCTAssertEqual(try String(contentsOf: doc, encoding: .utf8), "blank")
    }

    func testIdenticalBytesWriteNothing() throws {
        let doc = try write("Report.docx", "the report")
        let was = try XCTUnwrap(DriveRefresh.stat(doc))
        let keep = dir.appendingPathComponent("kept/Report.docx")
        let out = DriveRefresh.replace(at: doc, with: Data("the report".utf8),
                                       expecting: was, keepOldAt: keep)
        guard case .same(let now) = out else { return XCTFail("\(out)") }
        XCTAssertEqual(now, was)
        XCTAssertFalse(FileManager.default.fileExists(atPath: keep.path))
    }

    /// The kept copy is the whole safety of a wrong call. If it cannot
    /// be made, the replacement does not happen.
    func testNoKeptCopyMeansNoReplacement() throws {
        let doc = try write("Report.docx", "blank")
        let was = try XCTUnwrap(DriveRefresh.stat(doc))
        // A file where the kept copy's folder would have to be.
        try write("blocked", "not a folder")
        let keep = dir.appendingPathComponent("blocked/Report.docx")
        let out = DriveRefresh.replace(at: doc, with: Data("the report".utf8),
                                       expecting: was, keepOldAt: keep)
        XCTAssertEqual(out, .failed)
        XCTAssertEqual(try String(contentsOf: doc, encoding: .utf8), "blank")
    }

    // MARK: Cut-off copies

    /// Five text files on one drive were each the first two fifths of
    /// the stored file. That is not an edit and must not be kept as one.
    func testACutOffCopyIsRecognised() {
        let full = Data("--- PAGE 1 ---\nSupply Chain\nVendor Onboarding\n--- PAGE 2 ---".utf8)
        XCTAssertTrue(DriveRefresh.isCutOff(full.prefix(20), of: full))
        XCTAssertTrue(DriveRefresh.isCutOff(Data(), of: full))
    }

    func testAnEditIsNotACutOffCopy() {
        let full = Data("the report as the server has it".utf8)
        // The same bytes: nothing is missing.
        XCTAssertFalse(DriveRefresh.isCutOff(full, of: full))
        // Longer: somebody added to it.
        XCTAssertFalse(DriveRefresh.isCutOff(full + Data(" and my notes".utf8), of: full))
        // Shorter, but changed along the way.
        XCTAssertFalse(DriveRefresh.isCutOff(Data("the REPORT".utf8), of: full))
    }

    /// The cut-off copies found were created and last modified in the
    /// same second. The edits found beside them were not, by days.
    func testAFileWrittenOnceIsToldFromOneWorkedOn() throws {
        let doc = try write("notes.txt", "first")
        XCTAssertTrue(DriveRefresh.writtenOnce(doc))
        try FileManager.default.setAttributes(
            [.modificationDate: Date().addingTimeInterval(3600)], ofItemAtPath: doc.path)
        XCTAssertFalse(DriveRefresh.writtenOnce(doc))
        XCTAssertFalse(DriveRefresh.writtenOnce(dir.appendingPathComponent("absent.txt")))
    }

    // MARK: Two rows, one file

    func testTheNewestRowOwnsASharedTitle() {
        let rows = [
            DriveRefresh.Titled(id: 10, title: "Reports/Q3.pdf", updated: "2026-11-02T10:00:00.000Z"),
            DriveRefresh.Titled(id: 11, title: "Reports/Q3.pdf", updated: "2026-12-20T09:30:00.000Z"),
            DriveRefresh.Titled(id: 12, title: "Reports/Q3.pdf", updated: "2026-11-15T10:00:00.000Z"),
            DriveRefresh.Titled(id: 13, title: "model.xlsx", updated: nil),
        ]
        let owner = DriveRefresh.owners(of: rows)
        XCTAssertEqual(owner, ["Reports/Q3.pdf": 11, "model.xlsx": 13])
        // The order the server lists them in must not decide it.
        XCTAssertEqual(DriveRefresh.owners(of: rows.reversed()), owner)
    }

    func testRowsTouchedTogetherGoToTheHigherId() {
        let rows = [
            DriveRefresh.Titled(id: 21, title: "a.pdf", updated: "2026-12-20T09:30:00.000Z"),
            DriveRefresh.Titled(id: 20, title: "a.pdf", updated: "2026-12-20T09:30:00.000Z"),
        ]
        XCTAssertEqual(DriveRefresh.owners(of: rows), ["a.pdf": 21])
        XCTAssertEqual(DriveRefresh.owners(of: rows.reversed()), ["a.pdf": 21])
    }

    func testLibreOfficeLockIsSeen() throws {
        let doc = try write("Report.docx", "report")
        try write(".~lock.Report.docx#", "lock")
        XCTAssertTrue(DriveRefresh.isOpenInOffice(doc))
    }

    // MARK: Kept copies

    func testKeptCopiesAreFiledByDayAndDrivePath() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let at = Date(timeIntervalSince1970: t("2026-12-26T16:52:07Z"))
        let root = URL(fileURLWithPath: "/kept")
        XCTAssertEqual(
            DriveRefresh.keptURL(root: root, volumePath: "ACME/FInal_Reports/ACME_Report.docx",
                                 at: at, zone: zone).path,
            "/kept/2026-12-26/ACME/FInal_Reports/ACME_Report 16.52.07.docx")
        // A bare title, no extension to keep.
        XCTAssertEqual(
            DriveRefresh.keptURL(root: root, volumePath: "XYZ/Anglo", at: at, zone: zone).path,
            "/kept/2026-12-26/XYZ/Anglo 16.52.07")
    }

    func testPruneDropsOldDaysAndNothingElse() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let fm = FileManager.default
        let root = dir.appendingPathComponent("kept", isDirectory: true)
        for name in ["2026-11-01", "2026-12-20", "My own folder", "2026-13-99"] {
            try fm.createDirectory(at: root.appendingPathComponent(name), withIntermediateDirectories: true)
        }
        let now = Date(timeIntervalSince1970: t("2026-12-26T12:00:00Z"))
        DriveRefresh.prune(root, now: now, zone: zone)
        let left = Set(try fm.contentsOfDirectory(atPath: root.path))
        XCTAssertEqual(left, ["2026-12-20", "My own folder", "2026-13-99"])
    }

    // MARK: Records

    func testRecordsSurviveARestart() {
        let url = dir.appendingPathComponent("drive-records.json")
        let records = [
            "ACME/FInal_Reports/ACME_Report.docx":
                DriveRefresh.Record(item: "ITEM!1", size: 15_660, mtime: 1_798_316_172.25),
            "XYZ/Model.xlsx": DriveRefresh.Record.edited(basedOn: "ITEM!2"),
        ]
        DriveRefresh.save(records, to: url)
        XCTAssertEqual(DriveRefresh.load(url), records)
    }

    /// A damaged or missing file means every copy gets a first look
    /// again. It must never mean a crash, or a copy trusted by mistake.
    func testAMissingOrDamagedRecordFileIsEmpty() throws {
        XCTAssertEqual(DriveRefresh.load(dir.appendingPathComponent("absent.json")), [:])
        let bad = try write("bad.json", "{ not json")
        XCTAssertEqual(DriveRefresh.load(bad), [:])
    }
}
