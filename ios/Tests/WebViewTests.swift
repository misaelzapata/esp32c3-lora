#if targetEnvironment(simulator)
import XCTest
import WebKit
@testable import LoRaPhone

/// Synthetic receiver retains its frames while the phone sleeps.
private final class TestPort: RadioPort {
    var event: ((RadioEvent) -> Void)?
    var opens = 0
    var connected = false
    var frames: [String] = []
    private var token = 0

    func open() throws {
        guard !connected else { throw RadioFailure.busy }
        opens += 1
        connected = true
    }
    func close() {
        token += 1
        connected = false
    }
    func write(_ bytes: [UInt8]) throws {
        guard connected else { throw RadioFailure.lost }
        let cmd = String(decoding: bytes.dropFirst(4).dropLast(), as: UTF8.self)
        var replies: [String] = []
        switch cmd {
        case "": break
        case "LORA?": replies.append("LORA 1 SF6 812500 2441400 8")
        case "LORAINBOX?": replies.append("LORAINBOX 1")
        default:
            let fields = cmd.split(separator: " ")
            if fields.first == "LORAPULL", let cursor = Int(fields[1], radix: 16) {
                if cursor < frames.count {
                    replies.append("LORABUF " + String(format: "%08x", cursor + 1) + " " + frames[cursor])
                } else { replies.append("LORANONE") }
            } else if fields.first == "LORAPING" {
                let frame = String(fields[1])
                frames.append(frame)
                replies = ["TXFIXEND 32 cycles 532484 for 13312", "LORAREADY", "LORADATA " + frame, "LORAEND 8 2 2 0"]
            } else { throw RadioFailure.invalid }
        }
        let active = token
        DispatchQueue.main.asyncAfter(deadline: .now() + (replies.first == "LORANONE" ? 0.1 : 0.005)) {
            guard active == self.token else { return }
            for reply in replies { self.event?(.line(reply)) }
        }
    }
}

final class WebViewTests: XCTestCase {
    @MainActor
    private func waitFor(_ web: WKWebView, _ expression: String, timeout: Double = 9) async throws {
        let limit = Date().addingTimeInterval(timeout)
        repeat {
            if let result = try? await web.evaluateJavaScript("!!(" + expression + ")") as? Bool, result { return }
            try await Task.sleep(nanoseconds: 125_000_000)
        } while Date() < limit
        let info = try? await web.evaluateJavaScript("[location.origin, isSecureContext, !!crypto.subtle, !!document.getElementById('draft'), document.getElementById('status')?.innerText || '-'].join(' ')")
        XCTFail("Condition failed: \(expression). WebView hidden: \(web.isHidden), state: \(info ?? "missing")")
        throw RadioFailure.unavailable
    }

    @MainActor
    func testWebViewRejectsOtherDocumentsAndUnknownCommands() async throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let port = TestPort()
        let phone = PhoneController(radio: port, store: .nonPersistent())
        window.rootViewController = phone
        window.isHidden = false
        defer { window.isHidden = true; window.rootViewController = nil }
        let web = phone.web
        try await waitFor(web, "document.querySelector('#start-room')?.hidden === false")
        _ = try await web.evaluateJavaScript("""
            window.testEvents = [];
            window.loraNativeEvent = item => window.testEvents.push(item);
            window.webkit.messageHandlers.LoRaNative.postMessage(JSON.stringify({id:1,op:'unknown'}));
            window.webkit.messageHandlers.LoRaNative.postMessage(JSON.stringify({id:2,op:'open',extra:true}));
            window.webkit.messageHandlers.LoRaNative.postMessage(JSON.stringify({id:3,op:'write',line:'LORA?'}));
            true;
            """)
        try await waitFor(web, "testEvents.length===3 && testEvents.every((e,i)=>e.id===i+1 && e.ok===false)")
        XCTAssertEqual(port.opens, 0)
        // The document body is local even for this test. It must not replace the bundled page.
        web.loadHTMLString("<p>Outside the app</p>", baseURL: URL(string: "https://other.invalid/")!)
        try await Task.sleep(nanoseconds: 300_000_000)
        try await waitFor(web, "location.host === 'loraphone.invalid' && testEvents.length===3")
        XCTAssertFalse(port.connected)
    }

    @MainActor
    func testOfflineRoomAndNativeClient() async throws {
        guard #available(iOS 17.0, *) else { throw XCTSkip("Use an isolated persistent test store on iOS 17+.") }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        let store = WKWebsiteDataStore(forIdentifier: UUID())
        let port = TestPort()
        let phone = PhoneController(radio: port, store: store)
        window.rootViewController = phone
        window.isHidden = false
        defer { window.isHidden = true; window.rootViewController = nil }
        let web = phone.web
        try await waitFor(web, "document.querySelector('#start-room')?.hidden === false")
        try await waitFor(web, "window.isSecureContext && crypto.subtle && window.indexedDB")
        try await waitFor(web, "!document.querySelector('.prepare') && document.querySelector('#install').hidden")
        _ = try await web.evaluateJavaScript("document.getElementById('start-room').click();document.getElementById('generate').click()")
        try await waitFor(web, "document.getElementById('new-code').value.length > 44")
        _ = try await web.evaluateJavaScript("document.getElementById('accept-code').click()")
        try await waitFor(web, "document.querySelector('#empty .connect-direct').hidden === false")
        try await waitFor(web, "document.getElementById('new-code').value === '' && !JSON.stringify(localStorage).includes('LP1.')")
        _ = try await web.evaluateJavaScript("document.querySelector('#empty .connect-direct').click()")
        try await waitFor(web, "document.getElementById('status').textContent.includes('Escuchando')")
        XCTAssertEqual(port.opens, 1)
        _ = try await web.evaluateJavaScript("const d=document.getElementById('draft');d.value='¡Hola desde el iPhone!';d.dispatchEvent(new Event('input'));document.getElementById('submit').click()")
        try await waitFor(web, "document.querySelector('.message.mine.sent')", timeout: 15)
        XCTAssertGreaterThan(port.frames.count, 8)
        phone.setBackground(true)
        try await waitFor(web, "!document.getElementById('usb-control').disabled && document.getElementById('usb-control').textContent==='Reconectar'")
        XCTAssertFalse(port.connected)
        phone.setBackground(false)
        phone.setBackground(false)
        try await waitFor(web, "document.getElementById('status').textContent.includes('Escuchando')")
        XCTAssertEqual(port.opens, 2)
        phone.loadPage(URL(string: "https://loraphone.invalid/index.html?usb=1&side=B")!)
        try await waitFor(web, "document.querySelector('.message.delivered:not(.mine) .copy')?.textContent === '¡Hola desde el iPhone!'")
        XCTAssertEqual(port.opens, 3)
        try await waitFor(web, "document.querySelectorAll('.message').length === 1")
        _ = try await web.evaluateJavaScript("document.getElementById('usb-control').click()")
        try await waitFor(web, "document.getElementById('usb-control').textContent==='Reconectar'")
        phone.setBackground(true)
        phone.setBackground(false)
        try await Task.sleep(nanoseconds: 450_000_000)
        XCTAssertEqual(port.opens, 3)
        XCTAssertFalse(port.connected)
    }
}
#endif
