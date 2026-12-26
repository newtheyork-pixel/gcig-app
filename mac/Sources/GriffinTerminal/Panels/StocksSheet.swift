import SwiftUI

// The all-stocks sheet: every researched name on one screen, with its
// return a year, the criteria it meets, and why.
//
// It is drawn from one document the server keeps for the owner
// (GET /research/sheets/criteria). The rows are private research and are
// not in this repository; a script kept with the research builds the
// document and loads it. This file only knows the document's shape, and
// shows what the document says. Where the document has no figure the
// screen says so; it never fills one in.

struct StockSheet: Decodable {
    let title: String?
    let built: String?
    let prices: String?
    let howToRead: [String]?
    /// One line on where the eight test rows come from.
    let testsNote: String?
    let names: [Row]

    /// One of the three readings that set the return a name must offer.
    struct Scored: Decodable {
        let score: String?
        let read: String?
        let why: String?
        /// True when the reason is our reading, with the company's
        /// words inside it. Otherwise it is the company's own words.
        let ours: Bool?
    }

    struct TestRow: Decodable, Identifiable {
        let n: Int
        let name: String
        let rule: String
        /// pass, fail, line (on the line) or none (not scored).
        let result: String
        let number: String?
        var id: Int { n }
    }

    struct Case: Decodable, Identifiable {
        let name: String
        /// Percent a year in this case.
        let ret: Double?
        /// The weight the case carries, in percent, when it is on file.
        let weight: Double?
        /// What a share is worth at the end of the case, as text.
        let value: String?
        /// One line on what the case assumes.
        let says: String?
        var id: String { name }
    }

    /// One thing a name fails, as the screen lists it.
    struct Fail: Identifiable, Equatable {
        /// PROBLEM, FLAW, NOT MET or ON THE LINE.
        let tag: String
        let what: String
        /// The filed number for a test, or what kind of problem it is.
        let detail: String?
        var id: String { tag + " " + what }
    }

    struct Row: Decodable, Identifiable {
        let t: String
        let name: String
        let ccy: String?
        let price: Double?
        let priceText: String?
        /// Percent a year, all cases weighed.
        let ret: Double?
        let pe: Double?
        let call: String?
        let needs: String?
        let buy: Double?
        let buyText: String?
        let buyVs: Double?
        let source: String?
        let what: String?
        let whatFrom: String?
        let growth: Scored?
        let returns: Scored?
        let barrier: Scored?
        let other: [String]?
        let otherWhy: String?
        /// Flaws and problems in words, as the document tallies them.
        let qualityLine: String?
        let tests: [TestRow]?
        /// The count of the eight tests the research itself carries.
        let count8: Int?
        /// What the test rows below add up to, which can differ.
        let testsMet: Int?
        let testsScored: Int?
        /// The line on the tests from the name's own research file.
        let fileLine: String?
        /// Set when the rows and the count do not agree, or rows are missing.
        let countNote: String?
        let cases: [Case]?
        let doubt: String?
        /// A line about this row alone, shown under its name. For what
        /// the reader must know first, such as an older batch.
        let note: String?
        /// This row's own price date, when it is not the document's.
        let priceNote: String?
        /// Where this row's eight test rows come from, when that is
        /// not what the document says of the rest.
        let testsNote: String?
        var id: String { t }

        /// "6 of 8", or that there is no count.
        var testsLine: String { count8.map { "\($0) of 8" } ?? "n/a" }

        /// The three readings in the order they weigh: the barrier
        /// first, because a failed barrier is always a problem.
        private var readings: [(String, Scored?)] {
            [("Barrier", barrier), ("Growth", growth), ("Returns", returns)]
        }

        /// What sets the return the name must offer and is not a pass:
        /// the three readings, then the other problems.
        var qualityFails: [Fail] {
            var out: [Fail] = []
            for (what, s) in readings {
                guard let score = s?.score else { continue }
                if score.hasPrefix("PROBLEM") {
                    let kind = score.dropFirst("PROBLEM".count)
                        .trimmingCharacters(in: CharacterSet(charactersIn: " ()"))
                    out.append(Fail(tag: "PROBLEM", what: what, detail: kind.isEmpty ? nil : kind))
                } else if score == "flaw" {
                    out.append(Fail(tag: "FLAW", what: what, detail: nil))
                }
            }
            for o in other ?? [] {
                out.append(Fail(tag: "PROBLEM", what: o.prefix(1).uppercased() + o.dropFirst(), detail: nil))
            }
            return out
        }

        /// Growth, returns or barrier with no score on file. Said apart,
        /// so a name nobody scored is never read as a name that passes.
        var unscored: [String] { readings.filter { $0.1?.score == nil }.map { $0.0 } }

        /// The eight tests that are not met, or sit on the line.
        var testFails: [Fail] {
            (tests ?? []).compactMap { t in
                switch t.result {
                case "fail": return Fail(tag: "NOT MET", what: "\(t.n). \(t.name)", detail: t.number)
                case "line": return Fail(tag: "ON THE LINE", what: "\(t.n). \(t.name)", detail: t.number)
                default: return nil
                }
            }
        }

        /// How many of the eight tests have a result on file.
        var testsWithResult: Int { (tests ?? []).filter { $0.result != "none" }.count }
    }

    struct Envelope: Decodable {
        let key: String
        let updatedAt: String?
        let data: StockSheet
    }
}

// MARK: Colours for a score

enum SheetStyle {
    static func call(_ c: String?) -> Color {
        switch c {
        case "ADD": return Term.positive
        case "HOLD": return Term.amber
        case "TRIM": return Term.orange
        case "SELL": return Term.negative
        default: return Term.fgMuted
        }
    }

    /// pass / flaw / PROBLEM, as the document words them.
    static func score(_ s: String?) -> Color {
        guard let s else { return Term.fgMuted }
        if s.hasPrefix("PROBLEM") { return Term.negative }
        if s == "flaw" { return Term.orange }
        if s == "pass" { return Term.positive }
        return Term.fgMuted
    }

    static func test(_ r: String) -> (mark: String, color: Color, word: String) {
        switch r {
        case "pass": return ("✓", Term.positive, "met")
        case "fail": return ("✗", Term.negative, "not met")
        case "line": return ("~", Term.amber, "on the line")
        default: return ("·", Term.fgMuted, "not scored")
        }
    }

    static func signed(_ v: Double?) -> String {
        guard let v else { return "n/a" }
        return "\(v >= 0 ? "+" : "")\(String(format: "%.1f", v))%"
    }
}

// MARK: The screen

struct StocksSheetView: View {
    let sheet: StockSheet
    var onBack: (() -> Void)? = nil
    /// The research project for a ticker, when there is one to open.
    var projectFor: (String) -> Int? = { _ in nil }
    var openProject: (Int) -> Void = { _ in }
    /// Opens the research on a ticker, where the screen is not inside
    /// RSCH already and so has no project list to look in.
    var research: ((String) -> Void)? = nil

    enum Sort: String, CaseIterable {
        case ret = "RETURN", tests = "TESTS MET", gap = "CLOSEST TO BUY", name = "NAME"
    }

    @Binding var open: String?
    @State private var query = ""
    @State private var sort: Sort = .ret
    @State private var showHelp = false

    var body: some View {
        if let t = open, let row = sheet.names.first(where: { $0.t == t }) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Button("← All stocks") { open = nil }.buttonStyle(TermButtonStyle())
                    Spacer()
                    if let id = projectFor(row.t) {
                        Button("Open research project") { openProject(id) }
                            .buttonStyle(TermButtonStyle())
                    } else if let research, Parser.looksLikeTicker(row.t) {
                        // A ticker the command line cannot read, such
                        // as a number, gets no button.
                        Button("\(row.t) RSCH") { research(row.t) }
                            .buttonStyle(TermButtonStyle())
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 6)
                Divider().overlay(Term.border)
                ScrollView { StockDetailBody(row: row, prices: sheet.prices, testsNote: sheet.testsNote) }
            }
        } else {
            list
        }
    }

    private var shown: [StockSheet.Row] {
        let q = query.trimmingCharacters(in: .whitespaces).uppercased()
        let rows = q.isEmpty ? sheet.names : sheet.names.filter {
            $0.t.uppercased().contains(q) || $0.name.uppercased().contains(q)
        }
        switch sort {
        case .ret: return rows.sorted { ($0.ret ?? -999) > ($1.ret ?? -999) }
        case .tests: return rows.sorted {
            ($0.count8 ?? -1, $0.ret ?? -999) > ($1.count8 ?? -1, $1.ret ?? -999)
        }
        // Smallest fall needed first. A name with no buy price goes last.
        case .gap: return rows.sorted { ($0.buyVs ?? -999) > ($1.buyVs ?? -999) }
        case .name: return rows.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        }
    }

    private var list: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                if let onBack {
                    Button("← Projects", action: onBack).buttonStyle(TermButtonStyle())
                }
                SectionLabel(text: sheet.title ?? "All stocks")
                Spacer()
                Button(showHelp ? "Hide how to read" : "How to read") { showHelp.toggle() }
                    .buttonStyle(TermButtonStyle())
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            Divider().overlay(Term.border)

            if showHelp {
                ScrollView {
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(Array((sheet.howToRead ?? []).enumerated()), id: \.offset) { _, line in
                            Text(line).font(Term.mono(10)).foregroundStyle(Term.fgDim)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .padding(10)
                }
                .frame(maxHeight: 190)
                .background(Term.bgPanel)
                Divider().overlay(Term.border)
            }

            HStack(spacing: 6) {
                TextField("Search ticker or name", text: $query)
                    .textFieldStyle(.plain)
                    .font(Term.mono(11))
                    .foregroundStyle(Term.white)
                Text("SORT").font(Term.mono(9)).tracking(0.5).foregroundStyle(Term.fgMuted)
                ForEach(Sort.allCases, id: \.self) { s in
                    Button { sort = s } label: {
                        Text(s.rawValue).font(Term.mono(9, weight: sort == s ? .bold : .regular))
                            .foregroundStyle(sort == s ? Term.amber : Term.fgMuted)
                            .padding(.horizontal, 5).padding(.vertical, 2)
                            .overlay(Rectangle().strokeBorder(sort == s ? Term.borderFocus : Term.border, lineWidth: 1))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(Term.bgPanel)
            Divider().overlay(Term.border)

            StockListHeader()
            Divider().overlay(Term.border)
            let rows = shown
            if rows.isEmpty {
                PanelMessage(text: "Nothing matches \"\(query)\".")
            } else {
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(rows) { r in
                            Button { open = r.t } label: { StockListRow(row: r) }
                                .buttonStyle(.plain)
                                .onHover { $0 ? NSCursor.pointingHand.push() : NSCursor.pop() }
                        }
                    }
                }
            }
            Divider().overlay(Term.border)
            Text("\(sheet.names.count) stocks. Click one for where it fails and its bear, base and bull cases. Prices: \(sheet.prices ?? "date not on file")\(sheet.built.map { " Built \($0)." } ?? "")")
                .font(Term.mono(9)).foregroundStyle(Term.fgMuted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 10).padding(.vertical, 4)
        }
    }
}

// MARK: List rows

/// Column widths, shared by the header and every row so they line up.
private enum Col {
    static let ticker: CGFloat = 58
    static let ret: CGFloat = 62
    static let score: CGFloat = 52
    static let quality: CGFloat = 52 * 3 + 12
    static let tests: CGFloat = 58
    static let needs: CGFloat = 50
    static let call: CGFloat = 44
    static let buy: CGFloat = 104
}

struct StockListHeader: View {
    private func h(_ t: String, _ w: CGFloat?, _ a: Alignment = .leading) -> some View {
        Text(t).font(Term.mono(9, weight: .bold)).tracking(0.5).foregroundStyle(Term.fgDim)
            .frame(width: w, alignment: a)
    }
    var body: some View {
        HStack(spacing: 8) {
            h("TICKER", Col.ticker)
            Text("COMPANY").font(Term.mono(9, weight: .bold)).tracking(0.5).foregroundStyle(Term.fgDim)
            Spacer(minLength: 6)
            h("RETURN", Col.ret, .trailing)
            HStack(spacing: 6) {
                h("GROWTH", Col.score); h("RETURNS", Col.score); h("BARRIER", Col.score)
            }
            .frame(width: Col.quality, alignment: .leading)
            h("8 TESTS", Col.tests, .trailing)
            h("NEEDS", Col.needs, .trailing)
            h("CALL", Col.call)
            h("BUY AT OR BELOW", Col.buy, .trailing)
        }
        .padding(.horizontal, 10).padding(.vertical, 4)
        .background(Term.bgHeader)
    }
}

struct StockListRow: View {
    let row: StockSheet.Row

    /// One of the three quality readings, as a short coloured word.
    private func q(_ s: StockSheet.Scored?) -> some View {
        let word = s?.score ?? "n/a"
        return Text(word.hasPrefix("PROBLEM") ? "PROBLEM" : word)
            .font(Term.mono(9, weight: word.hasPrefix("PROBLEM") ? .bold : .regular))
            .foregroundStyle(SheetStyle.score(s?.score))
            .frame(width: Col.score, alignment: .leading)
            .lineLimit(1)
    }

    var body: some View {
        HStack(spacing: 8) {
            Text(row.t).font(Term.mono(11, weight: .bold)).foregroundStyle(Term.amber)
                .frame(width: Col.ticker, alignment: .leading)
            Text(row.name).font(Term.mono(11)).foregroundStyle(Term.white).lineLimit(1)
            Spacer(minLength: 6)
            Text(SheetStyle.signed(row.ret)).font(Term.mono(11, weight: .bold))
                .foregroundStyle((row.ret ?? 0) >= 0 ? Term.positive : Term.negative)
                .frame(width: Col.ret, alignment: .trailing)
            HStack(spacing: 6) { q(row.growth); q(row.returns); q(row.barrier) }
                .frame(width: Col.quality, alignment: .leading)
            Text(row.testsLine).font(Term.mono(10))
                .foregroundStyle(row.count8 == nil ? Term.fgMuted : Term.white)
                .frame(width: Col.tests, alignment: .trailing)
            Text(row.needs ?? "n/a").font(Term.mono(10))
                .foregroundStyle(row.needs == "never" ? Term.negative : Term.fgDim)
                .frame(width: Col.needs, alignment: .trailing)
            Text(row.call ?? "n/a").font(Term.mono(10, weight: .bold))
                .foregroundStyle(SheetStyle.call(row.call))
                .frame(width: Col.call, alignment: .leading)
            Text(row.buyText ?? "none").font(Term.mono(10))
                .foregroundStyle(row.buy == nil ? Term.fgMuted : Term.fgDim)
                .frame(width: Col.buy, alignment: .trailing).lineLimit(1)
        }
        .padding(.horizontal, 10).padding(.vertical, 5)
        .contentShape(Rectangle())
        .overlay(alignment: .bottom) { Rectangle().fill(Term.border).frame(height: 1) }
    }
}

// MARK: One stock

struct StockDetailBody: View {
    let row: StockSheet.Row
    var prices: String? = nil
    var testsNote: String? = nil

    private func label(_ t: String) -> some View {
        Text(t).font(Term.mono(9)).tracking(0.5).foregroundStyle(Term.fgMuted)
    }

    private func stat(_ name: String, _ value: String, _ color: Color = Term.white,
                      note: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            label(name)
            Text(value).font(Term.mono(14, weight: .bold)).foregroundStyle(color)
            if let note { Text(note).font(Term.mono(9)).foregroundStyle(Term.fgMuted) }
        }
        .frame(minWidth: 96, alignment: .leading)
    }

    private func body(_ t: String, _ color: Color = Term.fgDim) -> some View {
        Text(t).font(Term.mono(11)).foregroundStyle(color)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// One of growth, returns, barrier: the score, then the reason.
    private func quality(_ name: String, _ s: StockSheet.Scored?, quoted: Bool = false) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text((s?.score ?? "n/a").uppercased())
                .font(Term.mono(10, weight: .bold))
                .foregroundStyle(SheetStyle.score(s?.score))
                .frame(width: 128, alignment: .leading)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(name).font(Term.mono(11, weight: .bold)).foregroundStyle(Term.white)
                    if let read = s?.read {
                        Text("the annual report reads: \(read)").font(Term.mono(9)).foregroundStyle(Term.fgMuted)
                    }
                }
                if let why = s?.why, !why.isEmpty {
                    body(quoted ? "\u{201C}\(why)\u{201D}" : why)
                } else {
                    body("No written reason on file.", Term.fgMuted)
                }
            }
        }
        .padding(.vertical, 5)
        .overlay(alignment: .bottom) { Rectangle().fill(Term.border).frame(height: 1) }
    }

    private func testRow(_ t: StockSheet.TestRow) -> some View {
        let s = SheetStyle.test(t.result)
        return HStack(alignment: .top, spacing: 10) {
            Text(s.mark).font(Term.mono(13, weight: .bold)).foregroundStyle(s.color)
                .frame(width: 16, alignment: .center)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text("\(t.n). \(t.name)").font(Term.mono(11, weight: .bold)).foregroundStyle(Term.white)
                    Text(s.word).font(Term.mono(9, weight: .bold)).foregroundStyle(s.color)
                }
                body(t.number ?? "Number not on file", t.result == "none" ? Term.fgMuted : Term.fgDim)
                Text("Passes at: \(t.rule)").font(Term.mono(9)).foregroundStyle(Term.fgMuted)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.vertical, 5)
        .overlay(alignment: .bottom) { Rectangle().fill(Term.border).frame(height: 1) }
    }

    private func failRow(_ f: StockSheet.Fail) -> some View {
        let color: Color = f.tag == "FLAW" ? Term.orange : f.tag == "ON THE LINE" ? Term.amber : Term.negative
        return HStack(alignment: .top, spacing: 10) {
            Text(f.tag).font(Term.mono(10, weight: .bold)).foregroundStyle(color)
                .frame(width: 128, alignment: .leading)
            VStack(alignment: .leading, spacing: 1) {
                Text(f.what).font(Term.mono(11, weight: .bold)).foregroundStyle(Term.white)
                if let d = f.detail, !d.isEmpty { body(d) }
            }
        }
        .padding(.vertical, 3)
    }

    /// Everything the name fails, in one place, before the reasons.
    /// It says what is not scored too: a name with no score on file
    /// must not read as a name with nothing wrong.
    @ViewBuilder private var failsBlock: some View {
        let quality = row.qualityFails
        let unscored = row.unscored
        label("QUALITY, WHICH SETS THE RETURN IT NEEDS")
        if quality.isEmpty {
            if unscored.count == 3 {
                body("Not scored.", Term.fgMuted)
            } else {
                body(unscored.isEmpty ? "Nothing fails: barrier, growth and returns pass, with no other problem."
                                      : "Nothing scored fails.",
                     unscored.isEmpty ? Term.positive : Term.fgDim)
            }
        } else {
            ForEach(quality) { failRow($0) }
        }
        if !unscored.isEmpty && unscored.count < 3 {
            body("No score on file: \(unscored.joined(separator: ", ")).", Term.fgMuted)
        }

        let tests = row.testFails
        let scored = row.testsWithResult
        label("THE EIGHT TESTS").padding(.top, 6)
        if scored == 0 {
            body("No test has a result on file.", Term.fgMuted)
        } else if tests.isEmpty {
            body(scored == 8 ? "All eight are met." : "None of the \(scored) with a result fails.",
                 scored == 8 ? Term.positive : Term.fgDim)
        } else {
            ForEach(tests) { failRow($0) }
        }
        if scored > 0 && scored < 8 {
            body("\(8 - scored) of the eight \(8 - scored == 1 ? "has" : "have") no result on file.", Term.fgMuted)
        }
    }

    private func caseNote(_ c: StockSheet.Case) -> String? {
        let parts = [c.weight.map { "weight \(Int($0.rounded()))%" }, c.value.map { "worth \($0)" }]
            .compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private var testsTitle: String {
        row.count8.map { "The eight tests · \($0) of 8 met" } ?? "The eight tests · no count on file"
    }

    private var qualityTitle: String {
        let tally = row.qualityLine.map { " · \($0)" } ?? ""
        return "Quality\(tally) · " + (row.needs == "never" ? "never a buy" : "needs \(row.needs ?? "n/a")")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(row.t).font(Term.mono(18, weight: .bold)).foregroundStyle(Term.amber)
                Text(row.name).font(Term.mono(14)).foregroundStyle(Term.white)
                Spacer()
                Text(row.priceText ?? "").font(Term.mono(12)).foregroundStyle(Term.fgDim)
            }

            if let note = row.note, !note.isEmpty {
                Text(note).font(Term.mono(10)).foregroundStyle(Term.amber)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            VStack(alignment: .leading, spacing: 3) {
                SectionLabel(text: "What it does")
                if let what = row.what {
                    body(what, Term.white)
                    if let from = row.whatFrom {
                        Text("From \(from).").font(Term.mono(9)).foregroundStyle(Term.fgMuted)
                    }
                } else {
                    body("No description on file.", Term.fgMuted)
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                SectionLabel(text: "Estimated return")
                HStack(alignment: .top, spacing: 18) {
                    stat("RETURN A YEAR", SheetStyle.signed(row.ret),
                         (row.ret ?? 0) >= 0 ? Term.positive : Term.negative, note: "all cases weighed")
                    stat("P/E VIEW", SheetStyle.signed(row.pe), Term.fgDim, note: "same model on P/E")
                    stat("NEEDS", row.needs ?? "n/a",
                         row.needs == "never" ? Term.negative : Term.white,
                         note: row.needs == "never" ? "never a buy" : "return to buy")
                    stat("CALL", row.call ?? "n/a", SheetStyle.call(row.call))
                    stat("BUY AT OR BELOW", row.buyText ?? "none", Term.white,
                         note: row.buy != nil ? row.buyVs.map { "\(SheetStyle.signed($0)) from the price" } : nil)
                }
                if let src = row.source {
                    Text("Number from: \(src). \((row.priceNote ?? prices).map { "Prices: \($0)" } ?? "")")
                        .font(Term.mono(9)).foregroundStyle(Term.fgMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            VStack(alignment: .leading, spacing: 0) {
                SectionLabel(text: "Where it fails").padding(.bottom, 3)
                failsBlock
            }

            VStack(alignment: .leading, spacing: 0) {
                SectionLabel(text: qualityTitle)
                    .padding(.bottom, 2)
                // The barrier first: it weighs most, and a failed one
                // is always a problem.
                quality("Barrier", row.barrier, quoted: row.barrier?.why != nil && row.barrier?.ours != true)
                quality("Growth", row.growth)
                quality("Returns", row.returns)
                HStack(alignment: .top, spacing: 10) {
                    let other = row.other ?? []
                    Text(other.isEmpty ? "NONE" : other.joined(separator: ", ").uppercased())
                        .font(Term.mono(10, weight: .bold))
                        .foregroundStyle(other.isEmpty ? Term.positive : Term.negative)
                        .frame(width: 128, alignment: .leading)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Other problems").font(Term.mono(11, weight: .bold)).foregroundStyle(Term.white)
                        body(row.otherWhy ?? "No written reason on file.",
                             row.otherWhy == nil ? Term.fgMuted : Term.fgDim)
                    }
                }
                .padding(.vertical, 5)
            }

            VStack(alignment: .leading, spacing: 0) {
                SectionLabel(text: testsTitle).padding(.bottom, 2)
                if let file = row.fileLine, !file.isEmpty {
                    Text("Research file: \(file)").font(Term.mono(10)).foregroundStyle(Term.fgDim)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.bottom, 2)
                }
                if let note = row.countNote, !note.isEmpty {
                    // Amber when the rows and the count disagree; that
                    // is a thing to know before reading the rows.
                    Text(note).font(Term.mono(10))
                        .foregroundStyle(note.contains("do not agree") ? Term.amber : Term.fgMuted)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.bottom, 2)
                }
                if let testsNote = row.testsNote ?? testsNote {
                    Text(testsNote).font(Term.mono(9)).foregroundStyle(Term.fgMuted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, 3)
                }
                ForEach(row.tests ?? []) { testRow($0) }
            }

            if let doubt = row.doubt, !doubt.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    SectionLabel(text: "Where it could be wrong")
                    body(doubt)
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                SectionLabel(text: "The cases · return a year")
                if let cases = row.cases, !cases.isEmpty {
                    HStack(alignment: .top, spacing: 18) {
                        ForEach(cases) { c in
                            stat(c.name.uppercased(), SheetStyle.signed(c.ret),
                                 c.ret.map { $0 >= 0 ? Term.positive : Term.negative } ?? Term.fgMuted,
                                 note: caseNote(c))
                        }
                        stat("ALL CASES WEIGHED", SheetStyle.signed(row.ret),
                             (row.ret ?? 0) >= 0 ? Term.positive : Term.negative, note: "the return at the top")
                    }
                    ForEach(cases.filter { !($0.says ?? "").isEmpty }) { c in
                        body("\(c.name): \(c.says ?? "")")
                    }
                } else {
                    body("No case returns on file for this name.\(row.source.map { " Its return is from: \($0)." } ?? "")",
                         Term.fgMuted)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
