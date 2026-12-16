package com.gr26p.inputbridge;

import android.os.Build;
import android.view.ActionMode;
import android.view.KeyEvent;
import android.view.KeyboardShortcutGroup;
import android.view.Menu;
import android.view.MenuItem;
import android.view.MotionEvent;
import android.view.SearchEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;

import java.util.List;

/**
 * Direct Window.Callback wrapper (no reflection Proxy overhead on input hot path).
 * Delegates every API 21-34 method to the wrapped Activity callback.
 */
public final class Gr26pWindowCallback implements Window.Callback {
    private final Window.Callback mWrapped;
    private final Gr26pController mController;

    public Gr26pWindowCallback(Window.Callback wrapped, Gr26pController controller) {
        mWrapped = wrapped;
        mController = controller;
    }

    public Window.Callback getWrapped() {
        return mWrapped;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (mController.handleKeyEvent(event)) {
            return true;
        }
        return mWrapped != null && mWrapped.dispatchKeyEvent(event);
    }

    @Override
    public boolean dispatchKeyShortcutEvent(KeyEvent event) {
        return mWrapped != null && mWrapped.dispatchKeyShortcutEvent(event);
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent event) {
        if (mController.handleWindowTouchEvent(event)) {
            return true;
        }
        return mWrapped != null && mWrapped.dispatchTouchEvent(event);
    }

    @Override
    public boolean dispatchTrackballEvent(MotionEvent event) {
        return mWrapped != null && mWrapped.dispatchTrackballEvent(event);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent event) {
        if (mController.handleGenericMotionEvent(event)) {
            return true;
        }
        return mWrapped != null && mWrapped.dispatchGenericMotionEvent(event);
    }

    @Override
    public boolean dispatchPopulateAccessibilityEvent(AccessibilityEvent event) {
        return mWrapped != null && mWrapped.dispatchPopulateAccessibilityEvent(event);
    }

    @Override
    public View onCreatePanelView(int featureId) {
        return mWrapped != null ? mWrapped.onCreatePanelView(featureId) : null;
    }

    @Override
    public boolean onCreatePanelMenu(int featureId, Menu menu) {
        return mWrapped != null && mWrapped.onCreatePanelMenu(featureId, menu);
    }

    @Override
    public boolean onPreparePanel(int featureId, View view, Menu menu) {
        return mWrapped != null && mWrapped.onPreparePanel(featureId, view, menu);
    }

    @Override
    public boolean onMenuOpened(int featureId, Menu menu) {
        return mWrapped != null && mWrapped.onMenuOpened(featureId, menu);
    }

    @Override
    public boolean onMenuItemSelected(int featureId, MenuItem item) {
        return mWrapped != null && mWrapped.onMenuItemSelected(featureId, item);
    }

    @Override
    public void onWindowAttributesChanged(WindowManager.LayoutParams attrs) {
        if (mWrapped != null) {
            mWrapped.onWindowAttributesChanged(attrs);
        }
    }

    @Override
    public void onContentChanged() {
        if (mWrapped != null) {
            mWrapped.onContentChanged();
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        mController.onWindowFocusChanged(hasFocus);
        if (mWrapped != null) {
            mWrapped.onWindowFocusChanged(hasFocus);
        }
    }

    @Override
    public void onAttachedToWindow() {
        if (mWrapped != null) {
            mWrapped.onAttachedToWindow();
        }
    }

    @Override
    public void onDetachedFromWindow() {
        if (mWrapped != null) {
            mWrapped.onDetachedFromWindow();
        }
    }

    @Override
    public void onPanelClosed(int featureId, Menu menu) {
        if (mWrapped != null) {
            mWrapped.onPanelClosed(featureId, menu);
        }
    }

    @Override
    public boolean onSearchRequested() {
        return mWrapped != null && mWrapped.onSearchRequested();
    }

    @Override
    public boolean onSearchRequested(SearchEvent searchEvent) {
        if (mWrapped != null && Build.VERSION.SDK_INT >= 23) {
            return mWrapped.onSearchRequested(searchEvent);
        }
        return false;
    }

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback) {
        return mWrapped != null ? mWrapped.onWindowStartingActionMode(callback) : null;
    }

    @Override
    public ActionMode onWindowStartingActionMode(ActionMode.Callback callback, int type) {
        if (mWrapped != null && Build.VERSION.SDK_INT >= 23) {
            return mWrapped.onWindowStartingActionMode(callback, type);
        }
        return null;
    }

    @Override
    public void onActionModeStarted(ActionMode mode) {
        if (mWrapped != null) {
            mWrapped.onActionModeStarted(mode);
        }
    }

    @Override
    public void onActionModeFinished(ActionMode mode) {
        if (mWrapped != null) {
            mWrapped.onActionModeFinished(mode);
        }
    }

    @Override
    public void onProvideKeyboardShortcuts(List<KeyboardShortcutGroup> data, Menu menu, int deviceId) {
        if (mWrapped != null && Build.VERSION.SDK_INT >= 24) {
            mWrapped.onProvideKeyboardShortcuts(data, menu, deviceId);
        }
    }

    @Override
    public void onPointerCaptureChanged(boolean hasCapture) {
        mController.onPointerCaptureChanged(hasCapture);
        if (mWrapped != null && Build.VERSION.SDK_INT >= 26) {
            mWrapped.onPointerCaptureChanged(hasCapture);
        }
    }
}
