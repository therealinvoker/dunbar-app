import SwiftUI

/// The "Add to circle" mode: the sender picks a contact (an existing Dunbar
/// person from the synced snapshot OR a new name they type) and a circle. The
/// choice is appended to the shared pending-ops file and applied by the app on
/// its next foreground (match-or-create). No network; reads/writes only the App
/// Group container.
///
/// A tiny three-phase state machine keeps the extension lean: pick a target →
/// pick a circle → brief confirmation.
struct AddToCircleView: View {
    /// Ask the host controller to expand so the list/pickers have room.
    let requestExpanded: () -> Void

    private enum Phase: Equatable {
        case pickTarget
        case pickCircle(Target)
        case done(name: String, circleLabel: String)
    }

    /// Who the op is about — an existing person (id) or a typed new name.
    private struct Target: Equatable {
        let personId: String?
        let name: String
    }

    @State private var contacts: [ImessageContact] = []
    @State private var circles: [ImessageCircle] = []
    @State private var loaded = false

    @State private var phase: Phase = .pickTarget
    @State private var search = ""
    @State private var newName = ""

    /// Circle-picker phase: whether the inline "new circle" name field is shown,
    /// and the label being typed there.
    @State private var creatingCircle = false
    @State private var newCircleName = ""

    var body: some View {
        Group {
            if loaded && contacts.isEmpty {
                emptyState
            } else {
                switch phase {
                case .pickTarget:
                    pickTargetView
                case let .pickCircle(target):
                    pickCircleView(for: target)
                case let .done(name, circleLabel):
                    doneView(name: name, circleLabel: circleLabel)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground))
        .onAppear {
            requestExpanded()
            reload()
        }
    }

    // MARK: - Data

    private func reload() {
        contacts = ImessageSharedStore.loadContacts()
        circles = ImessageSharedStore.loadCircles()
        loaded = true
    }

    private var filteredContacts: [ImessageContact] {
        let query = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !query.isEmpty else { return contacts }
        return contacts.filter { $0.displayName.lowercased().contains(query) }
    }

    // MARK: - Phase 1: pick a target

    private var pickTargetView: some View {
        VStack(alignment: .leading, spacing: 0) {
            header(
                eyebrow: "Add to circle",
                title: "Who do you want to add?",
                subtitle: "Pick someone from Dunbar, or add a new name."
            )

            searchField

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    addSomeoneNewRow

                    ForEach(filteredContacts) { contact in
                        Button {
                            phase = .pickCircle(Target(personId: contact.personId, name: contact.displayName))
                        } label: {
                            contactRow(contact)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Add \(contact.displayName) to a circle")
                    }

                    if filteredContacts.isEmpty && !search.isEmpty {
                        Text("No matches for “\(search)”.")
                            .font(.footnote)
                            .foregroundColor(.secondary)
                            .padding(.horizontal, 4)
                            .padding(.top, 4)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 20)
            }
        }
    }

    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .foregroundColor(.secondary)
            TextField("Search contacts", text: $search)
                .textInputAutocapitalization(.words)
                .autocorrectionDisabled()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }

    private var addSomeoneNewRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Add someone new".uppercased())
                .font(.caption2.weight(.semibold))
                .foregroundColor(.secondary)
                .tracking(1)
            HStack(spacing: 8) {
                TextField("Type a name", text: $newName)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(Color(.secondarySystemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                Button {
                    commitNewName()
                } label: {
                    Text("Next")
                        .font(.footnote.weight(.semibold))
                        .padding(.horizontal, 16)
                        .padding(.vertical, 11)
                        .background(canAddNew ? Color.accentColor : Color(.tertiarySystemBackground))
                        .foregroundColor(canAddNew ? Color.white : Color.secondary)
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(!canAddNew)
                .accessibilityLabel("Add typed name to a circle")
            }
        }
        .padding(.bottom, 6)
    }

    private var canAddNew: Bool {
        !newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func commitNewName() {
        let trimmed = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        phase = .pickCircle(Target(personId: nil, name: trimmed))
    }

    private func contactRow(_ contact: ImessageContact) -> some View {
        HStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(Color(.secondarySystemBackground))
                    .frame(width: 36, height: 36)
                Text(contact.initials ?? String(contact.displayName.prefix(1)).uppercased())
                    .font(.footnote.weight(.semibold))
                    .foregroundColor(.secondary)
            }
            Text(contact.displayName)
                .font(.callout)
                .foregroundColor(.primary)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
    }

    // MARK: - Phase 2: pick a circle

    private func pickCircleView(for target: Target) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            header(
                eyebrow: "Add to circle",
                title: "Add \(target.name) to…",
                subtitle: "Pick a circle. You can change it later in Dunbar."
            )

            ScrollView {
                LazyVStack(spacing: 8) {
                    newCircleSection(for: target)

                    ForEach(circles) { circle in
                        Button {
                            confirm(target: target, circle: circle)
                        } label: {
                            circleRow(circle)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Add \(target.name) to \(circle.label)")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 20)
            }

            Button {
                creatingCircle = false
                newCircleName = ""
                phase = .pickTarget
            } label: {
                Text("Back")
                    .font(.footnote.weight(.semibold))
                    .foregroundColor(.accentColor)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 16)
            .padding(.bottom, 16)
        }
    }

    /// A "+ New circle" affordance at the top of the circle list: a single row
    /// that expands into a name field plus a "Create & add" confirm button. On
    /// confirm we append a new-circle op (see `confirmNewCircle`).
    private func newCircleSection(for target: Target) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if creatingCircle {
                HStack(spacing: 8) {
                    TextField("New circle name", text: $newCircleName)
                        .textInputAutocapitalization(.words)
                        .autocorrectionDisabled()
                        .padding(.horizontal, 12)
                        .padding(.vertical, 10)
                        .background(Color(.secondarySystemBackground))
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    Button {
                        confirmNewCircle(for: target)
                    } label: {
                        Text("Create & add")
                            .font(.footnote.weight(.semibold))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 11)
                            .background(canCreateCircle ? Color.accentColor : Color(.tertiarySystemBackground))
                            .foregroundColor(canCreateCircle ? Color.white : Color.secondary)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .disabled(!canCreateCircle)
                    .accessibilityLabel("Create circle and add \(target.name)")
                }
            } else {
                Button {
                    creatingCircle = true
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "plus.circle.fill")
                            .foregroundColor(.accentColor)
                        Text("New circle")
                            .font(.callout.weight(.medium))
                            .foregroundColor(.accentColor)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 14)
                    .background(Color(.secondarySystemBackground))
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Create a new circle")
            }
        }
        .padding(.bottom, 4)
    }

    private var canCreateCircle: Bool {
        !newCircleName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Append a new-circle op: carry the typed label in `newCircleLabel` with an
    /// empty `circleKey`; the app resolves it (reuse-by-label, else create) when
    /// it applies the op. Mirrors `confirm` otherwise.
    private func confirmNewCircle(for target: Target) {
        let label = newCircleName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { return }
        let op = CircleOp(
            personId: target.personId,
            newName: target.personId == nil ? target.name : nil,
            circleKey: "",
            newCircleLabel: label,
            at: Date().timeIntervalSince1970 * 1000
        )
        ImessageSharedStore.appendOp(op)
        // Reset the inputs for the next add.
        search = ""
        newName = ""
        newCircleName = ""
        creatingCircle = false
        phase = .done(name: target.name, circleLabel: label)
    }

    private func circleRow(_ circle: ImessageCircle) -> some View {
        HStack(spacing: 12) {
            Circle()
                .fill(Color(hex: circle.color) ?? .gray)
                .frame(width: 16, height: 16)
            Text(circle.label)
                .font(.callout.weight(.medium))
                .foregroundColor(.primary)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 14)
        .background(Color(.secondarySystemBackground))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func confirm(target: Target, circle: ImessageCircle) {
        let op = CircleOp(
            personId: target.personId,
            newName: target.personId == nil ? target.name : nil,
            circleKey: circle.key,
            newCircleLabel: nil,
            at: Date().timeIntervalSince1970 * 1000
        )
        ImessageSharedStore.appendOp(op)
        // Reset the inputs for the next add.
        search = ""
        newName = ""
        newCircleName = ""
        creatingCircle = false
        phase = .done(name: target.name, circleLabel: circle.label)
    }

    // MARK: - Phase 3: confirmation

    private func doneView(name: String, circleLabel: String) -> some View {
        VStack(spacing: 12) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 44))
                .foregroundColor(.green)
            Text("Added \(name) to \(circleLabel)")
                .font(.headline)
                .multilineTextAlignment(.center)
            Text("Dunbar will apply this the next time you open the app.")
                .font(.footnote)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
            Button {
                phase = .pickTarget
            } label: {
                Text("Add another")
                    .font(.footnote.weight(.semibold))
                    .padding(.horizontal, 18)
                    .padding(.vertical, 11)
                    .background(Color.accentColor)
                    .foregroundColor(.white)
                    .clipShape(Capsule())
            }
            .buttonStyle(.plain)
            .padding(.top, 4)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Shared bits

    private func header(eyebrow: String, title: String, subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(eyebrow.uppercased())
                .font(.caption2.weight(.semibold))
                .foregroundColor(.secondary)
                .tracking(1)
            Text(title)
                .font(.title3.weight(.semibold))
            Text(subtitle)
                .font(.footnote)
                .foregroundColor(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 8)
    }

    private var emptyState: some View {
        VStack(spacing: 8) {
            Text("No contacts yet")
                .font(.headline)
            Text("Open Dunbar once to sync your contacts, then come back here.")
                .font(.footnote)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private extension Color {
    /// Parse a `#rrggbb` (or `rrggbb`) hex string into a `Color`; nil if unparseable.
    init?(hex: String) {
        var value = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.hasPrefix("#") { value.removeFirst() }
        guard value.count == 6, let int = UInt64(value, radix: 16) else { return nil }
        let r = Double((int >> 16) & 0xFF) / 255.0
        let g = Double((int >> 8) & 0xFF) / 255.0
        let b = Double(int & 0xFF) / 255.0
        self = Color(red: r, green: g, blue: b)
    }
}
