package com.gr26p.inputbridge;

import android.app.Activity;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.FrameLayout;

import java.lang.ref.WeakReference;

/**
 * Coordinates Granny PC keyboard/mouse input translation, relative mouse-look,
 * focus/pause safety release, and live F2 calibration overlay.
 */
public final class Gr26pController {
    private static final String TAG = "GR26P";
    private static final long LOOK_IDLE_LIFT_MS = 220L;
    private static final long TAP_HOLD_MS = 75L;

    private final WeakReference<Activity> mActivityRef;
    private final Gr26pTouchDispatcher mTouch;
    private final Handler mHandler = new Handler(Looper.getMainLooper());
    private Gr26pKeymap mKeymap;
    private Gr26pOverlayView mOverlay;
    private boolean mAttached = false;
    private boolean mResumed = false;
    private boolean mHasWindowFocus = true;
    private boolean mCalibrationMode = false;
    private boolean mPointerCaptured = false;
    private boolean mHoverLookActive = false;

    private boolean mKeyW;
    private boolean mKeyA;
    private boolean mKeyS;
    private boolean mKeyD;
    private boolean mMouseLeftDown;
    private boolean mMouseRightDown;
    private boolean mMouseMiddleDown;
    private final boolean[] mButtonHeld = new boolean[14];

    private float mLookX = 0f;
    private float mLookY = 0f;
    private float mLastHoverX = Float.NaN;
    private float mLastHoverY = Float.NaN;

    private final Runnable mLookIdleLift = new Runnable() {
        @Override
        public void run() {
            mTouch.pointerUp(Gr26pTouchDispatcher.SLOT_LOOK);
        }
    };

    public Gr26pController(Activity activity) {
        mActivityRef = new WeakReference<Activity>(activity);
        mTouch = new Gr26pTouchDispatcher(activity);
        mKeymap = Gr26pKeymap.load(activity);
    }

    public Gr26pKeymap getKeymap() {
        return mKeymap;
    }

    public boolean isCalibrationMode() {
        return mCalibrationMode;
    }

    public boolean isPointerCaptured() {
        return mPointerCaptured || mHoverLookActive;
    }

    public boolean isHudVisible() {
        return mKeymap.showPillInPlayMode;
    }

    public void attach() {
        Activity a = mActivityRef.get();
        if (a == null || mAttached) {
            return;
        }
        Window win = a.getWindow();
        if (win == null) {
            return;
        }
        View decor = win.getDecorView();
        if (!(decor instanceof ViewGroup)) {
            return;
        }

        Window.Callback current = win.getCallback();
        if (!(current instanceof Gr26pWindowCallback)) {
            win.setCallback(new Gr26pWindowCallback(current, this));
        }

        mOverlay = new Gr26pOverlayView(a, this);
        ViewGroup.LayoutParams lp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        );
        ((ViewGroup) decor).addView(mOverlay, lp);

        if (Build.VERSION.SDK_INT >= 26) {
            Gr26pPointerCaptureApi26.installListener(mOverlay, new Gr26pPointerCaptureApi26.Listener() {
                @Override
                public boolean onCapturedMotion(MotionEvent event) {
                    return handleCapturedPointerEvent(event);
                }
            });
        }
        mAttached = true;
        Log.i(TAG, "Overlay and Window.Callback attached to " + a.getClass().getName());
    }

    public void detach() {
        releaseAllInputs();
        Activity a = mActivityRef.get();
        if (a != null) {
            Window win = a.getWindow();
            if (win != null) {
                Window.Callback current = win.getCallback();
                if (current instanceof Gr26pWindowCallback) {
                    win.setCallback(((Gr26pWindowCallback) current).getWrapped());
                }
                if (mOverlay != null) {
                    if (Build.VERSION.SDK_INT >= 26) {
                        Gr26pPointerCaptureApi26.clearListener(mOverlay);
                    }
                    View decor = win.getDecorView();
                    if (decor instanceof ViewGroup) {
                        ((ViewGroup) decor).removeView(mOverlay);
                    }
                }
            }
        }
        mOverlay = null;
        mAttached = false;
    }

    public void onResume() {
        mResumed = true;
        if (mKeymap.autoCaptureOnResume && !mCalibrationMode && mHasWindowFocus) {
            setMouseLookEnabled(true);
        }
        invalidateOverlay();
    }

    public void onPause() {
        mResumed = false;
        releaseAllInputs();
        setMouseLookEnabled(false);
        invalidateOverlay();
    }

    public void onWindowFocusChanged(boolean hasFocus) {
        mHasWindowFocus = hasFocus;
        if (!hasFocus) {
            releaseAllInputs();
            if (mPointerCaptured) {
                setMouseLookEnabled(false);
            }
        }
        invalidateOverlay();
    }

    public void onPointerCaptureChanged(boolean hasCapture) {
        mPointerCaptured = hasCapture;
        if (!hasCapture) {
            mMouseLeftDown = false;
            mMouseRightDown = false;
            mMouseMiddleDown = false;
            mTouch.pointerUp(Gr26pTouchDispatcher.SLOT_LOOK);
            releaseMouseButtonsOnly();
        }
        invalidateOverlay();
    }

    public void setCalibrationMode(boolean enabled) {
        if (mCalibrationMode == enabled) {
            return;
        }
        mCalibrationMode = enabled;
        releaseAllInputs();
        if (enabled) {
            setMouseLookEnabled(false);
        }
        if (mOverlay != null) {
            mOverlay.setCalibrationMode(enabled);
        }
    }

    public void resetKeymapToDefault() {
        mKeymap = Gr26pKeymap.createDefault();
        invalidateOverlay();
    }

    public boolean saveKeymap() {
        Activity a = mActivityRef.get();
        if (a == null) {
            return false;
        }
        mKeymap.calibrated = true;
        return mKeymap.save(a);
    }

    public void toggleMouseLook() {
        if (mCalibrationMode) {
            return;
        }
        boolean active = mPointerCaptured || mHoverLookActive;
        setMouseLookEnabled(!active);
    }

    private void setMouseLookEnabled(boolean enabled) {
        if (enabled) {
            if (!mKeymap.mouseEnabled || !mResumed || !mHasWindowFocus || mCalibrationMode) {
                return;
            }
            if (Build.VERSION.SDK_INT >= 26 && mOverlay != null) {
                Gr26pPointerCaptureApi26.requestCapture(mOverlay);
                mHoverLookActive = false;
                // Fallback hover toggle if ARCVM denies pointer capture stays selectable on next hover event.
            } else if (mKeymap.fallbackHoverLook) {
                mHoverLookActive = true;
                mLastHoverX = Float.NaN;
                mLastHoverY = Float.NaN;
            }
        } else {
            mHoverLookActive = false;
            mLastHoverX = Float.NaN;
            mLastHoverY = Float.NaN;
            mHandler.removeCallbacks(mLookIdleLift);
            mTouch.pointerUp(Gr26pTouchDispatcher.SLOT_LOOK);
            if (Build.VERSION.SDK_INT >= 26 && mOverlay != null) {
                Gr26pPointerCaptureApi26.releaseCapture(mOverlay);
            }
            mPointerCaptured = false;
        }
        invalidateOverlay();
    }

    public boolean handleWindowTouchEvent(MotionEvent event) {
        if (mTouch.isInjecting()) {
            return false;
        }
        if (mCalibrationMode) {
            return false; // Let DecorView deliver touch straight to Gr26pOverlayView.
        }
        if (mKeymap.captureOnClick
            && !isPointerCaptured()
            && event.getActionMasked() == MotionEvent.ACTION_DOWN
            && (event.getSource() & InputDevice.SOURCE_MOUSE) == InputDevice.SOURCE_MOUSE) {
            setMouseLookEnabled(true);
            return true;
        }
        return false;
    }

    public boolean handleGenericMotionEvent(MotionEvent event) {
        if (mCalibrationMode || !mResumed || !mHasWindowFocus) {
            return false;
        }
        if (!mHoverLookActive || !mKeymap.fallbackHoverLook || !mKeymap.mouseEnabled) {
            return false;
        }
        int src = event.getSource();
        if ((src & InputDevice.SOURCE_MOUSE) != InputDevice.SOURCE_MOUSE) {
            return false;
        }
        if (event.getActionMasked() == MotionEvent.ACTION_HOVER_MOVE) {
            float hx = event.getX();
            float hy = event.getY();
            if (!Float.isNaN(mLastHoverX) && !Float.isNaN(mLastHoverY)) {
                applyLookDelta(hx - mLastHoverX, hy - mLastHoverY);
            }
            mLastHoverX = hx;
            mLastHoverY = hy;
            return true;
        }
        return false;
    }

    private boolean handleCapturedPointerEvent(MotionEvent event) {
        if (mCalibrationMode || !mResumed || !mHasWindowFocus || !mKeymap.mouseEnabled) {
            return false;
        }
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_MOVE) {
            applyLookDelta(event.getX(), event.getY());
            return true;
        }
        if (Build.VERSION.SDK_INT >= 23) {
            if (action == MotionEvent.ACTION_BUTTON_PRESS || action == MotionEvent.ACTION_BUTTON_RELEASE) {
                boolean down = (action == MotionEvent.ACTION_BUTTON_PRESS);
                int btn = event.getActionButton();
                if (btn == MotionEvent.BUTTON_PRIMARY) {
                    handlePseudoMouseButton(Gr26pKeymap.MOUSE_LEFT, down);
                    return true;
                } else if (btn == MotionEvent.BUTTON_SECONDARY) {
                    handlePseudoMouseButton(Gr26pKeymap.MOUSE_RIGHT, down);
                    return true;
                } else if (btn == MotionEvent.BUTTON_TERTIARY) {
                    handlePseudoMouseButton(Gr26pKeymap.MOUSE_MIDDLE, down);
                    return true;
                }
            }
        }
        // Some ChromeOS ARCVM builds emit ACTION_DOWN / ACTION_UP with buttonState instead.
        if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_UP) {
            boolean down = (action == MotionEvent.ACTION_DOWN);
            int state = event.getButtonState();
            if (!down) {
                if (mMouseLeftDown) handlePseudoMouseButton(Gr26pKeymap.MOUSE_LEFT, false);
                if (mMouseRightDown) handlePseudoMouseButton(Gr26pKeymap.MOUSE_RIGHT, false);
                if (mMouseMiddleDown) handlePseudoMouseButton(Gr26pKeymap.MOUSE_MIDDLE, false);
                return true;
            }
            if ((state & MotionEvent.BUTTON_PRIMARY) != 0) {
                handlePseudoMouseButton(Gr26pKeymap.MOUSE_LEFT, true);
                return true;
            }
            if ((state & MotionEvent.BUTTON_SECONDARY) != 0) {
                handlePseudoMouseButton(Gr26pKeymap.MOUSE_RIGHT, true);
                return true;
            }
            if ((state & MotionEvent.BUTTON_TERTIARY) != 0) {
                handlePseudoMouseButton(Gr26pKeymap.MOUSE_MIDDLE, true);
                return true;
            }
        }
        return false;
    }

    private void handlePseudoMouseButton(int pseudoCode, boolean down) {
        if (pseudoCode == Gr26pKeymap.MOUSE_LEFT) {
            if (mMouseLeftDown == down) return;
            mMouseLeftDown = down;
        } else if (pseudoCode == Gr26pKeymap.MOUSE_RIGHT) {
            if (mMouseRightDown == down) return;
            mMouseRightDown = down;
        } else if (pseudoCode == Gr26pKeymap.MOUSE_MIDDLE) {
            if (mMouseMiddleDown == down) return;
            mMouseMiddleDown = down;
        }
        dispatchBoundButton(pseudoCode, down);
    }

    private void applyLookDelta(float rawDx, float rawDy) {
        if (Float.isNaN(rawDx) || Float.isNaN(rawDy) || Float.isInfinite(rawDx) || Float.isInfinite(rawDy)) {
            return;
        }
        int w = mTouch.getWidth();
        int h = mTouch.getHeight();
        if (w <= 0 || h <= 0) {
            return;
        }
        float left = mKeymap.lookLeft * w;
        float right = mKeymap.lookRight * w;
        float top = mKeymap.lookTop * h;
        float bottom = mKeymap.lookBottom * h;
        float cx = (left + right) * 0.5f;
        float cy = (top + bottom) * 0.5f;
        float marginX = mKeymap.recenterMargin * w;
        float marginY = mKeymap.recenterMargin * h;

        float dx = rawDx * mKeymap.sensitivityX;
        float dy = (mKeymap.invertY ? -rawDy : rawDy) * mKeymap.sensitivityY;

        if (!mTouch.isSlotDown(Gr26pTouchDispatcher.SLOT_LOOK)) {
            mLookX = cx;
            mLookY = cy;
            mTouch.pointerDown(Gr26pTouchDispatcher.SLOT_LOOK, mLookX, mLookY);
        }

        float nextX = mLookX + dx;
        float nextY = mLookY + dy;

        if (nextX <= left + marginX || nextX >= right - marginX || nextY <= top + marginY || nextY >= bottom - marginY) {
            // Re-center stroke cleanly before hitting screen/HUD edges.
            mTouch.pointerUp(Gr26pTouchDispatcher.SLOT_LOOK);
            mLookX = cx;
            mLookY = cy;
            mTouch.pointerDown(Gr26pTouchDispatcher.SLOT_LOOK, mLookX, mLookY);
            nextX = Math.max(left + marginX, Math.min(right - marginX, cx + dx));
            nextY = Math.max(top + marginY, Math.min(bottom - marginY, cy + dy));
        }

        mLookX = nextX;
        mLookY = nextY;
        mTouch.pointerMove(Gr26pTouchDispatcher.SLOT_LOOK, mLookX, mLookY);

        mHandler.removeCallbacks(mLookIdleLift);
        mHandler.postDelayed(mLookIdleLift, LOOK_IDLE_LIFT_MS);
    }

    public boolean handleKeyEvent(KeyEvent event) {
        if (!mResumed) {
            return false;
        }
        int code = event.getKeyCode();
        int action = event.getAction();
        boolean isDown = (action == KeyEvent.ACTION_DOWN);
        boolean isUp = (action == KeyEvent.ACTION_UP);
        if (!isDown && !isUp) {
            return false;
        }
        if (isDown && event.getRepeatCount() > 0) {
            return isKeyBound(code);
        }

        if (code == mKeymap.calibrateKey && isDown) {
            setCalibrationMode(!mCalibrationMode);
            return true;
        }
        if (mCalibrationMode) {
            if (code == KeyEvent.KEYCODE_ESCAPE && isDown) {
                setCalibrationMode(false);
            }
            return true;
        }
        if (code == mKeymap.toggleHudKey && isDown) {
            mKeymap.showPillInPlayMode = !mKeymap.showPillInPlayMode;
            invalidateOverlay();
            return true;
        }
        if ((code == mKeymap.toggleCursorKey || code == mKeymap.toggleCursorAltKey) && isDown) {
            toggleMouseLook();
            return true;
        }

        if (!mHasWindowFocus) {
            return false;
        }

        if (code == KeyEvent.KEYCODE_ESCAPE && isDown && isPointerCaptured()) {
            setMouseLookEnabled(false);
            releaseAllInputs();
            dispatchBoundButton(KeyEvent.KEYCODE_ESCAPE, true);
            return true;
        }

        // Movement: WASD (+ optional Arrow keys)
        if (handleMovementKey(code, isDown)) {
            return true;
        }

        // Bound Granny PC action buttons
        if (dispatchBoundButton(code, isDown)) {
            return true;
        }
        return false;
    }

    private boolean handleMovementKey(int code, boolean down) {
        boolean arrows = mKeymap.allowArrowKeys;
        boolean matched = false;
        if (code == KeyEvent.KEYCODE_W || (arrows && code == KeyEvent.KEYCODE_DPAD_UP)) {
            mKeyW = down;
            matched = true;
        } else if (code == KeyEvent.KEYCODE_S || (arrows && code == KeyEvent.KEYCODE_DPAD_DOWN)) {
            mKeyS = down;
            matched = true;
        } else if (code == KeyEvent.KEYCODE_A || (arrows && code == KeyEvent.KEYCODE_DPAD_LEFT)) {
            mKeyA = down;
            matched = true;
        } else if (code == KeyEvent.KEYCODE_D || (arrows && code == KeyEvent.KEYCODE_DPAD_RIGHT)) {
            mKeyD = down;
            matched = true;
        }
        if (!matched) {
            return false;
        }
        updateJoystick();
        return true;
    }

    private void updateJoystick() {
        int w = mTouch.getWidth();
        int h = mTouch.getHeight();
        if (w <= 0 || h <= 0) {
            return;
        }
        float vx = (mKeyD ? 1f : 0f) - (mKeyA ? 1f : 0f);
        float vy = (mKeyS ? 1f : 0f) - (mKeyW ? 1f : 0f);
        float mag = (float) Math.sqrt(vx * vx + vy * vy);
        if (mag < 0.01f) {
            mTouch.pointerUp(Gr26pTouchDispatcher.SLOT_JOYSTICK);
            return;
        }
        vx /= mag;
        vy /= mag;

        float cx = mKeymap.joyCenterX * w;
        float cy = mKeymap.joyCenterY * h;
        float radiusPx = mKeymap.joyRadius * Math.min(w, h);
        float tx = cx + vx * radiusPx;
        float ty = cy + vy * radiusPx;

        if (!mTouch.isSlotDown(Gr26pTouchDispatcher.SLOT_JOYSTICK)) {
            // Down on joystick center first so Unity virtual joysticks capture origin cleanly.
            mTouch.pointerDown(Gr26pTouchDispatcher.SLOT_JOYSTICK, cx, cy);
        }
        mTouch.pointerMove(Gr26pTouchDispatcher.SLOT_JOYSTICK, tx, ty);
    }

    private boolean dispatchBoundButton(int code, boolean down) {
        boolean any = false;
        for (int i = 0; i < mKeymap.buttons.size(); i++) {
            Gr26pKeymap.ButtonBinding b = mKeymap.buttons.get(i);
            if (!b.matchesCode(code)) {
                continue;
            }
            any = true;
            int slot = Gr26pTouchDispatcher.SLOT_BUTTON_BASE + i;
            if (b.hold) {
                if (down) {
                    int w = mTouch.getWidth();
                    int h = mTouch.getHeight();
                    if (w > 0 && h > 0) {
                        mButtonHeld[i] = true;
                        mTouch.pointerDown(slot, b.x * w, b.y * h);
                    }
                } else {
                    mButtonHeld[i] = false;
                    mTouch.pointerUp(slot);
                }
            } else if (down) {
                mTouch.tapNormalized(slot, b.x, b.y, TAP_HOLD_MS);
            }
        }
        return any;
    }

    private boolean isKeyBound(int code) {
        if (code == mKeymap.calibrateKey || code == mKeymap.toggleCursorKey
            || code == mKeymap.toggleCursorAltKey || code == mKeymap.toggleHudKey) {
            return true;
        }
        if (code == KeyEvent.KEYCODE_W || code == KeyEvent.KEYCODE_A
            || code == KeyEvent.KEYCODE_S || code == KeyEvent.KEYCODE_D) {
            return true;
        }
        if (mKeymap.allowArrowKeys && (code == KeyEvent.KEYCODE_DPAD_UP || code == KeyEvent.KEYCODE_DPAD_DOWN
            || code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT)) {
            return true;
        }
        for (int i = 0; i < mKeymap.buttons.size(); i++) {
            if (mKeymap.buttons.get(i).matchesCode(code)) {
                return true;
            }
        }
        return false;
    }

    private void releaseMouseButtonsOnly() {
        for (int i = 0; i < mKeymap.buttons.size(); i++) {
            Gr26pKeymap.ButtonBinding b = mKeymap.buttons.get(i);
            if (b.matchesCode(Gr26pKeymap.MOUSE_LEFT)
                || b.matchesCode(Gr26pKeymap.MOUSE_RIGHT)
                || b.matchesCode(Gr26pKeymap.MOUSE_MIDDLE)) {
                mButtonHeld[i] = false;
                mTouch.pointerUp(Gr26pTouchDispatcher.SLOT_BUTTON_BASE + i);
            }
        }
    }

    public void releaseAllInputs() {
        mKeyW = false;
        mKeyA = false;
        mKeyS = false;
        mKeyD = false;
        mMouseLeftDown = false;
        mMouseRightDown = false;
        mMouseMiddleDown = false;
        for (int i = 0; i < mButtonHeld.length; i++) {
            mButtonHeld[i] = false;
        }
        mHandler.removeCallbacks(mLookIdleLift);
        mTouch.cancelAll();
    }

    private void invalidateOverlay() {
        if (mOverlay != null) {
            mOverlay.postInvalidate();
        }
    }
}
