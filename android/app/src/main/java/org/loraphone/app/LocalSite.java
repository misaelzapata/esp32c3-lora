package org.loraphone.app;

import java.net.URI;
import java.util.HashSet;
import java.util.Set;

/** No network, file or content URLs can supply a page or script to the USB-enabled view. */
final class LocalSite {
    private static final String HOST = "appassets.androidplatform.net";
    static final String HOME = "https://" + HOST + "/index.html?usb=1";
    static final String CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            + "img-src 'self'; frame-src 'none'; form-action 'none'; connect-src 'none'; base-uri 'none'";

    private LocalSite() {}

    static boolean cameraOrigin(String origin, String page) {
        return (("https://" + HOST).equals(origin) || ("https://" + HOST + "/").equals(origin))
                && page != null && "index.html".equals(asset(page));
    }

    static boolean page(String name) {
        return "index.html".equals(name) || "devices.html".equals(name);
    }

    private static boolean chatQuery(String query) {
        Set<String> keys = new HashSet<>();
        for (String item : query.split("&", -1)) {
            if (!("usb=1".equals(item) || "demo=1".equals(item) ||
                    "side=A".equals(item) || "side=B".equals(item))) return false;
            if (!keys.add(item.substring(0, item.indexOf('=')))) return false;
        }
        return true;
    }

    static String asset(String address) {
        try {
            URI uri = URI.create(address);
            if (!"https".equals(uri.getScheme()) || !HOST.equals(uri.getRawAuthority())) return null;
            String path = uri.getRawPath();
            if (path == null || !path.startsWith("/") || uri.getRawFragment() != null) return null;
            String name = path.substring(1);
            String query = uri.getRawQuery();
            if (query != null && (!name.equals("index.html") || !chatQuery(query))) return null;
            return mime(name) == null ? null : name;
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    static String mime(String name) {
        return switch (name) {
            case "index.html", "devices.html" -> "text/html";
            case "app.js", "link.js", "room.js", "setup.js", "history.js", "qr.js", "portable.js",
                    "direct.js", "serial.js", "wire.js", "devices.js", "device-api.js",
                    "device-crypto.js" -> "text/javascript";
            case "style.css", "devices.css" -> "text/css";
            case "mark.svg" -> "image/svg+xml";
            case "icon-192.png", "icon-512.png" -> "image/png";
            default -> null;
        };
    }
}
