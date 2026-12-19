import SwiftUI

/// Crisp 4-destination bottom navigation bar (`Focus · Rufi · My Health · Settings`)
/// with visible labels that fit cleanly across narrow iPhones and scale safely
/// with Dynamic Type and Large Content Viewer.
struct BottomTabBar: View {
    static let height: CGFloat = 56

    let selected: Tab
    let theme: Theme
    let choose: (Tab) -> Void

    var body: some View {
        HStack(spacing: 2) {
            ForEach(Tab.allCases) { tab in
                let isSelected = tab == selected
                Button {
                    choose(tab)
                } label: {
                    VStack(spacing: 3) {
                        Image(systemName: tab.symbol(selected: isSelected))
                            .font(.system(size: 19, weight: isSelected ? .semibold : .regular))
                            .symbolRenderingMode(.monochrome)
                        Text(tab.title)
                            .font(.system(size: 11, weight: isSelected ? .semibold : .medium))
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                    .foregroundStyle(isSelected ? theme.ink : theme.muted)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 5)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .background {
                        if isSelected {
                            Capsule()
                                .fill(theme.tabPill)
                                .padding(.horizontal, 2)
                                .padding(.vertical, 2)
                        }
                    }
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
        .padding(.horizontal, 8)
        .padding(.top, 2)
        .frame(minHeight: Self.height)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .sensoryFeedback(.selection, trigger: selected)
    }
}

/// Slim floating `Ask Rufi…` pill bar shown just above the bottom tab bar on
/// Focus and My Health roots so conversation is always one tap away.
struct FloatingAskRufiBar: View {
    static let height: CGFloat = 44

    let theme: Theme
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: "bubble.left.and.bubble.right")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(theme.accent)
                Text("Ask Rufi…")
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(theme.muted)
                Spacer(minLength: 8)
                Image(systemName: "arrow.up.circle.fill")
                    .font(.system(size: 22))
                    .foregroundStyle(theme.accent.opacity(0.85))
            }
            .padding(.leading, 15)
            .padding(.trailing, 9)
            .frame(height: Self.height)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .capsule)
        .padding(.horizontal, 16)
        .accessibilityLabel("Ask Rufi")
        .accessibilityHint("Opens Rufi chat")
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

/// Progressive bottom blur + subtle canvas fade mirroring `TopBlurVeil` so
/// scrolling content softens gently behind the floating bar and dissolves
/// cleanly behind `BottomTabBar` down to the home indicator.
struct BottomBlurVeil: View {
    enum Mode {
        /// Progressive blur behind `BottomTabBar` (plus optional floating `Ask Rufi` bar).
        case tabBar(extraHeight: CGFloat = 0)
        /// Two-band progressive blur behind the floating chat composer (upper subtle band)
        /// and `BottomTabBar` (lower richer band when visible).
        case chat(withTabBar: Bool)
    }

    let pageColor: Color
    let indicator: CGFloat
    let mode: Mode

    var body: some View {
        switch mode {
        case let .tabBar(extraHeight):
            ZStack(alignment: .bottom) {
                Rectangle()
                    .fill(.thickMaterial)
                    .mask {
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: 0),
                                .init(color: .black.opacity(0.82), location: 0.28),
                                .init(color: .black, location: 0.48),
                                .init(color: .black, location: 1),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    }
                LinearGradient(
                    stops: [
                        .init(color: .clear, location: 0),
                        .init(color: pageColor.opacity(0.55), location: 0.26),
                        .init(color: pageColor.opacity(0.90), location: 0.52),
                        .init(color: pageColor.opacity(0.98), location: 0.84),
                        .init(color: pageColor, location: 1),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            }
            .frame(height: BottomTabBar.height + extraHeight + indicator + 28)
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)

        case let .chat(withTabBar):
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
}
