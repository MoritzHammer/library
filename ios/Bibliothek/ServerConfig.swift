import Foundation

/// Speichert die Server-Adresse (nur https) in den UserDefaults der App.
final class ServerConfig: ObservableObject {
    private static let storageKey = "serverBaseURL"

    @Published private(set) var baseURL: String?

    init() {
        let stored = UserDefaults.standard.string(forKey: ServerConfig.storageKey)
        baseURL = stored.flatMap { ServerConfig.normalize($0) }
    }

    /// Einstiegspunkt der Web-App, Authelia-Cookies liegen im Standard-Datenspeicher des WebViews.
    var appURL: URL? {
        guard let base = baseURL else { return nil }
        return URL(string: base + "/app")
    }

    /// Gültige Eingabe: https mit Host. Abfrage und Fragment werden verworfen, ein Pfad "/app" entfernt.
    static func normalize(_ input: String) -> String? {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard var components = URLComponents(string: trimmed),
              components.scheme?.lowercased() == "https",
              let host = components.host, !host.isEmpty else {
            return nil
        }
        components.scheme = "https"
        components.query = nil
        components.fragment = nil
        var path = components.path
        while path.hasSuffix("/") { path.removeLast() }
        if path.hasSuffix("/app") { path.removeLast(4) }
        components.path = path
        return components.string
    }

    @discardableResult
    func save(_ input: String) -> Bool {
        guard let normalized = ServerConfig.normalize(input) else { return false }
        UserDefaults.standard.set(normalized, forKey: ServerConfig.storageKey)
        baseURL = normalized
        return true
    }

    /// Wird in der iOS-Einstellungen-App "Server-Adresse zurücksetzen" aktiviert, landet die App wieder in der Einrichtung.
    func applyResetRequestIfNeeded() {
        let defaults = UserDefaults.standard
        guard defaults.bool(forKey: "resetServer") else { return }
        defaults.set(false, forKey: "resetServer")
        clear()
    }

    func clear() {
        UserDefaults.standard.removeObject(forKey: ServerConfig.storageKey)
        baseURL = nil
    }
}
