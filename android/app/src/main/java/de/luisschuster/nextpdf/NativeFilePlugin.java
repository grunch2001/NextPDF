package de.luisschuster.nextpdf;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The PDF the app works on (src/platform/index.ts). Files come as content:// URIs: from another
 * app ("Öffnen mit", ACTION_VIEW / ACTION_EDIT), or from the system file picker. The page saves
 * by writing the whole file back into the same URI; if the other app gave read access only, it
 * learns that (code READ_ONLY) before anything is written and offers "Speichern unter".
 *
 * File contents do not cross the bridge as one large string: reading copies the document into
 * the cache, which the page fetches through Capacitor's local server; writing collects the bytes
 * in a cache file in pieces, then copies that file into the document.
 */
@CapacitorPlugin(name = "NativeFile")
public class NativeFilePlugin extends Plugin {

    private static final String TRANSFER_DIR = "transfer";
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    /** The file the app was started with, handed out once. */
    private JSObject initial;

    @Override
    public void load() {
        File[] old = transferDir().listFiles();
        if (old != null) for (File f : old) f.delete();
        initial = infoFromIntent(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        JSObject info = infoFromIntent(intent);
        if (info != null) notifyListeners("open", info, true);
    }

    /** The document of a VIEW/EDIT intent, null for other intents (e.g. the launcher). */
    private JSObject infoFromIntent(Intent intent) {
        if (intent == null) return null;
        String action = intent.getAction();
        if (!Intent.ACTION_VIEW.equals(action) && !Intent.ACTION_EDIT.equals(action)) return null;
        Uri uri = intent.getData();
        if (uri == null) return null;
        // the intent is handled now; a recreated activity must not open it again
        intent.setAction(Intent.ACTION_MAIN);
        boolean persistent = false;
        if ((intent.getFlags() & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0) {
            int mode = intent.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            try {
                getContext().getContentResolver().takePersistableUriPermission(uri, mode);
                persistent = true;
            } catch (SecurityException e) {
                // only for as long as the app runs
            }
        }
        return info(uri, persistent);
    }

    private JSObject info(Uri uri, boolean persistent) {
        JSObject o = new JSObject();
        o.put("uri", uri.toString());
        o.put("name", displayName(uri));
        o.put("persistent", persistent);
        return o;
    }

    private String displayName(Uri uri) {
        String name = null;
        if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            try (Cursor c = getContext().getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                if (c != null && c.moveToFirst() && !c.isNull(0)) name = c.getString(0);
            } catch (Exception e) {
                // some providers do not answer queries
            }
        }
        if (name == null || name.isEmpty()) name = uri.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "Dokument.pdf";
        int slash = name.lastIndexOf('/');
        return slash >= 0 ? name.substring(slash + 1) : name;
    }

    /** Size and modification time, so that the page notices when another app changed the file. */
    private String stampOf(Uri uri) {
        if (ContentResolver.SCHEME_FILE.equals(uri.getScheme())) {
            File f = new File(uri.getPath());
            return f.exists() ? f.lastModified() + ":" + f.length() : null;
        }
        long size = -1;
        long modified = -1;
        try (Cursor c = getContext().getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int s = c.getColumnIndex(OpenableColumns.SIZE);
                int m = c.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED);
                if (s >= 0 && !c.isNull(s)) size = c.getLong(s);
                if (m >= 0 && !c.isNull(m)) modified = c.getLong(m);
            }
        } catch (Exception e) {
            return null;
        }
        // without a modification time the size alone would miss changes of the same length: unknown
        return modified >= 0 && size >= 0 ? modified + ":" + size : null;
    }

    private boolean mayWrite(Uri uri) {
        if (ContentResolver.SCHEME_FILE.equals(uri.getScheme())) return new File(uri.getPath()).canWrite();
        return getContext().checkCallingOrSelfUriPermission(uri, Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED;
    }

    private File transferDir() {
        File dir = new File(getContext().getCacheDir(), TRANSFER_DIR);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private File transferFile(String path) throws IOException {
        File f = new File(path).getCanonicalFile();
        if (!transferDir().getCanonicalFile().equals(f.getParentFile())) throw new IOException("Ungültige Datei");
        return f;
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[256 * 1024];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
    }

    @PluginMethod
    public void initial(PluginCall call) {
        JSObject o = initial != null ? initial : new JSObject();
        initial = null;
        call.resolve(o);
    }

    @PluginMethod
    public void read(PluginCall call) {
        String s = call.getString("uri");
        if (s == null) {
            call.reject("Keine Datei angegeben");
            return;
        }
        Uri uri = Uri.parse(s);
        io.execute(() -> {
            File out = new File(transferDir(), UUID.randomUUID() + ".pdf");
            try (InputStream in = getContext().getContentResolver().openInputStream(uri); OutputStream o = new FileOutputStream(out)) {
                if (in == null) throw new FileNotFoundException();
                copy(in, o);
                JSObject r = new JSObject();
                r.put("file", out.getAbsolutePath());
                String stamp = stampOf(uri);
                if (stamp != null) r.put("stamp", stamp);
                call.resolve(r);
            } catch (SecurityException e) {
                out.delete();
                call.reject("Kein Zugriff mehr auf die Datei. Öffne sie erneut aus der App, in der sie liegt.", "NO_ACCESS");
            } catch (FileNotFoundException e) {
                out.delete();
                call.reject("Die Datei gibt es nicht mehr.", "NOT_FOUND");
            } catch (Exception e) {
                out.delete();
                call.reject("Die Datei konnte nicht gelesen werden: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void append(PluginCall call) {
        String path = call.getString("file");
        String data = call.getString("bodyBase64", "");
        io.execute(() -> {
            try {
                File f = path != null ? transferFile(path) : new File(transferDir(), UUID.randomUUID() + ".part");
                try (OutputStream o = new FileOutputStream(f, true)) {
                    o.write(Base64.decode(data, Base64.DEFAULT));
                }
                JSObject r = new JSObject();
                r.put("file", f.getAbsolutePath());
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Zwischenspeichern fehlgeschlagen: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void write(PluginCall call) {
        String s = call.getString("uri");
        String path = call.getString("file");
        if (s == null || path == null) {
            call.reject("Keine Datei angegeben");
            return;
        }
        Uri uri = Uri.parse(s);
        io.execute(() -> {
            // ask first: opening for writing would already empty the file
            if (!mayWrite(uri)) {
                call.reject("Diese App erlaubt kein Speichern in die Originaldatei.", "READ_ONLY");
                return;
            }
            try (InputStream in = new FileInputStream(transferFile(path)); OutputStream o = openForWrite(uri)) {
                copy(in, o);
            } catch (SecurityException e) {
                call.reject("Diese App erlaubt kein Speichern in die Originaldatei.", "READ_ONLY");
                return;
            } catch (Exception e) {
                call.reject("Die Datei konnte nicht geschrieben werden: " + e.getMessage());
                return;
            }
            JSObject r = new JSObject();
            String stamp = stampOf(uri);
            if (stamp != null) r.put("stamp", stamp);
            call.resolve(r);
        });
    }

    /** "wt" empties the file first; some providers only know "w" (which on most of them empties it as well). */
    private OutputStream openForWrite(Uri uri) throws IOException {
        ContentResolver cr = getContext().getContentResolver();
        OutputStream o;
        try {
            o = cr.openOutputStream(uri, "wt");
        } catch (IllegalArgumentException | UnsupportedOperationException e) {
            o = cr.openOutputStream(uri, "w");
        }
        if (o == null) throw new IOException("Die Datei lässt sich nicht öffnen");
        return o;
    }

    @PluginMethod
    public void stamp(PluginCall call) {
        String s = call.getString("uri");
        io.execute(() -> {
            JSObject r = new JSObject();
            String stamp = s != null ? stampOf(Uri.parse(s)) : null;
            if (stamp != null) r.put("stamp", stamp);
            call.resolve(r);
        });
    }

    @PluginMethod
    public void release(PluginCall call) {
        String path = call.getString("file");
        try {
            if (path != null) transferFile(path).delete();
        } catch (IOException e) {
            // not ours
        }
        call.resolve();
    }

    @PluginMethod
    public void pickOpen(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("application/pdf");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, i, "picked");
    }

    @PluginMethod
    public void pickSave(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("application/pdf");
        i.putExtra(Intent.EXTRA_TITLE, call.getString("name", "Dokument.pdf"));
        startActivityForResult(call, i, "picked");
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        Uri uri = result.getResultCode() == Activity.RESULT_OK && data != null ? data.getData() : null;
        if (uri == null) {
            call.resolve(new JSObject());
            return;
        }
        boolean persistent = false;
        try {
            getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            persistent = true;
        } catch (SecurityException e) {
            try {
                getContext().getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                persistent = true;
            } catch (SecurityException e2) {
                // only for as long as the app runs
            }
        }
        call.resolve(info(uri, persistent));
    }
}
