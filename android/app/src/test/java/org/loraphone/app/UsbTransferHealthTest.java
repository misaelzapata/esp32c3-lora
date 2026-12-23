package org.loraphone.app;

import static org.junit.Assert.*;

import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import org.junit.Test;
import org.loraphone.app.CdcPort.Health;
import org.loraphone.app.CdcPort.Transfer;

public final class UsbTransferHealthTest {
    private static final int WAIT = CdcPort.READ_TIMEOUT_MS;
    private static final BooleanSupplier ALIVE = () -> true;
    private static final BooleanSupplier GONE = () -> false;

    private static BooleanSupplier forbidden() {
        return () -> { throw new AssertionError("no probe expected"); };
    }

    @Test public void dataAndEmptyReadsNeverProbe() {
        Health health = new Health();
        assertEquals(Transfer.DATA, health.after(12, 1, WAIT, forbidden()));
        assertEquals(Transfer.IDLE, health.after(0, 0, WAIT, forbidden()));
    }

    @Test public void aFullWaitIsAnIdleTimeoutNotADisconnect() {
        Health health = new Health();
        for (long elapsed : new long[]{WAIT - Health.EARLY_MARGIN_MS, WAIT, WAIT + 40}) {
            assertEquals(Transfer.IDLE, health.after(-1, elapsed, WAIT, forbidden()));
        }
    }

    @Test public void anEarlyFailureWithASilentDeviceIsLost() {
        AtomicInteger probes = new AtomicInteger();
        Transfer result = new Health().after(-1, 0, WAIT, () -> { probes.incrementAndGet(); return false; });
        assertEquals(Transfer.LOST, result);
        assertEquals(1, probes.get());
    }

    @Test public void anEarlyFailureWithAnAnsweringDeviceStaysIdle() {
        assertEquals(Transfer.IDLE, new Health().after(-1, 2, WAIT, ALIVE));
    }

    @Test public void persistentEarlyFailuresBecomeAFault() {
        Health health = new Health();
        for (int i = 1; i < Health.MAX_EARLY_FAILURES; i++) {
            assertEquals(Transfer.IDLE, health.after(-1, 0, WAIT, ALIVE));
        }
        assertEquals(Transfer.FAULT, health.after(-1, 0, WAIT, ALIVE));
    }

    @Test public void dataOrARealTimeoutClearsTheFaultCount() {
        Health health = new Health();
        for (int round = 0; round < 2; round++) {
            for (int i = 1; i < Health.MAX_EARLY_FAILURES; i++) health.after(-1, 0, WAIT, ALIVE);
            assertEquals(Transfer.DATA, health.after(3, 0, WAIT, forbidden()));
        }
        for (int i = 1; i < Health.MAX_EARLY_FAILURES; i++) health.after(-1, 0, WAIT, ALIVE);
        assertEquals(Transfer.IDLE, health.after(-1, WAIT, WAIT, forbidden()));
        assertEquals(Transfer.IDLE, health.after(-1, 0, WAIT, ALIVE));
    }

    @Test public void aSilentDeviceIsLostEvenAfterAnsweredFailures() {
        Health health = new Health();
        health.after(-1, 0, WAIT, ALIVE);
        assertEquals(Transfer.LOST, health.after(-1, 0, WAIT, GONE));
    }
}
