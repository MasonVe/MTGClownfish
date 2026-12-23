package tabletop.android;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.util.Log;

import forge.gui.GuiBase;
import tabletop.bridge.BridgeMain;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.function.Consumer;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * The rules engine, running inside the app: the same bridge the desktop app starts as a separate Java program. The page
 * reaches it on 127.0.0.1:7777, which nothing outside the phone can.
 */
final class Engine {
    private static final String TAG = "Clownfish";
    private static boolean started;

    private Engine() { }

    /** Start it, once per run of the app: the screen can be closed and reopened while a game goes on. */
    static synchronized void start(final Context app, final Consumer<String> failed) {
        if (started) return;
        started = true;
        // Forge reads card scripts recursively and the AI searches deeply: more stack than a thread's usual 1 MB
        new Thread(null, () -> {
            try {
                run(app);
            } catch (final Throwable t) {
                Log.e(TAG, "the engine didn't start", t);
                failed.accept(String.valueOf(t));
            }
        }, "engine-start", 16L << 20).start();
    }

    private static void run(final Context app) throws Exception {
        final File files = app.getFilesDir();
        final File data = new File(files, "engine");
        unpack(app, data);
        // Forge keeps preferences and decks under the home folder, which Android leaves blank
        System.setProperty("user.home", files.getAbsolutePath());
        System.setProperty("java.io.tmpdir", app.getCacheDir().getAbsolutePath());
        System.setProperty("bridge.logs", new File(files, "logs").getAbsolutePath());
        System.setProperty("forge.assets", data.getAbsolutePath());
        // test hooks (bots playing bots) in debug builds only
        if ((app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) System.setProperty("bridge.dev", "true");
        // Forge's own phone settings: a lighter AI search than a PC's
        GuiBase.setIsAndroid(true);
        BridgeMain.main(new String[0]);
        Log.i(TAG, "engine ready, " + (Runtime.getRuntime().maxMemory() >> 20) + " MB allowed");
    }

    /** Card scripts and formats out of the APK, the first time and after each update: Forge wants real files. */
    private static void unpack(final Context app, final File to) throws Exception {
        final long version = app.getPackageManager().getPackageInfo(app.getPackageName(), 0).lastUpdateTime;
        final File stamp = new File(to, ".version");
        if (stamp.isFile() && new String(Files.readAllBytes(stamp.toPath())).equals(String.valueOf(version))) return;
        delete(to);
        final String root = to.getCanonicalPath() + File.separator;
        final byte[] buffer = new byte[1 << 16];
        try (InputStream raw = app.getAssets().open("engine.zip"); ZipInputStream zip = new ZipInputStream(raw)) {
            for (ZipEntry e; (e = zip.getNextEntry()) != null; ) {
                final File out = new File(to, e.getName());
                if (!out.getCanonicalPath().startsWith(root)) throw new IOException("bad path in engine.zip: " + e.getName());
                if (e.isDirectory()) continue;
                out.getParentFile().mkdirs();
                try (OutputStream o = new FileOutputStream(out)) {
                    for (int n; (n = zip.read(buffer)) > 0; ) o.write(buffer, 0, n);
                }
            }
        }
        // written last, so an unpacking cut short starts over
        Files.write(stamp.toPath(), String.valueOf(version).getBytes());
    }

    private static void delete(final File f) {
        final File[] in = f.listFiles();
        if (in != null) for (final File c : in) delete(c);
        f.delete();
    }
}
