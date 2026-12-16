package com.gr26p.inputbridge;

import android.annotation.TargetApi;
import android.view.MotionEvent;
import android.view.View;

/**
 * Isolated API 26+ pointer-capture helper so API 21-25 runtimes never hit VerifyError
 * while resolving View.OnCapturedPointerListener.
 */
@TargetApi(26)
final class Gr26pPointerCaptureApi26 {
    interface Listener {
        boolean onCapturedMotion(MotionEvent event);
    }

    private Gr26pPointerCaptureApi26() {
    }

    static void installListener(View view, final Listener listener) {
        view.setFocusable(true);
        view.setFocusableInTouchMode(true);
        view.setOnCapturedPointerListener(new View.OnCapturedPointerListener() {
            @Override
            public boolean onCapturedPointer(View v, MotionEvent event) {
                return listener.onCapturedMotion(event);
            }
        });
    }

    static void clearListener(View view) {
        view.setOnCapturedPointerListener(null);
    }

    static void requestCapture(View view) {
        view.requestFocus();
        view.requestPointerCapture();
    }

    static void releaseCapture(View view) {
        if (view.hasPointerCapture()) {
            view.releasePointerCapture();
        }
    }

    static boolean hasCapture(View view) {
        return view.hasPointerCapture();
    }
}
