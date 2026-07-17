import Foundation

/// One browsable category of starters, decoded from the bundled JSON resource.
struct StarterCategory: Decodable, Identifiable {
    let key: String
    let label: String
    /// Raw templates — the `{firstname}` token is still present here and is
    /// resolved to the no-name fallback at display / insert time.
    let starters: [String]

    var id: String { key }
}

/// The starter library the extension renders, decoded from
/// `ConversationStarters.json` (generated from `src/lib/conversation-starters.ts`).
///
/// The extension is identity-free — it never knows the recipient — so the shared
/// `{firstname}` token always resolves to `fallbackFirstName` ("there"), exactly
/// like `personalizeStarter(template, "")` on the JS side. We do the substitution
/// here with a literal, case-insensitive swap to mirror `personalize`'s
/// `/\{firstname\}/gi` behaviour.
struct StarterLibrary: Decodable {
    let firstNameToken: String
    let fallbackFirstName: String
    let categories: [StarterCategory]

    /// The text to show / insert for a template: the `{firstname}` token replaced
    /// by the fallback word, so no literal token ever reaches the compose field.
    func resolved(_ template: String) -> String {
        guard !firstNameToken.isEmpty else { return template }
        return template.replacingOccurrences(
            of: firstNameToken,
            with: fallbackFirstName,
            options: [.caseInsensitive]
        )
    }

    /// Load and decode the bundled resource. Falls back to an empty library (the
    /// view shows a friendly empty state) rather than crashing the extension.
    static func load() -> StarterLibrary {
        let bundle = Bundle(for: MessagesViewController.self)
        guard
            let url = bundle.url(forResource: "ConversationStarters", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let library = try? JSONDecoder().decode(StarterLibrary.self, from: data)
        else {
            return StarterLibrary(firstNameToken: "{firstname}", fallbackFirstName: "there", categories: [])
        }
        return library
    }
}
