import XCTest
@testable import GriffinTerminal

/// The all-stocks sheet is one document the server keeps for the owner.
/// The app only knows its shape, so the shape is what is pinned here,
/// on a made-up company. A required key the document does not send
/// would make the whole screen fail to open, and say nothing.
final class StockSheetTests: XCTestCase {
    private let doc = """
    {"key":"criteria","updatedAt":"2026-01-01T00:00:00.000Z","data":{
      "title":"All stocks","built":"2026-01-01","prices":"1 January 2026 close.",
      "howToRead":["One line."],"testsNote":"Script rows.",
      "names":[
        {"t":"ZZZQ","name":"Made Up Co","ccy":"USD","price":10.5,"priceText":"$10.50",
         "ret":7.2,"pe":null,"call":"TRIM","needs":"15%","buy":8.0,"buyText":"$8.00","buyVs":-23.8,
         "source":"made up","what":"Sells nothing.","whatFrom":"nowhere",
         "growth":{"score":"pass","why":"Grew."},
         "returns":{"score":"flaw","why":null},
         "barrier":{"score":"PROBLEM","read":"fails","why":"No barrier.","ours":true},
         "other":[],"otherWhy":null,"qualityLine":"1 flaw, 1 problem",
         "tests":[{"n":1,"name":"Earnings growth","rule":"10% a year","result":"pass","number":"Up 12% a year"},
                  {"n":7,"name":"Mild cycles","rule":"5% or less","result":"none","number":null}],
         "count8":6,"testsMet":5,"testsScored":7,"fileLine":"6 of 8","countNote":null,
         "cases":[{"name":"Bear","ret":-4.0},{"name":"Base","ret":8.0},{"name":"Bull","ret":12.5}],"doubt":null,
         "note":"An older batch.","priceNote":"1 December 2025 close."},
        {"t":"YYYQ","name":"Bare Co"}
      ]}}
    """

    func testTheDocumentDecodesAndAThinRowIsStillARow() throws {
        let env = try JSONDecoder().decode(StockSheet.Envelope.self, from: Data(doc.utf8))
        XCTAssertEqual(env.data.names.count, 2)
        let full = env.data.names[0]
        XCTAssertEqual(full.testsLine, "6 of 8")
        XCTAssertEqual(full.tests?.count, 2)
        XCTAssertEqual(full.cases?.map(\.name), ["Bear", "Base", "Bull"])
        XCTAssertEqual(full.barrier?.read, "fails")
        XCTAssertEqual(full.barrier?.ours, true)
        XCTAssertEqual(full.priceNote, "1 December 2025 close.")
        // No count is said as no count, never as nought of eight.
        XCTAssertEqual(env.data.names[1].testsLine, "n/a")
        XCTAssertNil(env.data.names[1].ret)
    }

    func testAScoreIsColouredByWhatItSaysNotByItsLength() {
        XCTAssertEqual(SheetStyle.test("pass").word, "met")
        XCTAssertEqual(SheetStyle.test("fail").word, "not met")
        XCTAssertEqual(SheetStyle.test("line").word, "on the line")
        XCTAssertEqual(SheetStyle.test("anything else").word, "not scored")
        XCTAssertEqual(SheetStyle.signed(7.25), "+7.2%")
        XCTAssertEqual(SheetStyle.signed(-0.4), "-0.4%")
        XCTAssertEqual(SheetStyle.signed(nil), "n/a")
    }
}
