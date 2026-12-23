package org.loraphone.app;

import static org.junit.Assert.*;

import java.util.HashSet;
import java.util.Set;
import org.junit.Test;
import org.loraphone.app.RadioProtocol.Failure;

public final class UsbBridgeProtocolTest {
    @Test public void successKeepsTheLoRaDroidReplyShape() {
        assertEquals("{\"id\":7,\"ok\":true}", RadioProtocol.reply(7, null));
        assertEquals("{\"id\":" + RadioProtocol.MAX_JS_ID + ",\"ok\":true}",
                RadioProtocol.reply(RadioProtocol.MAX_JS_ID, null));
    }

    @Test public void failuresCarryACodeAndFixedText() {
        assertEquals("{\"id\":3,\"ok\":false,\"code\":\"usb_write_timeout\","
                + "\"error\":\"La C3 no aceptó el mensaje a tiempo.\"}",
                RadioProtocol.reply(3, Failure.WRITE_TIMEOUT));
        assertEquals("{\"disconnected\":true,\"code\":\"usb_detached\",\"error\":\"Se desconectó la C3.\"}",
                RadioProtocol.disconnected(Failure.DETACHED));
    }

    @Test public void codesAreUniqueStableAndFreeOfDeviceData() {
        Set<String> codes = new HashSet<>();
        for (Failure failure : Failure.values()) {
            assertTrue(failure.code, failure.code.matches("usb_[a-z]+(?:_[a-z]+)*"));
            assertTrue(failure.code, codes.add(failure.code));
            assertFalse(failure.message, failure.message.isBlank());
            // No paths, IDs or hex: the text must not identify a device or a person.
            assertFalse(failure.message, failure.message.matches(".*(?:/|0x|\\d{2,}|[\"\\\\]).*"));
        }
    }

    @Test public void quoteEscapesJsonAndScriptLineTerminators() {
        assertEquals("\"a\\\"b\\\\c\"", RadioProtocol.quote("a\"b\\c"));
        assertEquals("\"\\u000a\\u0000\\u2028\\u2029\"", RadioProtocol.quote("\n\u0000\u2028\u2029"));
        assertEquals("\"ñá LORA 1\"", RadioProtocol.quote("ñá LORA 1"));
    }
}
