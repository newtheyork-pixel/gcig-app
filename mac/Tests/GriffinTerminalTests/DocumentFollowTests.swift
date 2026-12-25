import XCTest
@testable import GriffinTerminal

/// An open document follows its artifact. Every save from the drive puts
/// a new stored file behind the same artifact, and the viewer used to
/// keep the file it was opened with, so it showed the old version until
/// it was closed and opened again.
final class DocumentFollowTests: XCTestCase {
    func testANewerSaveReplacesTheFileTheViewerWasOpenedWith() {
        XCTAssertEqual(DocumentViewer.followed(opened: "OLD", fileRef: "onedrive:NEW"), "NEW")
    }

    func testTheSameFileStaysTheSameFile() {
        XCTAssertEqual(DocumentViewer.followed(opened: "SAME", fileRef: "onedrive:SAME"), "SAME")
    }

    func testAnArtifactThatIsGoneOrHoldsNoFileKeepsWhatWasOpened() {
        XCTAssertEqual(DocumentViewer.followed(opened: "OLD", fileRef: nil), "OLD")
        XCTAssertEqual(DocumentViewer.followed(opened: "OLD", fileRef: "onedrive:"), "OLD")
        XCTAssertEqual(DocumentViewer.followed(opened: "OLD", fileRef: "https://example.com/x.pdf"), "OLD")
    }
}
