package com.gr26p.inputbridge;

import android.app.Activity;
import android.app.Application;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.util.Log;

import java.util.WeakHashMap;

/**
 * Zero-smali auto-initializer injected into AndroidManifest.xml by gr26p.
 * Registers ActivityLifecycleCallbacks before the game's Application.onCreate().
 */
public final class Gr26pInitProvider extends ContentProvider {
    private static final String TAG = "GR26P";

    private static final String[] IGNORED_ACTIVITY_PREFIXES = new String[] {
        "com.google.android.gms.",
        "com.applovin.",
        "com.unity3d.services.ads.",
        "com.unity3d.ads.",
        "com.android.billingclient.",
        "com.facebook.ads.",
        "com.ironsource.",
        "com.chartboost.",
        "com.vungle.",
        "com.bytedance.sdk.",
        "com.mbridge.",
        "com.inmobi."
    };

    private static final Object LOCK = new Object();
    private static boolean sRegistered = false;
    private static final WeakHashMap<Activity, Gr26pController> CONTROLLERS =
        new WeakHashMap<Activity, Gr26pController>();

    @Override
    public boolean onCreate() {
        Context ctx = getContext();
        if (ctx == null) {
            Log.w(TAG, "InitProvider context is null; bridge not installed.");
            return false;
        }
        Context appCtx = ctx.getApplicationContext();
        if (!(appCtx instanceof Application)) {
            Log.w(TAG, "Application context unavailable; bridge not installed.");
            return false;
        }
        synchronized (LOCK) {
            if (sRegistered) {
                return true;
            }
            sRegistered = true;
        }
        ((Application) appCtx).registerActivityLifecycleCallbacks(new LifecycleHook());
        Log.i(TAG, "GR26P input bridge lifecycle hook registered.");
        return true;
    }

    private static boolean isIgnoredActivity(Activity activity) {
        String name = activity.getClass().getName();
        for (int i = 0; i < IGNORED_ACTIVITY_PREFIXES.length; i++) {
            if (name.startsWith(IGNORED_ACTIVITY_PREFIXES[i])) {
                return true;
            }
        }
        return false;
    }

    private static final class LifecycleHook implements Application.ActivityLifecycleCallbacks {
        @Override
        public void onActivityCreated(Activity activity, Bundle savedInstanceState) {
            // Attach on resume so DecorView and Window callback are initialized by Unity/super.
        }

        @Override
        public void onActivityStarted(Activity activity) {
        }

        @Override
        public void onActivityResumed(Activity activity) {
            if (isIgnoredActivity(activity)) {
                return;
            }
            Gr26pController ctrl = CONTROLLERS.get(activity);
            if (ctrl == null) {
                ctrl = new Gr26pController(activity);
                CONTROLLERS.put(activity, ctrl);
            }
            ctrl.attach();
            ctrl.onResume();
        }

        @Override
        public void onActivityPaused(Activity activity) {
            Gr26pController ctrl = CONTROLLERS.get(activity);
            if (ctrl != null) {
                ctrl.onPause();
            }
        }

        @Override
        public void onActivityStopped(Activity activity) {
        }

        @Override
        public void onActivitySaveInstanceState(Activity activity, Bundle outState) {
        }

        @Override
        public void onActivityDestroyed(Activity activity) {
            Gr26pController ctrl = CONTROLLERS.remove(activity);
            if (ctrl != null) {
                ctrl.detach();
            }
        }
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] selectionArgs, String sortOrder) {
        return null;
    }

    @Override
    public String getType(Uri uri) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
