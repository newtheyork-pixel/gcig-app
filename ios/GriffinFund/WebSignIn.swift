import AuthenticationServices
import SwiftUI
import UIKit

/// The website's sign-in, shown inside the app.
///
/// The button used to be a Link, which leaves the app for Safari and
/// relies on the page finding its way back through a custom scheme.
/// Apple's guidance on sign-in says that linking out to the default
/// browser "provides a poor user experience and isn't appropriate", and
/// it is also the weaker design: any app can register `griffin-terminal`,
/// so a code handed to the system to route can be routed to somebody
/// else.
///
/// ASWebAuthenticationSession is the system's answer to both. The page
/// opens in a sheet over the app, it shares Safari's cookies so a member
/// already signed in on the website does not type a password twice, and
/// the callback comes back to this closure and to nobody else.
///
/// The website does not change. It still mints the ninety-second code
/// and still links to `griffin-terminal://auth?code=…`; the sheet ends
/// when that link is followed.
@MainActor
final class WebSignIn: NSObject, ObservableObject,
                       ASWebAuthenticationPresentationContextProviding {
    /// Held for as long as the sheet is up. The session is not retained by
    /// the system, and one that is released takes its sheet down with it.
    private var live: ASWebAuthenticationSession?

    func start(onCode: @escaping @MainActor (String) -> Void) {
        // A second tap while the sheet is rising must not stack a second
        // sheet behind it.
        guard live == nil else { return }

        let web = ASWebAuthenticationSession(
            url: Session.handoffURL,
            callbackURLScheme: Session.handoffScheme
        ) { [weak self] url, _ in
            // Called off the main thread. A dismissed sheet arrives here
            // as an error with no URL, and that is not a failure to show
            // anybody: they closed it.
            Task { @MainActor in
                self?.live = nil
                guard let url, let code = Session.handoffCode(in: url) else { return }
                onCode(code)
            }
        }
        web.presentationContextProvider = self
        web.prefersEphemeralWebBrowserSession = false
        live = web

        // start() answers false when the system cannot present the sheet.
        // Leaving for Safari is the old behaviour and still signs the
        // member in, through `onOpenURL`, so it is the fallback and not an
        // error message.
        if !web.start() {
            live = nil
            UIApplication.shared.open(Session.handoffURL)
        }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        // The system calls this on the main thread, and says so in the
        // header; the protocol just predates the annotation.
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            if let key = scenes.flatMap(\.windows).first(where: \.isKeyWindow) { return key }
            if let scene = scenes.first { return UIWindow(windowScene: scene) }
            return UIWindow()
        }
    }
}
