import SwiftUI

/// Root of the Dunbar iMessage app: a segmented mode toggle over the two modes
/// that share the host — the existing "Starters" (Conversation Starters) picker
/// and the new "Add to circle" flow. The starter behavior is unchanged; the
/// toggle simply swaps which child view is shown.
struct DunbarRootView: View {
    enum Mode: String, CaseIterable, Identifiable {
        case starters = "Starters"
        case addToCircle = "Add to circle"

        var id: String { rawValue }
    }

    let library: StarterLibrary
    let onSelectStarter: (String) -> Void
    let requestExpanded: () -> Void

    @State private var mode: Mode = .starters

    var body: some View {
        VStack(spacing: 0) {
            Picker("Mode", selection: $mode) {
                ForEach(Mode.allCases) { mode in
                    Text(mode.rawValue).tag(mode)
                }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 4)
            .accessibilityLabel("Dunbar mode")

            switch mode {
            case .starters:
                ConversationStartersView(library: library, onSelect: onSelectStarter)
            case .addToCircle:
                AddToCircleView(requestExpanded: requestExpanded)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground))
        .onChange(of: mode) { newMode in
            if newMode == .addToCircle { requestExpanded() }
        }
    }
}
