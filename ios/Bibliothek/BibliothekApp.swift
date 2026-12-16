import SwiftUI

@main
struct BibliothekApp: App {
    @StateObject private var server = ServerConfig()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(server)
        }
    }
}
