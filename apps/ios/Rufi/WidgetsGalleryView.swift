import SwiftUI
import WidgetKit

struct WidgetsGalleryView: View {
    let shell: Shell
    @State private var filter: WidgetVisualStyle?
    @State private var ui = WidgetUIStateSnapshot()
    @State private var snapshot: RufiWidgetSnapshot?
    @State private var saveFailed = false

    private var owner: String { shell.pairing.widgetScope }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 24) {
                VStack(alignment: .leading, spacing: 12) {
                    Picker("Show styles", selection: $filter) {
                        Text("All").tag(nil as WidgetVisualStyle?)
                        ForEach(WidgetVisualStyle.allCases, id: \.self) { Text($0.title).tag(Optional($0)) }
                    }
                    .pickerStyle(.segmented)
                    HStack {
                        Text("Default style")
                        Spacer()
                        Picker("Default style", selection: Binding(get: { ui.defaultStyle ?? .visual }, set: save)) {
                            ForEach(WidgetVisualStyle.allCases, id: \.self) { Text($0.title).tag($0) }
                        }
                        .labelsHidden().pickerStyle(.segmented).frame(maxWidth: 185)
                        .disabled(snapshot == nil)
                    }
                    if saveFailed { Text("Can’t save style").font(.footnote) }
                    Text("Long-press your Home Screen → + → Rufi, or long-press any widget → Edit Widget to switch style.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if let snapshot, snapshot.midnight > shell.clock {
                    let data = snapshot.providers(at: shell.clock)
                    let readings = hasReadings(snapshot)
                    if !readings { emptyNote }
                    let kinds = RufiWidgetKind.allCases.filter { kind in
                        switch kind {
                        case .morning: readings || snapshot.doses != nil || snapshot.comingUp?["hasNext"] == .bool(true)
                        case .doses: snapshot.doses != nil
                        case .signals, .sleep: readings
                        }
                    }
                    ForEach(kinds, id: \.self) { kind in
                        GallerySection(kind: kind, filter: filter, data: data, ui: ui)
                    }
                } else {
                    emptyNote
                }
            }
            .padding()
        }
        .background(shell.theme.canvas)
        .navigationTitle("Widgets")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { refresh() }
        .onChange(of: shell.savedAt) { refresh() }
        .onChange(of: shell.clock) { refresh() }
    }

    private var emptyNote: some View {
        Text("Connect or sync Health data to preview your live widgets")
            .font(.subheadline).foregroundStyle(.secondary)
    }

    private func hasReadings(_ snapshot: RufiWidgetSnapshot) -> Bool {
        ["stepsWeek", "sleepWeek", "restingHrWeek", "hrvWeek"].contains { key in
            guard case .array(let values) = snapshot.signals?[key] else { return false }
            return values.contains { $0.doubleValue != nil }
        }
    }

    private func refresh() {
        let current = shell.widgets?.current()
        snapshot = current?.ownerScope == owner ? current : nil
        ui = shell.widgets?.uiState(for: owner) ?? .init()
    }

    private func save(_ style: WidgetVisualStyle) {
        guard let widgets = shell.widgets else { return }
        do {
            try widgets.setDefaultStyle(style, owner: owner)
            ui.defaultStyle = style
            saveFailed = false
        } catch {
            saveFailed = true
        }
    }
}

private struct GallerySection: View {
    let kind: RufiWidgetKind
    let filter: WidgetVisualStyle?
    let data: [String: WidgetValue]
    let ui: WidgetUIStateSnapshot
    @State private var family = WidgetFamily.systemMedium

    var body: some View {
        VStack(spacing: 12) {
            ViewThatFits(in: .horizontal) {
                HStack { title.fixedSize(); Spacer(); sizes.fixedSize() }
                VStack { title; sizes }
            }
            ForEach(WidgetVisualStyle.allCases.filter { filter == nil || filter == $0 }, id: \.self) { style in
                if let id = kind.design(family, style: style), let spec = WidgetSpecLibrary.specs[id] {
                    VStack(spacing: 6) {
                        WidgetPreview(spec: spec, family: family, data: data, localState: ui.state(for: spec))
                        if filter == nil { Text(style.title).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
        }
    }

    private var title: some View { Text(kind.title).font(.headline) }

    private var sizes: some View {
        Picker("Size", selection: $family) {
            if kind.families.contains(.systemSmall) { Text("Small").tag(WidgetFamily.systemSmall) }
            Text("Medium").tag(WidgetFamily.systemMedium)
            if kind.families.contains(.systemLarge) { Text("Large").tag(WidgetFamily.systemLarge) }
        }
        .labelsHidden().pickerStyle(.segmented)
    }
}

struct WidgetPreview: View {
    let spec: WidgetSpec
    let family: WidgetFamily
    let data: [String: WidgetValue]
    var localState: [String: String]?

    var body: some View {
        let width: CGFloat = family == .systemSmall ? 158 : 338
        let height: CGFloat = family == .systemLarge ? 354 : 158
        GeometryReader { geometry in
            let scale = min(1, geometry.size.width / width)
            RufiWidgetView(spec: spec, providers: data.merging(family.rufiFlags) { _, flag in flag },
                           localState: localState ?? spec.defaultLocalState ?? [:], mode: .inApp(focus: false) { _ in },
                           contentMargin: family.rufiMargin)
                .frame(width: width, height: height)
                .clipShape(.rect(cornerRadius: 23, style: .continuous))
                .scaleEffect(scale)
                .position(x: geometry.size.width / 2, y: height / 2)
                .allowsHitTesting(false)
                .accessibilityElement(children: .combine)
        }
        .frame(height: height)
    }
}
