import SwiftUI

// SCRN: every company looked at, on one screen.
//
// The same document as the "All stocks" button in RSCH, as a function
// of its own so it is one command away: the list with each name's
// return a year and how many criteria it meets, and behind each name
// where it fails and its bear, base and bull cases.
//
// The server keeps the document for the owner and tells everybody else
// there is no such thing. For them the pane says so, and the function
// stays out of HELP, the menus and the pickers (see `Unlisted`).
struct StocksPanel: View {
    static let functionID = "SCRN"

    @State private var state: Loadable<StockSheet> = .loading
    /// True once the server has said this account has no such screen.
    /// Kept apart from a failure: it is an answer, not an error, and
    /// offering Retry on it would promise something that cannot come.
    @State private var none = false
    @State private var open: String?

    var body: some View {
        Group {
            if none {
                PanelMessage(text: "Nothing here for this account.")
            } else {
                PanelState(state: state, retry: { Task { await load() } }) { sheet in
                    StocksSheetView(sheet: sheet,
                                    research: { ticker in
                                        NotificationCenter.default.post(name: .runCommand,
                                                                        object: "\(ticker) RSCH")
                                    },
                                    open: $open)
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        do {
            let data = try await API.shared.get("/research/sheets/criteria")
            let env = try await API.shared.decode(StockSheet.Envelope.self, from: data)
            Unlisted.set(Self.functionID, opened: true)
            none = false
            state = .loaded(env.data)
        } catch API.Failure.http(404, _) {
            Unlisted.set(Self.functionID, opened: false)
            none = true
        } catch {
            state = .failed(error.localizedDescription)
        }
    }
}
