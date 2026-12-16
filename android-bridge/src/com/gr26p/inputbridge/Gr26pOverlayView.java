package com.gr26p.inputbridge;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.RectF;
import android.view.MotionEvent;
import android.view.View;

import java.util.Locale;

/**
 * Self-contained Canvas overlay (zero XML/res/R.id dependencies).
 * - Play mode: click-through status pill + optional faint key badges.
 * - Calibration mode (F2): drag joystick center/radius, look-zone bounds, and every Granny PC button target.
 */
public final class Gr26pOverlayView extends View {
    private static final int DRAG_NONE = 0;
    private static final int DRAG_JOY_CENTER = 1;
    private static final int DRAG_JOY_RADIUS = 2;
    private static final int DRAG_LOOK_MOVE = 3;
    private static final int DRAG_LOOK_RESIZE = 4;
    private static final int DRAG_BUTTON_BASE = 100;

    private final Gr26pController mController;
    private boolean mCalibrationMode = false;

    private final Paint mFillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint mStrokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint mDashPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint mTextPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    private int mDragTarget = DRAG_NONE;
    private float mDragLastX;
    private float mDragLastY;
    private String mStatusFlash = "";
    private long mStatusFlashUntil = 0L;

    private final RectF mBtnSave = new RectF();
    private final RectF mBtnSensDown = new RectF();
    private final RectF mBtnSensUp = new RectF();
    private final RectF mBtnInvertY = new RectF();
    private final RectF mBtnHints = new RectF();
    private final RectF mBtnReset = new RectF();
    private final RectF mBtnDone = new RectF();

    public Gr26pOverlayView(Context context, Gr26pController controller) {
        super(context);
        mController = controller;
        setWillNotDraw(false);
        setClickable(false);
        setFocusable(true);
        setFocusableInTouchMode(true);

        mStrokePaint.setStyle(Paint.Style.STROKE);
        mStrokePaint.setStrokeWidth(3f);

        mDashPaint.setStyle(Paint.Style.STROKE);
        mDashPaint.setStrokeWidth(2.5f);
        mDashPaint.setPathEffect(new DashPathEffect(new float[] { 14f, 10f }, 0f));

        mTextPaint.setColor(Color.WHITE);
        mTextPaint.setTextAlign(Paint.Align.CENTER);
    }

    public void setCalibrationMode(boolean enabled) {
        mCalibrationMode = enabled;
        mDragTarget = DRAG_NONE;
        setClickable(enabled);
        invalidate();
    }

    @Override
    protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        int w = getWidth();
        int h = getHeight();
        if (w <= 0 || h <= 0) {
            return;
        }
        Gr26pKeymap km = mController.getKeymap();

        if (!mCalibrationMode) {
            drawPlayMode(canvas, w, h, km);
            return;
        }
        drawCalibrationMode(canvas, w, h, km);
    }

    private void drawPlayMode(Canvas canvas, int w, int h, Gr26pKeymap km) {
        if (km.showPillInPlayMode) {
            String text = mController.isPointerCaptured()
                ? "GR26P ON  |  Esc: Pause/Cursor  |  Tab: Cursor  |  F2: Map Keys"
                : "GR26P READY  |  Tab/F1: Lock Mouse  |  F2: Map Keys  |  F3: Hide";
            mTextPaint.setTextSize(Math.max(18f, h * 0.022f));
            float tw = mTextPaint.measureText(text);
            RectF pill = new RectF(18f, 14f, 18f + tw + 30f, 14f + mTextPaint.getTextSize() + 18f);
            mFillPaint.setColor(mController.isPointerCaptured() ? 0xAA103A24 : 0xAA1C2430);
            canvas.drawRoundRect(pill, 12f, 12f, mFillPaint);
            mStrokePaint.setColor(mController.isPointerCaptured() ? 0xFF4ADE80 : 0xFF60A5FA);
            canvas.drawRoundRect(pill, 12f, 12f, mStrokePaint);
            canvas.drawText(text, pill.centerX(), pill.centerY() + mTextPaint.getTextSize() * 0.34f, mTextPaint);
        }

        if (km.showKeyHints) {
            float r = Math.max(18f, Math.min(w, h) * 0.028f);
            mTextPaint.setTextSize(r * 0.72f);
            for (int i = 0; i < km.buttons.size(); i++) {
                Gr26pKeymap.ButtonBinding b = km.buttons.get(i);
                float bx = b.x * w;
                float by = b.y * h;
                mFillPaint.setColor(0x550F172A);
                canvas.drawCircle(bx, by, r, mFillPaint);
                mStrokePaint.setColor(0x88E2E8F0);
                canvas.drawCircle(bx, by, r, mStrokePaint);
                canvas.drawText(b.primaryKeyLabel(), bx, by + mTextPaint.getTextSize() * 0.34f, mTextPaint);
            }
        }
    }

    private void drawCalibrationMode(Canvas canvas, int w, int h, Gr26pKeymap km) {
        // Subtle dim layer so game HUD buttons stay clearly visible underneath.
        mFillPaint.setColor(0x44000000);
        canvas.drawRect(0f, 0f, w, h, mFillPaint);

        // Look zone rectangle + resize handle.
        RectF lz = new RectF(km.lookLeft * w, km.lookTop * h, km.lookRight * w, km.lookBottom * h);
        mFillPaint.setColor(0x1F38BDF8);
        canvas.drawRect(lz, mFillPaint);
        mDashPaint.setColor(0xFF38BDF8);
        canvas.drawRect(lz, mDashPaint);
        mTextPaint.setTextSize(Math.max(18f, h * 0.022f));
        canvas.drawText("MOUSE LOOK ZONE (drag interior / corner)", lz.centerX(), lz.top + 30f, mTextPaint);
        mFillPaint.setColor(0xFF38BDF8);
        canvas.drawCircle(lz.right, lz.bottom, 22f, mFillPaint);

        // Joystick center + radius ring + radius drag handle.
        float jx = km.joyCenterX * w;
        float jy = km.joyCenterY * h;
        float jr = km.joyRadius * Math.min(w, h);
        mFillPaint.setColor(0x284ADE80);
        canvas.drawCircle(jx, jy, jr, mFillPaint);
        mDashPaint.setColor(0xFF4ADE80);
        canvas.drawCircle(jx, jy, jr, mDashPaint);
        mFillPaint.setColor(0xDD16A34A);
        canvas.drawCircle(jx, jy, 26f, mFillPaint);
        mTextPaint.setTextSize(Math.max(17f, h * 0.021f));
        canvas.drawText("WASD", jx, jy + 7f, mTextPaint);
        mFillPaint.setColor(0xFF86EFAC);
        canvas.drawCircle(jx + jr, jy, 18f, mFillPaint);

        // Action button targets.
        float br = Math.max(28f, Math.min(w, h) * 0.042f);
        for (int i = 0; i < km.buttons.size(); i++) {
            Gr26pKeymap.ButtonBinding b = km.buttons.get(i);
            float bx = b.x * w;
            float by = b.y * h;
            mFillPaint.setColor(0xCCF59E0B);
            canvas.drawCircle(bx, by, br, mFillPaint);
            mStrokePaint.setColor(Color.WHITE);
            canvas.drawCircle(bx, by, br, mStrokePaint);
            mTextPaint.setTextSize(br * 0.56f);
            canvas.drawText(b.primaryKeyLabel(), bx, by + mTextPaint.getTextSize() * 0.34f, mTextPaint);
            mTextPaint.setTextSize(br * 0.34f);
            canvas.drawText(b.id, bx, by + br + mTextPaint.getTextSize() + 4f, mTextPaint);
        }

        drawToolbar(canvas, w, h, km);
    }

    private void drawToolbar(Canvas canvas, int w, int h, Gr26pKeymap km) {
        float barH = Math.max(54f, h * 0.085f);
        mFillPaint.setColor(0xDD0F172A);
        canvas.drawRect(0f, 0f, w, barH, mFillPaint);

        String[] labels = new String[] {
            "SAVE",
            "SENS -",
            "SENS +",
            km.invertY ? "INV Y: ON" : "INV Y: OFF",
            km.showKeyHints ? "HINTS: ON" : "HINTS: OFF",
            "RESET",
            "DONE"
        };
        RectF[] rects = new RectF[] { mBtnSave, mBtnSensDown, mBtnSensUp, mBtnInvertY, mBtnHints, mBtnReset, mBtnDone };
        float pad = 10f;
        float btnW = Math.min(165f, (w - pad * (rects.length + 1)) / rects.length);
        float startX = (w - (btnW * rects.length + pad * (rects.length - 1))) * 0.5f;
        mTextPaint.setTextSize(Math.max(16f, barH * 0.27f));

        for (int i = 0; i < rects.length; i++) {
            float l = startX + i * (btnW + pad);
            rects[i].set(l, 8f, l + btnW, barH - 8f);
            mFillPaint.setColor(i == 0 ? 0xFF16A34A : (i == 6 ? 0xFF2563EB : 0xFF334155));
            canvas.drawRoundRect(rects[i], 10f, 10f, mFillPaint);
            canvas.drawText(labels[i], rects[i].centerX(), rects[i].centerY() + mTextPaint.getTextSize() * 0.34f, mTextPaint);
        }

        String info = String.format(Locale.US, "Drag dots onto Granny HUD  |  Sens X=%.2f Y=%.2f", km.sensitivityX, km.sensitivityY);
        if (System.currentTimeMillis() < mStatusFlashUntil && !mStatusFlash.isEmpty()) {
            info = mStatusFlash;
        }
        mTextPaint.setTextSize(Math.max(18f, h * 0.024f));
        float iw = mTextPaint.measureText(info);
        RectF status = new RectF((w - iw) * 0.5f - 20f, h - 56f, (w + iw) * 0.5f + 20f, h - 14f);
        mFillPaint.setColor(0xCC0F172A);
        canvas.drawRoundRect(status, 10f, 10f, mFillPaint);
        canvas.drawText(info, status.centerX(), status.centerY() + mTextPaint.getTextSize() * 0.34f, mTextPaint);
    }

    @Override
    public boolean onTouchEvent(MotionEvent event) {
        if (!mCalibrationMode) {
            return false;
        }
        int w = getWidth();
        int h = getHeight();
        if (w <= 0 || h <= 0) {
            return true;
        }
        float x = event.getX();
        float y = event.getY();
        Gr26pKeymap km = mController.getKeymap();

        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                if (handleToolbarTap(x, y, km)) {
                    return true;
                }
                mDragTarget = hitTestTarget(x, y, w, h, km);
                mDragLastX = x;
                mDragLastY = y;
                return true;

            case MotionEvent.ACTION_MOVE:
                applyDrag(x, y, w, h, km);
                mDragLastX = x;
                mDragLastY = y;
                invalidate();
                return true;

            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                mDragTarget = DRAG_NONE;
                invalidate();
                return true;

            default:
                return true;
        }
    }

    private boolean handleToolbarTap(float x, float y, Gr26pKeymap km) {
        if (mBtnSave.contains(x, y)) {
            boolean ok = mController.saveKeymap();
            flashStatus(ok ? "Saved keymap to external app files!" : "Save failed (check logcat tag GR26P)");
            return true;
        }
        if (mBtnSensDown.contains(x, y)) {
            km.sensitivityX = Gr26pKeymap.clampRange(km.sensitivityX - 0.2f, 0.2f, 20f);
            km.sensitivityY = Gr26pKeymap.clampRange(km.sensitivityY - 0.2f, 0.2f, 20f);
            invalidate();
            return true;
        }
        if (mBtnSensUp.contains(x, y)) {
            km.sensitivityX = Gr26pKeymap.clampRange(km.sensitivityX + 0.2f, 0.2f, 20f);
            km.sensitivityY = Gr26pKeymap.clampRange(km.sensitivityY + 0.2f, 0.2f, 20f);
            invalidate();
            return true;
        }
        if (mBtnInvertY.contains(x, y)) {
            km.invertY = !km.invertY;
            invalidate();
            return true;
        }
        if (mBtnHints.contains(x, y)) {
            km.showKeyHints = !km.showKeyHints;
            invalidate();
            return true;
        }
        if (mBtnReset.contains(x, y)) {
            mController.resetKeymapToDefault();
            flashStatus("Reset positions to defaults.");
            return true;
        }
        if (mBtnDone.contains(x, y)) {
            mController.setCalibrationMode(false);
            return true;
        }
        return false;
    }

    private int hitTestTarget(float x, float y, int w, int h, Gr26pKeymap km) {
        float br = Math.max(36f, Math.min(w, h) * 0.052f);
        for (int i = km.buttons.size() - 1; i >= 0; i--) {
            Gr26pKeymap.ButtonBinding b = km.buttons.get(i);
            if (dist(x, y, b.x * w, b.y * h) <= br) {
                return DRAG_BUTTON_BASE + i;
            }
        }
        float jx = km.joyCenterX * w;
        float jy = km.joyCenterY * h;
        float jr = km.joyRadius * Math.min(w, h);
        if (dist(x, y, jx + jr, jy) <= 38f) {
            return DRAG_JOY_RADIUS;
        }
        if (dist(x, y, jx, jy) <= 44f) {
            return DRAG_JOY_CENTER;
        }
        float lr = km.lookRight * w;
        float lb = km.lookBottom * h;
        if (dist(x, y, lr, lb) <= 42f) {
            return DRAG_LOOK_RESIZE;
        }
        if (x >= km.lookLeft * w && x <= lr && y >= km.lookTop * h && y <= lb) {
            return DRAG_LOOK_MOVE;
        }
        return DRAG_NONE;
    }

    private void applyDrag(float x, float y, int w, int h, Gr26pKeymap km) {
        if (mDragTarget == DRAG_NONE) {
            return;
        }
        float dx = (x - mDragLastX) / w;
        float dy = (y - mDragLastY) / h;

        if (mDragTarget >= DRAG_BUTTON_BASE) {
            int idx = mDragTarget - DRAG_BUTTON_BASE;
            if (idx >= 0 && idx < km.buttons.size()) {
                Gr26pKeymap.ButtonBinding b = km.buttons.get(idx);
                b.x = Gr26pKeymap.clampUnit(x / w);
                b.y = Gr26pKeymap.clampUnit(y / h);
                b.verifiedPosition = true;
            }
            return;
        }
        if (mDragTarget == DRAG_JOY_CENTER) {
            km.joyCenterX = Gr26pKeymap.clampUnit(x / w);
            km.joyCenterY = Gr26pKeymap.clampUnit(y / h);
            return;
        }
        if (mDragTarget == DRAG_JOY_RADIUS) {
            float rPx = dist(x, y, km.joyCenterX * w, km.joyCenterY * h);
            km.joyRadius = Gr26pKeymap.clampRange(rPx / Math.min(w, h), 0.03f, 0.45f);
            return;
        }
        if (mDragTarget == DRAG_LOOK_RESIZE) {
            km.lookRight = Gr26pKeymap.clampRange(x / w, km.lookLeft + 0.12f, 1.0f);
            km.lookBottom = Gr26pKeymap.clampRange(y / h, km.lookTop + 0.12f, 1.0f);
            return;
        }
        if (mDragTarget == DRAG_LOOK_MOVE) {
            float lw = km.lookRight - km.lookLeft;
            float lh = km.lookBottom - km.lookTop;
            km.lookLeft = Gr26pKeymap.clampRange(km.lookLeft + dx, 0.0f, 1.0f - lw);
            km.lookTop = Gr26pKeymap.clampRange(km.lookTop + dy, 0.0f, 1.0f - lh);
            km.lookRight = km.lookLeft + lw;
            km.lookBottom = km.lookTop + lh;
        }
    }

    private void flashStatus(String msg) {
        mStatusFlash = msg;
        mStatusFlashUntil = System.currentTimeMillis() + 2500L;
        invalidate();
        postDelayed(new Runnable() {
            @Override
            public void run() {
                invalidate();
            }
        }, 2600L);
    }

    private static float dist(float x1, float y1, float x2, float y2) {
        float dx = x1 - x2;
        float dy = y1 - y2;
        return (float) Math.sqrt(dx * dx + dy * dy);
    }
}
