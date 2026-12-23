package org.loraphone.app;

import java.net.URI;

/** No network, file or content URLs can supply a page or script to the USB-enabled view. */
final class LocalSite {
    private static final String HOST = "appassets.androidplatform.net";
    static final String HOME = "https://" + HOST + "/index.html?usb=1";
    static final String CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            + "img-src 'self'; frame-src 'none'; form-action 'none'; connect-src 'none'; base-uri 'none'";

    private LocalSite() {}

    static String asset(String address) {
        try {
            URI uri = URI.create(address);
            if (!"https".equals(uri.getScheme()) || !HOST.equals(uri.getRawAuthority())) return null;
            String path = uri.getRawPath();
            if (path == null || !path.startsWith("/")) return null;
            String name = path.substring(1);
            return mime(name) == null ? null : name;
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    static String mime(String name) {
        return switch (name) {
            case "index.html" -> "text/html";
            case "app.js", "link.js", "room.js", "setup.js", "portable.js",
                    "direct.js", "serial.js", "wire.js" -> "text/javascript";
            case "style.css" -> "text/css";
            case "mark.svg" -> "image/svg+xml";
            case "icon-192.png", "icon-512.png" -> "image/png";
            default -> null;
        };
    }
}
