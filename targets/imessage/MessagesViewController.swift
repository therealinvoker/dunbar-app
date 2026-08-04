import Messages
import SwiftUI
import UIKit

/// Host controller for the Dunbar iMessage app (Messages "+" drawer → "Dunbar").
///
/// It presents `DunbarRootView`, a SwiftUI view with a segmented mode toggle over
/// two modes that share this host:
///  - "Starters": the identity-free Conversation Starter picker — on tap it
///    inserts the chosen starter as plain, editable text via
///    `activeConversation.insertText(_:)` (no auto-send, no links, no backend).
///  - "Add to circle": the sender picks a contact (or types a new name) and a
///    circle; the choice is queued in the shared App Group container and applied
///    by the app on its next foreground. Still no network.
class MessagesViewController: MSMessagesAppViewController {
    private var hosting: UIHostingController<DunbarRootView>?

    override func viewDidLoad() {
        super.viewDidLoad()
        embedPicker()
    }

    override func willBecomeActive(with conversation: MSConversation) {
        super.willBecomeActive(with: conversation)
        // The list/pickers need room — open expanded when we start compact.
        if presentationStyle == .compact {
            requestPresentationStyle(.expanded)
        }
    }

    private func embedPicker() {
        // Bundled curated categories + the user's own "Custom" starters synced from
        // the app (App Group). A missing/empty snapshot appends nothing.
        let library = StarterLibrary.load()
            .withCustomStarters(ImessageSharedStore.loadCustomStarters())
        let root = DunbarRootView(
            library: library,
            onSelectStarter: { [weak self] text in
                self?.insert(text)
            },
            requestExpanded: { [weak self] in
                guard let self, self.presentationStyle == .compact else { return }
                self.requestPresentationStyle(.expanded)
            }
        )

        let controller = UIHostingController(rootView: root)
        addChild(controller)
        controller.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(controller.view)
        NSLayoutConstraint.activate([
            controller.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            controller.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            controller.view.topAnchor.constraint(equalTo: view.topAnchor),
            controller.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        controller.didMove(toParent: self)
        hosting = controller
    }

    /// Insert the chosen starter into the compose field (staged, NOT sent — the
    /// user reviews/edits and taps Send), then collapse so the compose field is
    /// in focus.
    private func insert(_ text: String) {
        activeConversation?.insertText(text) { error in
            if let error = error {
                NSLog("[Dunbar] insertText failed: \(error.localizedDescription)")
            }
        }
        requestPresentationStyle(.compact)
    }
}
