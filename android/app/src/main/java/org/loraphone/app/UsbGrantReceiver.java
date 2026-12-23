package org.loraphone.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.ResultReceiver;

/** Private, explicitly addressed permission callback. A grant is verified independently by UsbManager. */
public final class UsbGrantReceiver extends BroadcastReceiver {
    private static final String RESULT = "org.loraphone.app.USB_RESULT";

    static Intent callback(Context context, Handler worker, Runnable done) {
        ResultReceiver result = new ResultReceiver(worker) {
            @Override protected void onReceiveResult(int code, Bundle data) {
                done.run();
            }
        };
        return new Intent(context, UsbGrantReceiver.class).putExtra(RESULT, result);
    }

    @Override @SuppressWarnings("deprecation")
    public void onReceive(Context context, Intent intent) {
        try {
            ResultReceiver result = Build.VERSION.SDK_INT >= 33
                    ? intent.getParcelableExtra(RESULT, ResultReceiver.class)
                    : intent.getParcelableExtra(RESULT);
            if (result != null) result.send(0, null);
        } catch (RuntimeException ignored) {
            // A stale or malformed extra must not crash the app. The request then expires on its own.
        }
    }
}
