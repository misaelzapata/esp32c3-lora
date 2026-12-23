package org.loraphone.app;

import static org.junit.Assert.*;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.junit.Test;

public final class RadioProtocolTest {
    private static final String ENVELOPE = "a0f1".repeat(21);

    @Test public void privateCommandsAllowOnlyGatewayTraffic() {
        for (String cmd : List.of("ND?", "NDQ 0 " + ENVELOPE, "NDQ 2 " + ENVELOPE)) {
            String line = cmd + "\n";
            assertArrayEquals(line.getBytes(StandardCharsets.US_ASCII), RadioProtocol.encode(line));
            assertNull(RadioProtocol.encode(cmd));
            assertNull(RadioProtocol.encode(cmd + "\r\n"));
            assertNull(RadioProtocol.encode(cmd + " \n"));
            assertNull(RadioProtocol.encode(line + line));
        }
        for (String cmd : List.of("NDSET G", "NDSET F", "NDSET O 010401 " + ENVELOPE.substring(0, 64),
                "NDCFG " + ENVELOPE, "ND? 1", "NDQ 1 " + ENVELOPE,
                "NDQ 3 " + ENVELOPE, "NDQ 00 " + ENVELOPE, "NDQ 2  " + ENVELOPE,
                "NDQ 0 " + ENVELOPE + "f", "NDQ 2 " + ENVELOPE.substring(1),
                "NDQ 2 " + ENVELOPE.replace('a', 'A'), "NDR 0 " + ENVELOPE, "NDTIMEOUT")) {
            assertNull(RadioProtocol.encode(cmd + "\n"));
        }
    }

    @Test public void deviceRepliesSurviveSplitUsbReadsAndRejectUnknownFields() {
        List<String> expected = List.of("ND 1 gateway", "ND 1 forwarder", "ND 1 output", "ND 1 unconfigured",
                "NDR 0 " + ENVELOPE, "NDR 1 " + ENVELOPE, "NDR 2 " + ENVELOPE, "NDTIMEOUT", "ERR node");
        List<String> malformed = List.of("ND 1 gateway key", "ND 2 gateway", "ND?", "NDCFG",
                "NDQ 0 " + ENVELOPE, "NDR 3 " + ENVELOPE, "NDR 2 " + ENVELOPE.substring(1),
                "NDR 1 " + ENVELOPE.replace('a', 'A'), "ERR node secret", "NDTIMEOUT 2");
        byte[] source = (String.join("\n", malformed) + "\n" + String.join("\r\n", expected) + "\r\n")
                .getBytes(StandardCharsets.US_ASCII);
        for (int width : new int[]{1, 3, 32, 63, 64, 65, 90, 96, 128, source.length}) {
            RadioProtocol.Lines lines = new RadioProtocol.Lines();
            ArrayList<String> events = new ArrayList<>();
            for (int i = 0; i < source.length; i += width) {
                byte[] chunk = Arrays.copyOfRange(source, i, Math.min(source.length, i + width));
                lines.push(chunk, chunk.length, events::add);
            }
            assertEquals("width " + width, expected, events);
        }
    }

    @Test public void acceptsOnlyNativeUsbSerialJtag() {
        assertTrue(RadioProtocol.accepts(0x303a, 0x1001));
        assertFalse(RadioProtocol.accepts(0x303a, 0x1002));
        assertFalse(RadioProtocol.accepts(0x303b, 0x1001));
        assertFalse(RadioProtocol.accepts(0x10c4, 0xea60));
    }

    @Test public void resumeCanNeverShowAPermissionPrompt() {
        assertEquals(RadioProtocol.Access.ASK, RadioProtocol.access("open", false));
        assertEquals(RadioProtocol.Access.DENY, RadioProtocol.access("resume", false));
        assertEquals(RadioProtocol.Access.CONNECT, RadioProtocol.access("open", true));
        assertEquals(RadioProtocol.Access.CONNECT, RadioProtocol.access("resume", true));
        assertEquals(RadioProtocol.Access.DENY, RadioProtocol.access("unknown", true));
    }

    @Test public void acceptedCommandsKeepTheirExactWireBytes() {
        for (String input : new String[]{"\n", "LORA?\n", "LORAINBOX?\n", "LORAPULL 0123abcd\n", "LORAECHO 1 0\n", "LORAECHO 1200 0\n",
                "LORAPING 0123456789abcdef 0\n", "LORAPING 1122334455aabbcc 0\n"}) {
            assertArrayEquals(input.getBytes(StandardCharsets.US_ASCII), RadioProtocol.encode(input));
        }
    }

    @Test public void malformedOrUnrelatedCommandsNeverReachThePort() {
        for (String input : new String[]{null, "", "\r\n", "LORA?", "\n\n", "LORA?\r\n", "LORA?\nLORA?\n",
                "LORA?\n\u0000", "LORAECHO 0 0\n", "LORAECHO 1201 0\n", "LORAECHO -1 0\n",
                "LORAECHO 1 1\n", "LORAECHO 2\n", "LORAECHO 42 0\n\n", "LORAECHO  100 0\n",
                "LORAPING 0123456789abcde 0\n", "LORAPING 0123456789abcdef0 0\n",
                "LORAPING 1122334455aAbBcC 0\n", "LORAPING 0123456789abcdzz 0\n", "LORAPING 0123456789abcdñf 0\n",
                "LORAPING 0123456789abcdef 1\n", "LORAPING 0123456789abcdef 0\nLORA?\n",
                "LORAINBOX?\r\n", "LORAINBOX? 1\n", "LORAPULL 0123ABCD\n", "LORAPULL 0123abc\n",
                "LORAPULL 0123abcd0\n", "LORAPULL 0123abcd\n\n", "LORATX 10 1234567890abcdef 0\n", "ELRSTX 3\n", "VERSION?\n", "BOOT\n"}) {
            assertNull(input, RadioProtocol.encode(input));
        }
    }

    @Test public void arbitraryUsbBoundariesAndCrLfPreserveReplyOrder() {
        byte[] source = ("LORA 1 SF6 812500 2441400 8\r\nLORAREADY\nLORADATA 0123456789abcdef\r\n"
                + "LORAEND 2 2 2 0\nLORAINBOX 1\nLORABUF 0123abcd 0123456789abcdef\nLORANONE\n").getBytes(StandardCharsets.US_ASCII);
        List<String> expected = Arrays.asList("LORA 1 SF6 812500 2441400 8", "LORAREADY",
                "LORADATA 0123456789abcdef", "LORAEND 2 2 2 0", "LORAINBOX 1",
                "LORABUF 0123abcd 0123456789abcdef", "LORANONE");
        for (int width = 1; width <= source.length; width++) {
            RadioProtocol.Lines lines = new RadioProtocol.Lines();
            ArrayList<String> events = new ArrayList<>();
            for (int i = 0; i < source.length; i += width) {
                byte[] chunk = Arrays.copyOfRange(source, i, i + width);
                lines.push(chunk, Math.min(width, source.length - i), events::add);
            }
            assertEquals("width " + width, expected, events);
        }
    }

    @Test public void corruptOrLongLinesAreIgnoredUntilTheNextLf() {
        RadioProtocol.Lines lines = new RadioProtocol.Lines();
        ArrayList<String> events = new ArrayList<>();
        byte[] data = ("\r\n\n\u0000bad\nBAD\rTAIL\n" + "z".repeat(97) + "LORAREADY\n"
                + "LORAREADY\r\nLORADATA 00").getBytes(StandardCharsets.US_ASCII);
        lines.push(data, data.length, events::add);
        assertEquals(List.of("LORAREADY"), events);
        lines.push(new byte[]{(byte) 0xff, 10, 'O', 'K', 10}, 5, events::add);
        assertEquals(List.of("LORAREADY", "OK"), events);
    }
}
