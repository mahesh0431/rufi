import SwiftUI

/// Whisper-thin 44 pt icon-only 4-destination bottom navigation bar
/// (`Focus · Rufi · My Health · Settings`) with a compact soft pill behind
/// only the active icon, preserving VoiceOver labels and Large Content Viewer.
struct BottomTabBar: View {
    static let height: CGFloat = 44

    let selected: Tab
    let theme: Theme
    let choose: (Tab) -> Void

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Tab.allCases) { tab in
                let isSelected = tab == selected
                Button {
                    choose(tab)
                } label: {
                    ZStack {
                        if isSelected {
                            Capsule()
                                .fill(theme.tabPill)
                                .frame(width: 56, height: 34)
                        }
                        Image(systemName: tab.symbol(selected: isSelected))
                            .font(.system(size: 19, weight: isSelected ? .semibold : .regular))
                            .symbolRenderingMode(.monochrome)
                            .foregroundStyle(isSelected ? theme.ink : theme.muted)
                    }
                    .frame(maxWidth: .infinity, minHeight: Self.height)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tab.title)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityShowsLargeContentViewer {
                    Label(tab.title, systemImage: tab.symbol(selected: true))
                }
            }
        }
        .padding(.horizontal, 12)
        .frame(height: Self.height)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .sensoryFeedback(.selection, trigger: selected)
    }
}

/// Progressive bottom blur behind the floating chat composer (and behind the
/// thin icon bar when resting on Chat). Never used on non-chat tabs.
struct BottomBlurVeil: View {
    let pageColor: Color
    let withTabBar: Bool

    var body: some View {
        ZStack(alignment: .bottom) {
            Rectangle()
                .fill(withTabBar ? Material.regularMaterial : Material.ultraThinMaterial)
                .mask {
                    LinearGradient(
                        stops: [
                            .init(color: .clear, location: 0),
                            .init(color: .black.opacity(0.55), location: 0.32),
                            .init(color: .black.opacity(0.92), location: 0.68),
                            .init(color: .black, location: 1),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }

            LinearGradient(
                stops: withTabBar
                    ? [
                        .init(color: .clear, location: 0),
                        .init(color: pageColor.opacity(0.35), location: 0.28),
                        .init(color: pageColor.opacity(0.85), location: 0.58),
                        .init(color: pageColor.opacity(0.97), location: 0.88),
                        .init(color: pageColor, location: 1),
                    ]
                    : [
                        .init(color: .clear, location: 0),
                        .init(color: pageColor.opacity(0.22), location: 0.38),
                        .init(color: pageColor.opacity(0.75), location: 1),
                    ],
                startPoint: .top,
                endPoint: .bottom
            )
        }
        .ignoresSafeArea(edges: .bottom)
        .allowsHitTesting(false)
    }
}
