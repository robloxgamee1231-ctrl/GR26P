package com.gr26p.inputbridge;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;

/**
 * Multi-touch MotionEvent synthesizer targeting android.R.id.content directly
 * so events never recurse back through Window.Callback.
 *
 * Maintains Android's strict multi-touch pointer invariants:
 * - First pointer down emits ACTION_DOWN and captures downTime.
 * - Additional pointers emit ACTION_POINTER_DOWN with pointer index.
 * - Leaving pointer while others remain emits ACTION_POINTER_UP before removal.
 * - Last pointer leaving emits ACTION_UP.
 */
public final class Gr26pTouchDispatcher {
    public static final int SLOT_JOYSTICK = 0;
    public static final int SLOT_LOOK = 1;
    public static final int SLOT_BUTTON_BASE = 2;

    private static final class ActivePointer {
        final int slot;
        float x;
        float y;

        ActivePointer(int slot, float x, float y) {
            this.slot = slot;
            this.x = x;
            this.y = y;
        }
    }

    private final WeakReference<Activity> mActivityRef;
    private final Handler mMainHandler = new Handler(Looper.getMainLooper());
    private final List<ActivePointer> mActive = new ArrayList<ActivePointer>(16);
    private long mDownTime = 0L;
    private long mLastEventTime = 0L;
    private boolean mInjecting = false;

    public Gr26pTouchDispatcher(Activity activity) {
        mActivityRef = new WeakReference<Activity>(activity);
    }

    public boolean isInjecting() {
        return mInjecting;
    }

    public boolean isSlotDown(int slot) {
        return indexOf(slot) >= 0;
    }

    public int getWidth() {
        View target = getTargetView();
        return target != null ? target.getWidth() : 0;
    }

    public int getHeight() {
        View target = getTargetView();
        return target != null ? target.getHeight() : 0;
    }

    public void pointerDown(final int slot, final float x, final float y) {
        runOnMain(new Runnable() {
            @Override
            public void run() {
                pointerDownMain(slot, x, y);
            }
        });
    }

    public void pointerMove(final int slot, final float x, final float y) {
        runOnMain(new Runnable() {
            @Override
            public void run() {
                pointerMoveMain(slot, x, y);
            }
        });
    }

    public void pointerUp(final int slot) {
        runOnMain(new Runnable() {
            @Override
            public void run() {
                pointerUpMain(slot);
            }
        });
    }

    public void tapNormalized(final int slot, final float nx, final float ny, final long holdMs) {
        runOnMain(new Runnable() {
            @Override
            public void run() {
                View target = getTargetView();
                if (target == null || target.getWidth() <= 0 || target.getHeight() <= 0) {
                    return;
                }
                float px = Gr26pKeymap.clampUnit(nx) * target.getWidth();
                float py = Gr26pKeymap.clampUnit(ny) * target.getHeight();
                pointerDownMain(slot, px, py);
                mMainHandler.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        pointerUpMain(slot);
                    }
                }, Math.max(30L, holdMs));
            }
        });
    }

    public void cancelAll() {
        runOnMain(new Runnable() {
            @Override
            public void run() {
                if (mActive.isEmpty()) {
                    return;
                }
                dispatchSnapshot(MotionEvent.ACTION_CANCEL);
                mActive.clear();
            }
        });
    }

    private void pointerDownMain(int slot, float x, float y) {
        View target = getTargetView();
        if (target == null || target.getWidth() <= 0 || target.getHeight() <= 0) {
            return;
        }
        float cx = clamp(x, 0f, target.getWidth() - 1f);
        float cy = clamp(y, 0f, target.getHeight() - 1f);
        int existing = indexOf(slot);
        if (existing >= 0) {
            mActive.get(existing).x = cx;
            mActive.get(existing).y = cy;
            dispatchSnapshot(MotionEvent.ACTION_MOVE);
            return;
        }
        if (mActive.size() >= 16) {
            return;
        }
        mActive.add(new ActivePointer(slot, cx, cy));
        int idx = mActive.size() - 1;
        if (mActive.size() == 1) {
            mDownTime = nextEventTime();
            dispatchSnapshot(MotionEvent.ACTION_DOWN);
        } else {
            dispatchSnapshot(MotionEvent.ACTION_POINTER_DOWN | (idx << MotionEvent.ACTION_POINTER_INDEX_SHIFT));
        }
    }

    private void pointerMoveMain(int slot, float x, float y) {
        View target = getTargetView();
        if (target == null || target.getWidth() <= 0 || target.getHeight() <= 0) {
            return;
        }
        int idx = indexOf(slot);
        if (idx < 0) {
            return;
        }
        ActivePointer p = mActive.get(idx);
        p.x = clamp(x, 0f, target.getWidth() - 1f);
        p.y = clamp(y, 0f, target.getHeight() - 1f);
        dispatchSnapshot(MotionEvent.ACTION_MOVE);
    }

    private void pointerUpMain(int slot) {
        int idx = indexOf(slot);
        if (idx < 0) {
            return;
        }
        if (mActive.size() == 1) {
            dispatchSnapshot(MotionEvent.ACTION_UP);
            mActive.clear();
        } else {
            dispatchSnapshot(MotionEvent.ACTION_POINTER_UP | (idx << MotionEvent.ACTION_POINTER_INDEX_SHIFT));
            mActive.remove(idx);
        }
    }

    private void dispatchSnapshot(int action) {
        View target = getTargetView();
        if (target == null || mActive.isEmpty()) {
            return;
        }
        int count = mActive.size();
        MotionEvent.PointerProperties[] props = new MotionEvent.PointerProperties[count];
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[count];
        for (int i = 0; i < count; i++) {
            ActivePointer p = mActive.get(i);
            MotionEvent.PointerProperties pp = new MotionEvent.PointerProperties();
            pp.id = p.slot;
            pp.toolType = MotionEvent.TOOL_TYPE_FINGER;
            props[i] = pp;

            MotionEvent.PointerCoords pc = new MotionEvent.PointerCoords();
            pc.x = p.x;
            pc.y = p.y;
            pc.pressure = (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) ? 0f : 1f;
            pc.size = 1f;
            coords[i] = pc;
        }

        long now = nextEventTime();
        if (now < mDownTime) {
            mDownTime = now;
        }
        MotionEvent ev = MotionEvent.obtain(
            mDownTime,
            now,
            action,
            count,
            props,
            coords,
            0,
            0,
            1.0f,
            1.0f,
            0,
            0,
            InputDevice.SOURCE_TOUCHSCREEN,
            0
        );
        mInjecting = true;
        try {
            target.dispatchTouchEvent(ev);
        } finally {
            mInjecting = false;
            ev.recycle();
        }
    }

    private long nextEventTime() {
        long now = SystemClock.uptimeMillis();
        if (now <= mLastEventTime) {
            now = mLastEventTime + 1L;
        }
        mLastEventTime = now;
        return now;
    }

    private int indexOf(int slot) {
        for (int i = 0; i < mActive.size(); i++) {
            if (mActive.get(i).slot == slot) {
                return i;
            }
        }
        return -1;
    }

    private View getTargetView() {
        Activity a = mActivityRef.get();
        if (a == null || a.isFinishing()) {
            return null;
        }
        View content = a.findViewById(android.R.id.content);
        if (content != null) {
            return content;
        }
        return a.getWindow() != null ? a.getWindow().getDecorView() : null;
    }

    private void runOnMain(Runnable r) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            r.run();
        } else {
            mMainHandler.post(r);
        }
    }

    private static float clamp(float v, float lo, float hi) {
        if (Float.isNaN(v) || Float.isInfinite(v)) {
            return lo;
        }
        return Math.max(lo, Math.min(hi, v));
    }
}
