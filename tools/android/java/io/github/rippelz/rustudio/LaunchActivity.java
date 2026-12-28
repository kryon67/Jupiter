package io.github.rippelz.rustudio;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.ProgressBar;

// Prepare the resource tree before starting NativeActivity. Rust needs the
// finished files during startup, so never race extraction against android_main.
public final class LaunchActivity extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(new ProgressBar(this));
        new Thread(() -> {
            RustudioActivity.extractBundledResources(getApplicationContext());
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                startActivity(new Intent(this, RustudioActivity.class)
                        .setAction(Intent.ACTION_MAIN));
                finish();
            });
        }, "prepare-resources").start();
    }
}
