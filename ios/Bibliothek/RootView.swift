import SwiftUI

struct RootView: View {
    @EnvironmentObject private var server: ServerConfig
    @State private var showSettings = false
    @State private var isDark = false
    @State private var offline = false
    @State private var reloadToken = UUID()

    var body: some View {
        Group {
            if let url = server.appURL {
                ZStack(alignment: .topTrailing) {
                    WebContainer(
                        url: url,
                        reloadToken: reloadToken,
                        onThemeChange: { dark in isDark = dark },
                        onOfflineChange: { value in offline = value }
                    )
                    if offline {
                        OfflineView(
                            onRetry: {
                                offline = false
                                reloadToken = UUID()
                            },
                            onSettings: { showSettings = true }
                        )
                    }
                    // Versteckte Ecke oben rechts: langes Drücken öffnet die Server-Einstellungen.
                    Color.clear
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                        .onLongPressGesture(minimumDuration: 1.0) { showSettings = true }
                        .accessibilityElement()
                        .accessibilityLabel("Server-Einstellungen")
                        .accessibilityAddTraits(.isButton)
                        .accessibilityAction { showSettings = true }
                }
            } else {
                SetupView()
            }
        }
        .background(Color("LaunchBackground").ignoresSafeArea())
        .preferredColorScheme(isDark ? .dark : .light)
        .sheet(isPresented: $showSettings) {
            ServerSettingsView()
                .environmentObject(server)
        }
    }
}

struct SetupView: View {
    @EnvironmentObject private var server: ServerConfig
    @State private var input = ""
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("BIBLIOTHEK")
                .font(.system(size: 40, weight: .black))
            Text("Server-Adresse eingeben, z. B. https://bibliothek.example.de")
                .foregroundStyle(.secondary)
            TextField("https://…", text: $input)
                .textFieldStyle(.roundedBorder)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            if let message = error {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            Button("Verbinden") {
                if server.save(input) {
                    error = nil
                } else {
                    error = "Bitte eine gültige https-Adresse eingeben."
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(input.trimmingCharacters(in: .whitespaces).isEmpty)
            Spacer()
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct OfflineView: View {
    let onRetry: () -> Void
    let onSettings: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Text("Keine Verbindung")
                .font(.system(size: 28, weight: .black))
            Text("Der Server ist gerade nicht erreichbar.")
                .multilineTextAlignment(.center)
                .foregroundStyle(.secondary)
            Button("Erneut versuchen", action: onRetry)
                .buttonStyle(.borderedProminent)
            Button("Server ändern", action: onSettings)
                .buttonStyle(.bordered)
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color("LaunchBackground"))
    }
}

struct ServerSettingsView: View {
    @EnvironmentObject private var server: ServerConfig
    @Environment(\.dismiss) private var dismiss
    @State private var input = ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://bibliothek.example.de", text: $input)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    if let message = error {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                } header: {
                    Text("Server-Adresse")
                } footer: {
                    Text("Nur https. Die Adresse ohne /app eingeben.")
                }
                Section {
                    Button("Speichern") {
                        if server.save(input) {
                            dismiss()
                        } else {
                            error = "Bitte eine gültige https-Adresse eingeben."
                        }
                    }
                    Button("Verbindung zurücksetzen", role: .destructive) {
                        server.clear()
                        dismiss()
                    }
                }
            }
            .navigationTitle("Einstellungen")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Schließen") { dismiss() }
                }
            }
        }
        .onAppear {
            input = server.baseURL ?? ""
        }
    }
}
