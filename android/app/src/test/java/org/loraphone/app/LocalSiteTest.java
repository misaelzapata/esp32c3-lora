package org.loraphone.app;

import static org.junit.Assert.*;

import org.junit.Test;

public final class LocalSiteTest {
    private static final String ORIGIN = "https://appassets.androidplatform.net";

    @Test public void loadsOnlyTheAppShellAndTransportModules() {
        assertEquals("index.html", LocalSite.asset(LocalSite.HOME));
        assertEquals("index.html", LocalSite.asset(ORIGIN + "/index.html?side=B&usb=1"));
        for (String file : new String[]{"index.html", "app.js", "link.js", "setup.js", "history.js", "room.js", "qr.js",
                "direct.js", "portable.js", "wire.js", "serial.js", "style.css", "mark.svg",
                "icon-192.png", "icon-512.png", "devices.html", "devices.css", "devices.js",
                "device-api.js", "device-crypto.js"}) {
            assertEquals(file, LocalSite.asset(ORIGIN + "/" + file));
            assertNotNull(LocalSite.mime(file));
        }
    }

    @Test public void cameraOnlyOnLocalChat() {
        assertTrue(LocalSite.cameraOrigin(ORIGIN, LocalSite.HOME));
        assertTrue(LocalSite.cameraOrigin(ORIGIN + "/", LocalSite.HOME));
        assertFalse(LocalSite.cameraOrigin(ORIGIN, null));
        assertFalse(LocalSite.cameraOrigin(ORIGIN, ORIGIN + "/devices.html"));
        assertFalse(LocalSite.cameraOrigin(ORIGIN + ":8443", LocalSite.HOME));
        assertFalse(LocalSite.cameraOrigin(ORIGIN, "https://example.org/index.html"));
        assertFalse(LocalSite.cameraOrigin("https://example.org", LocalSite.HOME));
    }

    @Test public void onlyBundledChatAndDevicesArePages() {
        assertTrue(LocalSite.page(LocalSite.asset(ORIGIN + "/devices.html")));
        assertTrue(LocalSite.page(LocalSite.asset(ORIGIN + "/index.html?side=A&demo=1")));
        for (String name : new String[]{"app.js", "device-api.js", "devices.js", "flash.html",
                "index.html?side=A&side=B", "index.html?token=x", "devices.html?token=x",
                "devices.html#hash", "devices.html?side=A", "%64evices.html", "devices.css?param=1"}) {
            assertFalse(name, LocalSite.page(LocalSite.asset(ORIGIN + "/" + name)));
        }
    }

    @Test public void rejectsOtherOriginsAndUnsupportedPaths() {
        for (String address : new String[]{"https://example.org/index.html", "https://appassets.androidplatform.net.evil/app.js",
                "https://appassets.androidplatform.net@example.org/index.html", "http://appassets.androidplatform.net/app.js",
                "file:///android_asset/index.html", "content://appassets.androidplatform.net/index.html", "about:blank",
                "javascript:alert(1)", ORIGIN + "/../index.html", ORIGIN + "/%2e%2e%2findex.html",
                ORIGIN + "//index.html", ORIGIN + ":8443/index.html", ORIGIN + "/flash.html", ORIGIN + "/flash-bundle.js",
                ORIGIN + "/firmware/esp.bin", ORIGIN + "/metadata.json", ORIGIN + "/sw.js", ORIGIN + "/api/status"}) {
            assertNull(address, LocalSite.asset(address));
        }
    }
}
