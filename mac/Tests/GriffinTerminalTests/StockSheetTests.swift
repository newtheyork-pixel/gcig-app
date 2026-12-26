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

    /// What a name fails is worked out here from the document, so the
    /// order and the words are pinned: the barrier first, and a name
    /// nobody scored is said to be unscored, never to pass.
    func testWhatANameFailsIsListedBarrierFirstAndUnscoredIsSaidApart() throws {
        let doc = """
        {"key":"criteria","data":{"names":[
          {"t":"ZZZQ","name":"Made Up Co",
           "growth":{"score":"flaw"},"returns":{"score":"pass"},
           "barrier":{"score":"PROBLEM (too new)"},"other":["debt"],
           "tests":[{"n":1,"name":"Earnings growth","rule":"10% a year","result":"pass","number":"Up 12%"},
                    {"n":4,"name":"Debt","rule":"under 3x","result":"fail","number":"4.1x"},
                    {"n":5,"name":"Barrier","rule":"reads as passing","result":"line","number":null},
                    {"n":7,"name":"Mild cycles","rule":"5% or less","result":"none","number":null}],
           "cases":[{"name":"Bear"},{"name":"Base","ret":8.0,"weight":50,"value":"$12","says":"Sales up 5%."}]},
          {"t":"YYYQ","name":"Bare Co"}
        ]}}
        """
        let names = try JSONDecoder().decode(StockSheet.Envelope.self, from: Data(doc.utf8)).data.names
        let full = names[0]
        XCTAssertEqual(full.qualityFails, [
            StockSheet.Fail(tag: "PROBLEM", what: "Barrier", detail: "too new"),
            StockSheet.Fail(tag: "FLAW", what: "Growth", detail: nil),
            StockSheet.Fail(tag: "PROBLEM", what: "Debt", detail: nil),
        ])
        XCTAssertEqual(full.testFails, [
            StockSheet.Fail(tag: "NOT MET", what: "4. Debt", detail: "4.1x"),
            StockSheet.Fail(tag: "ON THE LINE", what: "5. Barrier", detail: nil),
        ])
        XCTAssertEqual(full.testsWithResult, 3)
        XCTAssertEqual(full.unscored, [])
        // A case with only a name is still a case, and the rest is read.
        XCTAssertNil(full.cases?[0].ret)
        XCTAssertEqual(full.cases?[1].weight, 50)
        XCTAssertEqual(full.cases?[1].value, "$12")
        XCTAssertEqual(full.cases?[1].says, "Sales up 5%.")

        let bare = names[1]
        XCTAssertEqual(bare.qualityFails, [])
        XCTAssertEqual(bare.testFails, [])
        XCTAssertEqual(bare.unscored, ["Barrier", "Growth", "Returns"])
        XCTAssertEqual(bare.testsWithResult, 0)
    }

    /// SCRN answers when typed and is listed only for an account the
    /// server has let in, so nobody else is shown that it exists.
    func testTheStocksFunctionIsUnlistedUntilTheServerLetsTheAccountIn() {
        let fn = Registry.function("SCRN")
        XCTAssertEqual(fn?.id, StocksPanel.functionID)
        XCTAssertEqual(Registry.function("STOCKS")?.id, "SCRN")
        XCTAssertEqual(fn?.native, true)
        XCTAssertEqual(fn?.unlisted, true)
        XCTAssertEqual(Parser.parse("scrn")?.function, "SCRN")
        XCTAssertNil(Parser.parse("scrn")?.ticker)

        let was = Unlisted.opened("SCRN")
        defer { Unlisted.set("SCRN", opened: was) }
        Unlisted.set("SCRN", opened: false)
        XCTAssertFalse(Registry.listed.contains { $0.id == "SCRN" })
        Unlisted.set("SCRN", opened: true)
        XCTAssertTrue(Registry.listed.contains { $0.id == "SCRN" })
        // A change of person forgets it.
        Unlisted.forgetAll()
        XCTAssertFalse(Registry.listed.contains { $0.id == "SCRN" })
        // Nothing else drops out of the lists.
        XCTAssertEqual(Registry.listed.count, Registry.all.count - 1)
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
