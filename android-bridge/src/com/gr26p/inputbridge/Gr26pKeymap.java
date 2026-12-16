package com.gr26p.inputbridge;

import android.content.Context;
import android.util.Log;
import android.view.KeyEvent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Shared GR26P keymap schema v1 loader, validator, and saver.
 * Precedence: external files dir override -> bundled assets/gr26p_keymap.json -> built-in Granny PC defaults.
 */
public final class Gr26pKeymap {
    private static final String TAG = "GR26P";
    public static final String FILE_NAME = "gr26p_keymap.json";
    public static final int SCHEMA_VERSION = 1;

    public static final int MOUSE_LEFT = -1001;
    public static final int MOUSE_RIGHT = -1002;
    public static final int MOUSE_MIDDLE = -1003;

    public String profileName = "granny_pc_default";
    public boolean calibrated = false;

    public boolean mouseEnabled = true;
    public float sensitivityX = 2.4f;
    public float sensitivityY = 2.0f;
    public boolean invertY = false;
    public float lookLeft = 0.45f;
    public float lookTop = 0.12f;
    public float lookRight = 0.98f;
    public float lookBottom = 0.88f;
    public float recenterMargin = 0.04f;
    public boolean captureOnClick = false;
    public boolean fallbackHoverLook = true;

    public float joyCenterX = 0.16f;
    public float joyCenterY = 0.72f;
    public float joyRadius = 0.11f;
    public float joyDeadzone = 0.08f;
    public boolean allowArrowKeys = true;

    public int toggleCursorKey = KeyEvent.KEYCODE_TAB;
    public int toggleCursorAltKey = KeyEvent.KEYCODE_F1;
    public int calibrateKey = KeyEvent.KEYCODE_F2;
    public int toggleHudKey = KeyEvent.KEYCODE_F3;
    public boolean showPillInPlayMode = true;
    public boolean showKeyHints = false;
    public boolean autoCaptureOnResume = false;

    public final List<ButtonBinding> buttons = new ArrayList<ButtonBinding>();

    public static final class ButtonBinding {
        public final String id;
        public final String label;
        public final List<String> keyNames;
        public final int[] keyCodes;
        public float x;
        public float y;
        public final boolean hold;
        public boolean verifiedPosition;

        public ButtonBinding(
            String id,
            String label,
            List<String> keyNames,
            float x,
            float y,
            boolean hold,
            boolean verifiedPosition
        ) {
            this.id = id;
            this.label = label;
            this.keyNames = keyNames;
            this.keyCodes = new int[keyNames.size()];
            for (int i = 0; i < keyNames.size(); i++) {
                this.keyCodes[i] = keyNameToCode(keyNames.get(i));
            }
            this.x = clampUnit(x);
            this.y = clampUnit(y);
            this.hold = hold;
            this.verifiedPosition = verifiedPosition;
        }

        public boolean matchesCode(int code) {
            for (int i = 0; i < keyCodes.length; i++) {
                if (keyCodes[i] == code) {
                    return true;
                }
            }
            return false;
        }

        public String primaryKeyLabel() {
            if (keyNames.isEmpty()) {
                return "?";
            }
            String k = keyNames.get(0);
            if ("SPACE".equals(k)) return "SPC";
            if ("ESCAPE".equals(k)) return "ESC";
            if ("MOUSE_LEFT".equals(k)) return "LMB";
            if ("MOUSE_RIGHT".equals(k)) return "RMB";
            if ("MOUSE_MIDDLE".equals(k)) return "MMB";
            return k;
        }
    }

    public static Gr26pKeymap createDefault() {
        Gr26pKeymap m = new Gr26pKeymap();
        m.buttons.add(new ButtonBinding("interact", "Pickup / Interact", single("E"), 0.82f, 0.44f, true, false));
        m.buttons.add(new ButtonBinding("drop", "Drop Item", single("SPACE"), 0.90f, 0.72f, false, false));
        m.buttons.add(new ButtonBinding("use_place_disarm", "Use / Place / Disarm", single("F"), 0.74f, 0.60f, true, false));
        m.buttons.add(new ButtonBinding("crouch", "Crouch / Stand", pair("C", "CTRL_LEFT"), 0.90f, 0.86f, false, false));
        m.buttons.add(new ButtonBinding("hide", "Hide / Unhide", single("R"), 0.74f, 0.78f, false, false));
        m.buttons.add(new ButtonBinding("shoot", "Shoot / Spray", single("MOUSE_LEFT"), 0.82f, 0.60f, true, false));
        m.buttons.add(new ButtonBinding("pause", "Pause Menu", single("ESCAPE"), 0.94f, 0.08f, false, false));
        m.buttons.add(new ButtonBinding("lantern", "Lantern (V.1.8.53)", single("L"), 0.66f, 0.16f, false, false));
        m.buttons.add(new ButtonBinding("mic", "Mic (V.1.8.53)", single("M"), 0.56f, 0.16f, false, false));
        return m;
    }

    private static List<String> single(String a) {
        List<String> list = new ArrayList<String>(1);
        list.add(a);
        return list;
    }

    private static List<String> pair(String a, String b) {
        List<String> list = new ArrayList<String>(2);
        list.add(a);
        list.add(b);
        return list;
    }

    public static File externalKeymapFile(Context ctx) {
        File dir = ctx.getExternalFilesDir(null);
        if (dir == null) {
            dir = ctx.getFilesDir();
        }
        return new File(dir, FILE_NAME);
    }

    public static Gr26pKeymap load(Context ctx) {
        File extFile = externalKeymapFile(ctx);
        if (extFile.isFile()) {
            try {
                String json = readStream(new FileInputStream(extFile));
                Gr26pKeymap parsed = fromJson(json);
                Log.i(TAG, "Loaded user keymap from " + extFile.getAbsolutePath());
                return parsed;
            } catch (Exception e) {
                Log.w(TAG, "Failed to read external keymap, falling back to asset: " + e.getMessage());
            }
        }
        try {
            InputStream is = ctx.getAssets().open(FILE_NAME);
            String json = readStream(is);
            Gr26pKeymap parsed = fromJson(json);
            Log.i(TAG, "Loaded bundled asset keymap.");
            return parsed;
        } catch (Exception e) {
            Log.i(TAG, "No bundled keymap asset; using built-in Granny PC defaults.");
        }
        return createDefault();
    }

    public boolean save(Context ctx) {
        File dst = externalKeymapFile(ctx);
        try {
            File parent = dst.getParentFile();
            if (parent != null && !parent.exists()) {
                parent.mkdirs();
            }
            byte[] data = toJson().getBytes(StandardCharsets.UTF_8);
            FileOutputStream fos = new FileOutputStream(dst);
            try {
                fos.write(data);
                fos.flush();
            } finally {
                fos.close();
            }
            Log.i(TAG, "Saved keymap to " + dst.getAbsolutePath());
            return true;
        } catch (Exception e) {
            Log.e(TAG, "Failed to save keymap: " + e.getMessage());
            return false;
        }
    }

    public static Gr26pKeymap fromJson(String raw) throws Exception {
        JSONObject root = new JSONObject(raw);
        if (root.optInt("schema_version", -1) != SCHEMA_VERSION) {
            throw new IllegalArgumentException("Unsupported schema_version");
        }
        Gr26pKeymap m = new Gr26pKeymap();
        m.profileName = root.optString("profile_name", "granny_pc_default");
        m.calibrated = root.optBoolean("calibrated", false);

        JSONObject mouse = root.optJSONObject("mouse");
        if (mouse != null) {
            m.mouseEnabled = mouse.optBoolean("enabled", true);
            m.sensitivityX = clampRange((float) mouse.optDouble("sensitivity_x", 2.4), 0.05f, 20.0f);
            m.sensitivityY = clampRange((float) mouse.optDouble("sensitivity_y", 2.0), 0.05f, 20.0f);
            m.invertY = mouse.optBoolean("invert_y", false);
            m.recenterMargin = clampRange((float) mouse.optDouble("recenter_margin", 0.04), 0.01f, 0.25f);
            m.captureOnClick = mouse.optBoolean("capture_on_click", true);
            m.fallbackHoverLook = mouse.optBoolean("fallback_hover_look", true);
            JSONObject lz = mouse.optJSONObject("look_zone");
            if (lz != null) {
                float l = clampUnit((float) lz.optDouble("left", 0.45));
                float t = clampUnit((float) lz.optDouble("top", 0.12));
                float r = clampUnit((float) lz.optDouble("right", 0.98));
                float b = clampUnit((float) lz.optDouble("bottom", 0.88));
                if (l + 0.10f < r && t + 0.10f < b) {
                    m.lookLeft = l;
                    m.lookTop = t;
                    m.lookRight = r;
                    m.lookBottom = b;
                }
            }
        }

        JSONObject joy = root.optJSONObject("joystick");
        if (joy != null) {
            m.joyCenterX = clampUnit((float) joy.optDouble("center_x", 0.16));
            m.joyCenterY = clampUnit((float) joy.optDouble("center_y", 0.72));
            m.joyRadius = clampRange((float) joy.optDouble("radius", 0.11), 0.02f, 0.45f);
            m.joyDeadzone = clampRange((float) joy.optDouble("deadzone", 0.08), 0.0f, 0.5f);
            m.allowArrowKeys = joy.optBoolean("allow_arrow_keys", true);
        }

        JSONArray btns = root.optJSONArray("buttons");
        if (btns != null && btns.length() > 0) {
            int limit = Math.min(btns.length(), 14);
            for (int i = 0; i < limit; i++) {
                JSONObject b = btns.getJSONObject(i);
                JSONArray ks = b.optJSONArray("keys");
                List<String> keyNames = new ArrayList<String>();
                if (ks != null) {
                    for (int j = 0; j < ks.length(); j++) {
                        String kn = ks.getString(j).toUpperCase(Locale.US);
                        if (keyNameToCode(kn) != KeyEvent.KEYCODE_UNKNOWN) {
                            keyNames.add(kn);
                        }
                    }
                }
                if (keyNames.isEmpty()) {
                    continue;
                }
                m.buttons.add(new ButtonBinding(
                    b.optString("id", "btn_" + i),
                    b.optString("label", "Button " + i),
                    keyNames,
                    (float) b.optDouble("x", 0.8),
                    (float) b.optDouble("y", 0.5),
                    b.optBoolean("hold", false),
                    b.optBoolean("verified_position", false)
                ));
            }
        }
        if (m.buttons.isEmpty()) {
            return createDefault();
        }

        JSONObject ov = root.optJSONObject("overlay");
        if (ov != null) {
            m.toggleCursorKey = validOrDefault(ov.optString("toggle_cursor_key", "TAB"), KeyEvent.KEYCODE_TAB);
            m.toggleCursorAltKey = validOrDefault(ov.optString("toggle_cursor_alt_key", "F1"), KeyEvent.KEYCODE_F1);
            m.calibrateKey = validOrDefault(ov.optString("calibrate_key", "F2"), KeyEvent.KEYCODE_F2);
            m.toggleHudKey = validOrDefault(ov.optString("toggle_hud_key", "F3"), KeyEvent.KEYCODE_F3);
            m.showPillInPlayMode = ov.optBoolean("show_pill_in_play_mode", true);
            m.showKeyHints = ov.optBoolean("show_key_hints", false);
            m.autoCaptureOnResume = ov.optBoolean("auto_capture_on_resume", false);
        }
        return m;
    }

    public String toJson() throws Exception {
        JSONObject root = new JSONObject();
        root.put("schema_version", SCHEMA_VERSION);
        root.put("profile_name", profileName);
        root.put("calibrated", calibrated);

        JSONObject lz = new JSONObject();
        lz.put("left", round3(lookLeft));
        lz.put("top", round3(lookTop));
        lz.put("right", round3(lookRight));
        lz.put("bottom", round3(lookBottom));

        JSONObject mouse = new JSONObject();
        mouse.put("enabled", mouseEnabled);
        mouse.put("sensitivity_x", round3(sensitivityX));
        mouse.put("sensitivity_y", round3(sensitivityY));
        mouse.put("invert_y", invertY);
        mouse.put("look_zone", lz);
        mouse.put("recenter_margin", round3(recenterMargin));
        mouse.put("capture_on_click", captureOnClick);
        mouse.put("fallback_hover_look", fallbackHoverLook);
        root.put("mouse", mouse);

        JSONObject joy = new JSONObject();
        joy.put("center_x", round3(joyCenterX));
        joy.put("center_y", round3(joyCenterY));
        joy.put("radius", round3(joyRadius));
        joy.put("deadzone", round3(joyDeadzone));
        joy.put("allow_arrow_keys", allowArrowKeys);
        root.put("joystick", joy);

        JSONArray btns = new JSONArray();
        for (int i = 0; i < buttons.size(); i++) {
            ButtonBinding b = buttons.get(i);
            JSONObject obj = new JSONObject();
            obj.put("id", b.id);
            obj.put("label", b.label);
            JSONArray ks = new JSONArray();
            for (int j = 0; j < b.keyNames.size(); j++) {
                ks.put(b.keyNames.get(j));
            }
            obj.put("keys", ks);
            obj.put("x", round3(b.x));
            obj.put("y", round3(b.y));
            obj.put("hold", b.hold);
            obj.put("verified_position", b.verifiedPosition);
            btns.put(obj);
        }
        root.put("buttons", btns);

        JSONObject ov = new JSONObject();
        ov.put("toggle_cursor_key", codeToKeyName(toggleCursorKey, "TAB"));
        ov.put("toggle_cursor_alt_key", codeToKeyName(toggleCursorAltKey, "F1"));
        ov.put("calibrate_key", codeToKeyName(calibrateKey, "F2"));
        ov.put("toggle_hud_key", codeToKeyName(toggleHudKey, "F3"));
        ov.put("show_pill_in_play_mode", showPillInPlayMode);
        ov.put("show_key_hints", showKeyHints);
        ov.put("auto_capture_on_resume", autoCaptureOnResume);
        root.put("overlay", ov);

        return root.toString(2);
    }

    private static double round3(float v) {
        return Math.round(v * 1000.0) / 1000.0;
    }

    public static float clampUnit(float v) {
        return clampRange(v, 0.0f, 1.0f);
    }

    public static float clampRange(float v, float lo, float hi) {
        if (Float.isNaN(v) || Float.isInfinite(v)) {
            return lo;
        }
        return Math.max(lo, Math.min(hi, v));
    }

    private static int validOrDefault(String name, int fallback) {
        int code = keyNameToCode(name.toUpperCase(Locale.US));
        return code == KeyEvent.KEYCODE_UNKNOWN ? fallback : code;
    }

    public static int keyNameToCode(String name) {
        if (name == null) {
            return KeyEvent.KEYCODE_UNKNOWN;
        }
        String u = name.toUpperCase(Locale.US);
        if ("MOUSE_LEFT".equals(u)) return MOUSE_LEFT;
        if ("MOUSE_RIGHT".equals(u)) return MOUSE_RIGHT;
        if ("MOUSE_MIDDLE".equals(u)) return MOUSE_MIDDLE;
        if ("UP".equals(u)) return KeyEvent.KEYCODE_DPAD_UP;
        if ("DOWN".equals(u)) return KeyEvent.KEYCODE_DPAD_DOWN;
        if ("LEFT".equals(u)) return KeyEvent.KEYCODE_DPAD_LEFT;
        if ("RIGHT".equals(u)) return KeyEvent.KEYCODE_DPAD_RIGHT;
        if ("ESCAPE".equals(u)) return KeyEvent.KEYCODE_ESCAPE;
        if ("BACKSPACE".equals(u)) return KeyEvent.KEYCODE_DEL;
        if ("CTRL_LEFT".equals(u)) return KeyEvent.KEYCODE_CTRL_LEFT;
        if ("CTRL_RIGHT".equals(u)) return KeyEvent.KEYCODE_CTRL_RIGHT;
        if ("SHIFT_LEFT".equals(u)) return KeyEvent.KEYCODE_SHIFT_LEFT;
        if ("SHIFT_RIGHT".equals(u)) return KeyEvent.KEYCODE_SHIFT_RIGHT;
        if ("ALT_LEFT".equals(u)) return KeyEvent.KEYCODE_ALT_LEFT;
        if ("ALT_RIGHT".equals(u)) return KeyEvent.KEYCODE_ALT_RIGHT;
        return KeyEvent.keyCodeFromString("KEYCODE_" + u);
    }

    private static String codeToKeyName(int code, String fallback) {
        if (code == KeyEvent.KEYCODE_TAB) return "TAB";
        if (code == KeyEvent.KEYCODE_ESCAPE) return "ESCAPE";
        if (code == KeyEvent.KEYCODE_SPACE) return "SPACE";
        if (code == KeyEvent.KEYCODE_F1) return "F1";
        if (code == KeyEvent.KEYCODE_F2) return "F2";
        if (code == KeyEvent.KEYCODE_F3) return "F3";
        String s = KeyEvent.keyCodeToString(code);
        if (s != null && s.startsWith("KEYCODE_")) {
            return s.substring("KEYCODE_".length());
        }
        return fallback;
    }

    private static String readStream(InputStream is) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        try {
            int n;
            while ((n = is.read(buf)) != -1) {
                bos.write(buf, 0, n);
            }
        } finally {
            is.close();
        }
        return bos.toString(StandardCharsets.UTF_8.name());
    }
}
