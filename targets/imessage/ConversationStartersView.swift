import SwiftUI

/// SwiftUI picker mirroring the in-app `ConversationStarterPicker`: a
/// horizontally scrollable row of category pills with the active category's
/// starters listed below. Tapping a starter hands the RESOLVED text (the
/// `{firstname}` token already swapped for the fallback) back to the host
/// controller, which inserts it into the Messages compose field.
struct ConversationStartersView: View {
    let library: StarterLibrary
    let onSelect: (String) -> Void

    @State private var activeKey: String

    init(library: StarterLibrary, onSelect: @escaping (String) -> Void) {
        self.library = library
        self.onSelect = onSelect
        _activeKey = State(initialValue: library.categories.first?.key ?? "")
    }

    private var activeCategory: StarterCategory? {
        library.categories.first(where: { $0.key == activeKey }) ?? library.categories.first
    }

    var body: some View {
        Group {
            if library.categories.isEmpty {
                emptyState
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    header
                    categoryTabs
                    starterList
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground))
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Conversation starter".uppercased())
                .font(.caption2.weight(.semibold))
                .foregroundColor(.secondary)
                .tracking(1)
            Text("Pick something to say")
                .font(.title3.weight(.semibold))
            Text("Tap a starter to drop it into your message — finish any “…” in your own words.")
                .font(.footnote)
                .foregroundColor(.secondary)
        }
        .padding(.horizontal, 16)
        .padding(.top, 14)
        .padding(.bottom, 8)
    }

    private var categoryTabs: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(library.categories) { category in
                    let active = category.key == activeCategory?.key
                    Button {
                        activeKey = category.key
                    } label: {
                        Text(category.label)
                            .font(.footnote.weight(.semibold))
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(active ? Color.accentColor : Color(.secondarySystemBackground))
                            .foregroundColor(active ? Color.white : Color.primary)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(category.label) starters")
                    .accessibilityAddTraits(active ? [.isSelected] : [])
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
    }

    private var starterList: some View {
        ScrollView {
            LazyVStack(spacing: 8) {
                ForEach(Array((activeCategory?.starters ?? []).enumerated()), id: \.offset) { _, starter in
                    let preview = library.resolved(starter)
                    Button {
                        onSelect(preview)
                    } label: {
                        Text(preview)
                            .font(.callout)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 13)
                            .background(Color(.secondarySystemBackground))
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .foregroundColor(.primary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Use starter: \(preview)")
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 20)
        }
    }

    private var emptyState: some View {
        VStack(spacing: 8) {
            Text("Starters unavailable")
                .font(.headline)
            Text("Open the Dunbar app, then try again.")
                .font(.footnote)
                .foregroundColor(.secondary)
                .multilineTextAlignment(.center)
        }
        .padding(24)
    }
}
