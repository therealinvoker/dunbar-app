import Messages
import SwiftUI
import UIKit

/// Host controller for the Dunbar iMessage app (Messages "+" drawer → "Dunbar").
///
/// v1 is intentionally tiny and identity-free: it presents the Conversation
/// Starter picker (a SwiftUI view) and, on tap, inserts the chosen starter as
/// plain, editable text into the current message via
/// `activeConversation.insertText(_:)`. It does NOT auto-send, mint links, read
/// the recipient, or touch any backend — so there is no network and nothing to
/// clean up between conversations.
class MessagesViewController: MSMessagesAppViewController {
    private var hosting: UIHostingController<ConversationStartersView>?

    override func viewDidLoad() {
        super.viewDidLoad()
        embedPicker()
    }

    override func willBecomeActive(with conversation: MSConversation) {
        super.willBecomeActive(with: conversation)
        // The starter list needs room — open expanded when we start compact.
        if presentationStyle == .compact {
            requestPresentationStyle(.expanded)
        }
    }

    private func embedPicker() {
        let library = StarterLibrary.load()
        let root = ConversationStartersView(library: library) { [weak self] text in
            self?.insert(text)
        }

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
