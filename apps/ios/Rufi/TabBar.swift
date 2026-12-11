import SwiftUI

/// Slim, borderless 4-icon bottom navigation bar (`Chat · Today · Browse · Profile`):
/// no text labels and no outer chrome box — only a soft capsule behind the active icon.
struct BottomTabBar: View {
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
                        .foregroundStyle(isSelected ? Color(.label) : Color(.secondaryLabel))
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
        .frame(height: 46)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .sensoryFeedback(.selection, trigger: selected)
    }
}
