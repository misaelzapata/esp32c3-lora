package org.loraphone.app;

import static org.junit.Assert.*;

import org.junit.Test;

public final class LocalSiteTest {
    private static final String ORIGIN = "https://appassets.androidplatform.net";

    @Test public void loadsOnlyTheAppShellAndTransportModules() {
        assertEquals("index.html", LocalSite.asset(LocalSite.HOME));
        assertEquals("index.html", LocalSite.asset(ORIGIN + "/index.html?side=B&usb=1"));
        for (String file : new String[]{"index.html", "app.js", "link.js", "setup.js", "room.js",
                "direct.js", "portable.js", "wire.js", "serial.js", "style.css", "mark.svg",
                "icon-192.png", "icon-512.png"}) {
            assertEquals(file, LocalSite.asset(ORIGIN + "/" + file));
            assertNotNull(LocalSite.mime(file));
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
