import Foundation

/// A single contact in the App → Extension snapshot. Privacy-minimal: id +
/// display name (+ optional initials) only — no notes, history, or contact
/// details ever cross into the extension.
struct ImessageContact: Decodable, Identifiable {
    let personId: String
    let displayName: String
    let initials: String?

    var id: String { personId }
}

/// A single circle in the App → Extension snapshot.
struct ImessageCircle: Decodable, Identifiable {
    let key: String
    let label: String
    let color: String

    var id: String { key }
}

/// One "add to circle" op the extension appends for the app to apply on its next
/// foreground. `personId` present = an existing Dunbar person; `newName` present
/// = a name the sender typed (applied match-or-create app-side).
///
/// `newCircleLabel` present = the sender chose "New circle" and typed a label
/// instead of picking an existing one. In that case `circleKey` is left empty
/// (`""`) and the app resolves the label to a circle key (reuse-by-label, else
/// create) when it applies the op. For the normal pick-existing path
/// `newCircleLabel` is nil and `circleKey` carries the chosen circle's key.
struct CircleOp: Codable {
    let personId: String?
    let newName: String?
    let circleKey: String
    let newCircleLabel: String?
    let at: Double
}

/// Reads the app's snapshots and appends pending ops through the shared App Group
/// container (`group.com.dunbarapp.mobile`). Mirrors the JS side in
/// `src/lib/imessage-bridge.ts`. All reads are tolerant of a missing/corrupt file
/// (return empty); the append is a best-effort read-modify-write.
enum ImessageSharedStore {
    static let appGroupID = "group.com.dunbarapp.mobile"
    static let contactsFile = "dunbar-imessage-contacts.json"
    static let circlesFile = "dunbar-imessage-circles.json"
    static let customStartersFile = "dunbar-imessage-custom-starters.json"
    static let pendingOpsFile = "dunbar-imessage-pending-circle-ops.json"

    private static func containerURL() -> URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupID)
    }

    private static func fileURL(_ name: String) -> URL? {
        containerURL()?.appendingPathComponent(name)
    }

    /// The lean contact snapshot, or `[]` when the app hasn't synced yet.
    static func loadContacts() -> [ImessageContact] {
        guard let url = fileURL(contactsFile), let data = try? Data(contentsOf: url) else {
            return []
        }
        return (try? JSONDecoder().decode([ImessageContact].self, from: data)) ?? []
    }

    /// The circle registry snapshot, or `[]` when the app hasn't synced yet.
    static func loadCircles() -> [ImessageCircle] {
        guard let url = fileURL(circlesFile), let data = try? Data(contentsOf: url) else {
            return []
        }
        return (try? JSONDecoder().decode([ImessageCircle].self, from: data)) ?? []
    }

    /// The user's own conversation starters (a plain `[String]`), or `[]` when the
    /// app hasn't synced any / the file is missing or corrupt. Templates keep their
    /// `{firstname}` token; the caller resolves it like the bundled starters.
    static func loadCustomStarters() -> [String] {
        guard let url = fileURL(customStartersFile), let data = try? Data(contentsOf: url) else {
            return []
        }
        return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }

    /// Append an op to the append-only pending-ops file (read-modify-write).
    /// Tolerates a missing/corrupt/`[]` existing file. Returns whether the write
    /// succeeded so the UI can confirm.
    @discardableResult
    static func appendOp(_ op: CircleOp) -> Bool {
        guard let url = fileURL(pendingOpsFile) else { return false }

        var ops: [CircleOp] = []
        if let data = try? Data(contentsOf: url) {
            ops = (try? JSONDecoder().decode([CircleOp].self, from: data)) ?? []
        }
        ops.append(op)

        guard let encoded = try? JSONEncoder().encode(ops) else { return false }
        do {
            try encoded.write(to: url, options: .atomic)
            return true
        } catch {
            NSLog("[Dunbar] appendOp failed: \(error.localizedDescription)")
            return false
        }
    }
}
