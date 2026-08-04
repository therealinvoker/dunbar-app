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
    /// Stable key/label for the user-defined "Custom" category appended at runtime
    /// from the App Group snapshot (never part of the bundled JSON).
    static let customCategoryKey = "custom"
    static let customCategoryLabel = "Custom"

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

    /// Return a copy with the user's own starters appended as a trailing "Custom"
    /// category. A missing/empty/corrupt list simply adds nothing — the picker
    /// then shows only the bundled categories, exactly as before. Blank entries
    /// are dropped so an empty category is never rendered.
    func withCustomStarters(_ custom: [String]) -> StarterLibrary {
        let cleaned = custom
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !cleaned.isEmpty else { return self }
        let customCategory = StarterCategory(
            key: StarterLibrary.customCategoryKey,
            label: StarterLibrary.customCategoryLabel,
            starters: cleaned
        )
        return StarterLibrary(
            firstNameToken: firstNameToken,
            fallbackFirstName: fallbackFirstName,
            categories: categories + [customCategory]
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
