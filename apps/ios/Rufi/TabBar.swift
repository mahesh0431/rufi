import SwiftUI

/// Slim, borderless 4-icon bottom navigation bar (`Chat · Today · Browse · Profile`):
/// no text labels and no outer chrome box — only a soft capsule behind the active icon.
struct BottomTabBar: View {
    static let height: CGFloat = 46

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
                    Image(systemName: tab.symbol(selected: isSelected))
                        .font(.system(size: 20, weight: isSelected ? .semibold : .regular))
                        .symbolRenderingMode(.monochrome)
                        .foregroundStyle(isSelected ? theme.ink : theme.muted)
                        .frame(width: 58, height: 36)
                        .background {
                            if isSelected {
                                Capsule().fill(theme.tabPill)
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 44)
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
        .padding(.top, 2)
        .frame(height: Self.height)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .sensoryFeedback(.selection, trigger: selected)
    }
}

/// Progressive bottom blur + subtle canvas fade mirroring `TopBlurVeil` so
/// scrolling content softens gently behind the floating chat composer and
/// dissolves cleanly behind the 4-icon `BottomTabBar` down to the home indicator.
struct BottomBlurVeil: View {
    enum Mode {
        /// Progressive blur behind `BottomTabBar` on Today, Browse, Profile, and pushed screens.
        case tabBar
        /// Two-band progressive blur behind the floating chat composer (upper subtle band)
        /// and `BottomTabBar` (lower richer band when visible).
        case chat(withTabBar: Bool)
    }

    let pageColor: Color
    let indicator: CGFloat
    let mode: Mode

    var body: some View {
        switch mode {
        case .tabBar:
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
            .frame(height: BottomTabBar.height + indicator + 28)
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

                // Gentle page-colour fade keeping the bottom icons crisp with no hard edge.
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
