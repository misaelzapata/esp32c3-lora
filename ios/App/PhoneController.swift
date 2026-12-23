import UIKit
import WebKit

final class PhoneController: UIViewController, WKNavigationDelegate {
    let web: WKWebView
    private let bridge: NativeBridge
    private var loading: URL?
    private var document: String?
    private let cover = UIView()

    init(radio: RadioPort = MIDIRadio(), store: WKWebsiteDataStore = .default()) {
        bridge = NativeBridge(radio: radio)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = store
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(bridge, name: NativeBridge.name)
        web = WKWebView(frame: .zero, configuration: config)
        super.init(nibName: nil, bundle: nil)
        bridge.web = web
        web.navigationDelegate = self
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 237/255, green: 243/255, blue: 237/255, alpha: 1)
        web.frame = view.bounds
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.allowsLinkPreview = false
        view.addSubview(web)
        cover.frame = view.bounds
        cover.autoresizingMask = web.autoresizingMask
        cover.backgroundColor = view.backgroundColor
        cover.isHidden = true
        view.addSubview(cover)

        guard let file = Bundle.main.url(forResource: "LoRaPhone", withExtension: "html"),
              let html = try? String(contentsOf: file, encoding: .utf8) else { showFailure(); return }
        document = html
        // The document also has a script hash and an allowlist CSP. Deny network subresources at WebKit level.
        let rules = #"[{"trigger":{"url-filter":"^https?://","resource-type":["image","style-sheet","script","font","media","raw","svg-document","popup","ping","websocket","other"]},"action":{"type":"block"}}]"#
        WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "LoRaPhone.Local.1",
                                                                encodedContentRuleList: rules) { [weak self] list, _ in
            guard let self else { return }
            guard let list else { self.showFailure(); return }
            self.web.configuration.userContentController.add(list)
            self.loadPage()
        }
    }

    func loadPage(_ url: URL = LocalSite.home) {
        guard let document, LocalSite.allows(url) else { return }
        bridge.reset()
        loading = url
        web.loadHTMLString(document, baseURL: url)
    }

    func setPrivate(_ enabled: Bool) { cover.isHidden = !enabled }

    func setBackground(_ hidden: Bool) {
        guard bridge.active else { return }
        let name = hidden ? "loraphone-suspend" : "loraphone-resume"
        web.callAsyncJavaScript("window.dispatchEvent(new Event(name))", arguments: ["name": name],
                                in: nil, in: .page, completionHandler: nil)
    }

    private func showFailure() {
        bridge.reset()
        let label = UILabel(frame: view.bounds.insetBy(dx: 28, dy: 60))
        label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        label.numberOfLines = 0
        label.textAlignment = .center
        label.text = "No se pudo abrir la copia local de LoRaPhone. Cerrá y volvé a abrir la app."
        web.isHidden = true
        view.insertSubview(label, belowSubview: cover)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard action.targetFrame?.isMainFrame == true,
              let url = action.request.url, LocalSite.allows(url), action.request.httpMethod == "GET" else {
            decisionHandler(.cancel)
            return
        }
        if action.navigationType == .other && url == loading {
            loading = nil
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            // An internal demo link loads the same bundled document with a different query.
            if action.navigationType == .linkActivated, action.sourceFrame.isMainFrame, bridge.active {
                loadPage(url)
            }
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        bridge.active = LocalSite.allows(webView.url)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadPage()
    }

    deinit {
        bridge.reset()
        web.configuration.userContentController.removeScriptMessageHandler(forName: NativeBridge.name)
    }
}
