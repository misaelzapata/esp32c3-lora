package org.loraphone.app;

import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The native bridge speaks only the two-board LoRaPhone text protocol. */
final class RadioProtocol {
    private static final Pattern ECHO = Pattern.compile("LORAECHO ([1-9][0-9]{0,3}) 0\\n");
    private static final Pattern PING = Pattern.compile("LORAPING [0-9a-f]{16} 0\\n");
    private static final Pattern PULL = Pattern.compile("LORAPULL [0-9a-f]{8}\\n");
    static final long MAX_JS_ID = 9_007_199_254_740_991L;

    private RadioProtocol() {}

    static boolean accepts(int vendor, int product) {
        return vendor == 0x303a && product == 0x1001;
    }

    enum Access { CONNECT, ASK, DENY }

    static Access access(String op, boolean granted) {
        if (!"open".equals(op) && !"resume".equals(op)) return Access.DENY;
        if (granted) return Access.CONNECT;
        return "open".equals(op) ? Access.ASK : Access.DENY;
    }

    static byte[] encode(String line) {
        if (line == null || line.length() > 32) return null;
        Matcher echo = ECHO.matcher(line);
        if (line.equals("\n") || line.equals("LORA?\n") || line.equals("LORAINBOX?\n")
                || PING.matcher(line).matches() || PULL.matcher(line).matches()
                || (echo.matches() && Integer.parseInt(echo.group(1)) <= 1_200)) {
            return line.getBytes(StandardCharsets.US_ASCII);
        }
        return null;
    }

    /** One USB transfer can contain a fragment, a whole line or several replies.
     * Drop an entire corrupt or oversized line, including any otherwise valid suffix. */
    static final class Lines {
        private final StringBuilder partial = new StringBuilder();
        private boolean invalid;
        private boolean cr;

        void push(byte[] bytes, int count, Consumer<String> consumer) {
            for (int i = 0; i < count; i++) {
                int b = bytes[i] & 255;
                if (b == '\n') {
                    if (!invalid && partial.length() > 0) consumer.accept(partial.toString());
                    partial.setLength(0);
                    cr = invalid = false;
                } else if (cr) {
                    invalid = true;
                } else if (b == '\r') {
                    cr = true;
                } else if (b >= 32 && b <= 126 && partial.length() < 96) {
                    if (!invalid) partial.append((char) b);
                } else {
                    invalid = true;
                }
            }
        }
    }
}
