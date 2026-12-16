import SafariServices
import SwiftUI
import UIKit
import WebKit

/// Vollbild-WKWebView für die Web-App unter <Server>/app.
struct WebContainer: UIViewRepresentable {
    let url: URL
    let reloadToken: UUID
    let onThemeChange: (Bool) -> Void
    let onOfflineChange: (Bool) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.addUserScript(WKUserScript(
            source: Coordinator.themeScript,
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true
        ))
        controller.add(context.coordinator, name: "theme")

        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore.default()
        config.userContentController = controller
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = true
        web.isOpaque = false
        let paper = UIColor(red: 245.0 / 255.0, green: 242.0 / 255.0, blue: 236.0 / 255.0, alpha: 1)
        web.backgroundColor = paper
        web.scrollView.backgroundColor = paper

        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.pullToRefresh(_:)), for: .valueChanged)
        web.scrollView.refreshControl = refresh

        context.coordinator.webView = web
        context.coordinator.lastToken = reloadToken
        context.coordinator.loadedURL = url
        web.load(URLRequest(url: url))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if coordinator.lastToken != reloadToken || coordinator.loadedURL != url {
            coordinator.lastToken = reloadToken
            coordinator.loadedURL = url
            web.load(URLRequest(url: url))
        }
    }

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        uiView.configuration.userContentController.removeScriptMessageHandler(forName: "theme")
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate {
        var parent: WebContainer
        weak var webView: WKWebView?
        var loadedURL: URL?
        var lastToken: UUID?
        private var downloadTargets: [ObjectIdentifier: URL] = [:]

        /// Meldet Tag/Nacht der Web-App (body.is-night), damit die Statusleiste passt.
        static let themeScript = """
        (function () {
          var last = null;
          function post() {
            var dark = !!(document.body && document.body.classList.contains('is-night'));
            if (dark === last) return;
            last = dark;
            try { window.webkit.messageHandlers.theme.postMessage(dark ? 'dark' : 'light'); } catch (e) {}
          }
          if (document.body) {
            new MutationObserver(post).observe(document.body, { attributes: true, attributeFilter: ['class'] });
          }
          post();
        })();
        """

        private static let offlineCodes: Set<Int> = [
            NSURLErrorNotConnectedToInternet,
            NSURLErrorNetworkConnectionLost,
            NSURLErrorCannotConnectToHost,
            NSURLErrorCannotFindHost,
            NSURLErrorDNSLookupFailed,
            NSURLErrorTimedOut,
        ]

        init(parent: WebContainer) {
            self.parent = parent
        }

        // MARK: Theme-Meldungen aus dem Web

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "theme", let value = message.body as? String else { return }
            let dark = value == "dark"
            let callback = parent.onThemeChange
            DispatchQueue.main.async { callback(dark) }
        }

        // MARK: Navigation

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let target = navigationAction.request.url else {
                decisionHandler(.allow)
                return
            }
            // Angeklickte Links auf fremde Hosts öffnen wir im Safari-Sheet, die App bleibt stehen.
            if navigationAction.navigationType == .linkActivated && target.host != parent.url.host {
                decisionHandler(.cancel)
                openExternal(target)
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            var disposition = ""
            if let http = navigationResponse.response as? HTTPURLResponse {
                disposition = (http.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased()
            }
            if disposition.contains("attachment") || !navigationResponse.canShowMIMEType {
                decisionHandler(.download)
            } else {
                decisionHandler(.allow)
            }
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            // target="_blank" landet ebenfalls im Safari-Sheet statt in einem zweiten WebView.
            if let url = navigationAction.request.url {
                openExternal(url)
            }
            return nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.scrollView.refreshControl?.endRefreshing()
            let callback = parent.onOfflineChange
            DispatchQueue.main.async { callback(false) }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            handleFailure(error)
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            handleFailure(error)
        }

        private func handleFailure(_ error: Error) {
            webView?.scrollView.refreshControl?.endRefreshing()
            let nsError = error as NSError
            guard nsError.domain == NSURLErrorDomain, Coordinator.offlineCodes.contains(nsError.code) else { return }
            let callback = parent.onOfflineChange
            DispatchQueue.main.async { callback(true) }
        }

        // MARK: Medien (ISBN-Scanner)

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(origin.host == parent.url.host ? .grant : .deny)
        }

        // MARK: Downloads (EPUB/ZIP) und Teilen-Sheet

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
            let fileName = suggestedFilename.replacingOccurrences(of: "/", with: "_")
            let folder = FileManager.default.temporaryDirectory
                .appendingPathComponent("download-\(UUID().uuidString)", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            } catch {
                completionHandler(nil)
                return
            }
            let target = folder.appendingPathComponent(fileName.isEmpty ? "Download" : fileName)
            downloadTargets[ObjectIdentifier(download)] = target
            completionHandler(target)
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let file = downloadTargets.removeValue(forKey: ObjectIdentifier(download)) else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self = self, let anchor = self.webView else { return }
                let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                self.present(sheet, anchor: anchor)
            }
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            downloadTargets.removeValue(forKey: ObjectIdentifier(download))
        }

        // MARK: Pull-to-Refresh

        @objc func pullToRefresh(_ sender: UIRefreshControl) {
            webView?.reload()
        }

        // MARK: Hilfen für Präsentation

        private func openExternal(_ url: URL) {
            guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
                UIApplication.shared.open(url)
                return
            }
            let safari = SFSafariViewController(url: url)
            present(safari, anchor: webView)
        }

        private func present(_ controller: UIViewController, anchor: UIView?) {
            guard let top = topViewController() else { return }
            if let popover = controller.popoverPresentationController, let anchor = anchor {
                popover.sourceView = anchor
                popover.sourceRect = anchor.bounds
            }
            top.present(controller, animated: true)
        }

        private func topViewController() -> UIViewController? {
            let windows = UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }
            var top = windows.first(where: { $0.isKeyWindow })?.rootViewController
            while let presented = top?.presentedViewController {
                top = presented
            }
            return top
        }
    }
}
