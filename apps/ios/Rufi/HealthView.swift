import SwiftUI

/// This iPhone › Apple Health: explicit per-pairing Connect Apple Health,
/// compact snapshot, Sync now (with Stop while running), calm status line,
/// and Read History Again.
struct HealthView: View {
    let health: HealthSync
    let person: String
    private let reader = HealthReader()
    @Environment(Theme.self) private var theme
    @Environment(\.scenePhase) private var scenePhase

    @State private var snapshot = HealthReader.Snapshot(
        heartRate: nil, restingHeartRate: nil, todaySteps: nil, lastNightSleepMinutes: nil)
    @State private var earliest: [String: Date] = [:]
    @State private var asked: Bool?
    @State private var asking = false
    @State private var readingAgain = false

    private var needsConnect: Bool {
        !health.connected || asked == false
    }

    var body: some View {
        Form {
            Group {
                if needsConnect {
                    Section {
                        Button("Connect Apple Health", systemImage: "heart") {
                            Task {
                                guard !asking else { return }
                                asking = true
                                defer { asking = false }
                                await reader.ask()
                                let granted = await reader.asked()
                                asked = granted
                                guard granted else { return }
                                health.connect()
                                await read()
                            }
                        }
                        .disabled(asking)
                    } footer: {
                        Text("Rufi reads your health data from Apple Health and keeps it on your Mac.")
                    }
                } else {
                    Section {
                        LabeledContent("Heart rate", value: heartRateWords)
                        LabeledContent("Resting heart rate", value: restingHeartRateWords)
                        LabeledContent("Today's steps", value: stepsWords)
                        LabeledContent("Last night's sleep", value: sleepWords)
                    } footer: {
                        Text(snapshotFooter)
                    }
                    Section {
                        if health.running {
                            HStack {
                                ProgressView()
                                Text(health.activeStatusText)
                                    .padding(.leading, 6)
                                Spacer()
                                Button("Stop", systemImage: "stop.fill") { Task { await health.stop() } }
                                    .labelStyle(.titleAndIcon)
                            }
                        } else {
                            Button("Sync now", systemImage: "arrow.triangle.2.circlepath") {
                                Task {
                                    await health.sync(trigger: .manual).value
                                    await read()
                                }
                            }
                        }
                    } footer: {
                        Text(health.statusText(person: person))
                    }
                    Section {
                        Button("Read History Again", systemImage: "clock.arrow.circlepath") { readingAgain = true }
                            .disabled(health.running)
                            .confirmationDialog("Read History Again?", isPresented: $readingAgain, titleVisibility: .hidden) {
                                Button("Read History Again") {
                                    Task {
                                        let task = await health.readAgain()
                                        await task.value
                                        await read()
                                    }
                                }
                            } message: {
                                Text("Rufi reads all the Apple Health history it can access and sends it to your Mac again.")
                            }
                    }
                }
            }
            .listRowBackground(theme.surface)
        }
        .themed(theme)
        .navigationTitle("Apple Health")
        .navigationBarTitleDisplayMode(.inline)
        .task { await refresh() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await refresh() }
            }
        }
    }

    private func refresh() async {
        asked = await reader.asked()
        await read()
    }

    private func read() async {
        guard !needsConnect else { return }
        snapshot = await reader.snapshot()
        if let fetched = await reader.earliestAuthorizedDates() {
            earliest = fetched
        } else {
            earliest = health.earliestAllowed
        }
    }

    private var heartRateWords: String {
        guard let latest = snapshot.heartRate else { return "–" }
        let value = latest.value.formatted(.number.precision(.fractionLength(0...1)))
        let when = Calendar.current.isDateInToday(latest.at)
            ? latest.at.formatted(date: .omitted, time: .shortened)
            : latest.at.formatted(.dateTime.day().month(.abbreviated).hour().minute())
        return "\(value) · \(when)"
    }

    private var restingHeartRateWords: String {
        guard let latest = snapshot.restingHeartRate else { return "–" }
        let value = latest.value.formatted(.number.precision(.fractionLength(0...1)))
        let when = Calendar.current.isDateInToday(latest.at)
            ? "today"
            : latest.at.formatted(.dateTime.day().month(.abbreviated))
        return "\(value) · \(when)"
    }

    private var stepsWords: String {
        guard let steps = snapshot.todaySteps else { return "–" }
        return Int(steps.rounded()).formatted()
    }

    private var sleepWords: String {
        guard let minutes = snapshot.lastNightSleepMinutes else { return "–" }
        let hours = minutes / 60
        let mins = minutes % 60
        return hours > 0 ? "\(hours)h \(mins)m" : "\(mins)m"
    }

    private var snapshotFooter: String {
        if snapshot.isEmpty && earliest.isEmpty {
            return "No data from Apple Health. To allow it: in the Health app, tap your picture, then Apps › Rufi."
        }
        guard !earliest.isEmpty else { return "From Apple Health." }
        let uniqueDates = Set(earliest.values.map { $0.formatted(.dateTime.day().month(.abbreviated).year()) })
        let note: String
        if uniqueDates.count == 1, let only = uniqueDates.first {
            note = "Apple Health limits some history to \(only) onward."
        } else if let latestCutoff = earliest.values.max() {
            note = "Apple Health limits some history (newest cutoff \(latestCutoff.formatted(.dateTime.day().month(.abbreviated).year())))."
        } else {
            return "From Apple Health."
        }
        return "From Apple Health. \(note) To allow more: in the Health app, tap your picture, then Apps › Rufi."
    }
}
