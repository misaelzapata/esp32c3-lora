import Foundation
import WebKit

enum LocalSite {
    // A stable document base for IndexedDB and Web Crypto. There is no HTTP server.
    static let host = "loraphone.invalid"
    static let home = URL(string: "https://loraphone.invalid/index.html?usb=1")!
    static let devices = URL(string: "https://loraphone.invalid/devices.html")!
    static let resources = ["/index.html": "LoRaPhone", "/devices.html": "Devices"]

    static func allows(_ url: URL?) -> Bool {
        guard let url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.percentEncodedHost == host, parts.port == nil,
              parts.user == nil, parts.password == nil, parts.fragment == nil,
              resources[parts.percentEncodedPath] != nil else { return false }
        if parts.percentEncodedPath == "/devices.html" { return parts.percentEncodedQuery == nil }
        let query = parts.queryItems ?? []
        guard Set(query.map(\.name)).count == query.count else { return false }
        return query.allSatisfy {
            switch ($0.name, $0.value) {
            case ("side", "A"), ("side", "B"), ("usb", "1"), ("demo", "1"): return true
            default: return false
            }
        }
    }

    static func trusted(main: Bool, scheme: String, domain: String, port: Int, url: URL?) -> Bool {
        main && scheme == "https" && domain == host && (port == 0 || port == 443) && allows(url)
    }
}

final class NativeBridge: NSObject, WKScriptMessageHandler {
    static let name = "LoRaNative"
    weak var web: WKWebView?
    private let radio: RadioPort
    var active = false

    init(radio: RadioPort) {
        self.radio = radio
        super.init()
        radio.event = { [weak self] event in
            switch event {
            case .line(let line): self?.emit(["line": line])
            case .disconnected: self?.emit(["disconnected": true])
            }
        }
    }

    func reset() {
        active = false
        radio.close()
    }

    private func emit(_ value: [String: Any]) {
        guard active, let web, LocalSite.allows(web.url) else { return }
        web.callAsyncJavaScript("window.loraNativeEvent?.(payload)", arguments: ["payload": value],
                                in: nil, in: .page, completionHandler: nil)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard active, message.name == Self.name, let web, message.webView === web,
              LocalSite.trusted(main: message.frameInfo.isMainFrame, scheme: origin.protocol, domain: origin.host,
                                port: origin.port, url: web.url),
              let request = Request(message.body) else { return }
        var failure: RadioFailure?
        do {
            switch request.operation {
            case .open, .resume: try radio.open()
            case .write(let frame): try radio.write(frame)
            case .close: radio.close()
            case .invalid: throw RadioFailure.invalid
            }
        } catch {
            failure = (error as? RadioFailure) ?? .lost
        }
        if let failure {
            emit(["id": request.id, "ok": false, "error": failure.rawValue])
            if failure == .lost { emit(["disconnected": true]) }
        } else {
            emit(["id": request.id, "ok": true])
        }
    }
}
