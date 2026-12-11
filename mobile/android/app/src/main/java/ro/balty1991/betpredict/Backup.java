package ro.balty1991.betpredict;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Copia de rezervă automată scrisă ca fișier vizibil:
 *  - Android 10+: Descărcări/BetPredict (MediaStore, fără permisiuni; rămâne după dezinstalare).
 *  - Android 7–9: folderul aplicației (Android/data/…/files/Documents), fără permisiuni.
 * „betpredict-auto.json” = ultima copie; „betpredict-auto-AAAA-LL-ZZ.json” = câte una pe zi, ultimele 7.
 */
final class Backup {
    private static final String REL = Environment.DIRECTORY_DOWNLOADS + "/BetPredict/";
    private static final String LATEST = "betpredict-auto.json";
    private static final String PREFIX = "betpredict-auto-";
    private static final int KEEP = 7;

    private Backup() {}

    static String save(Context c, String json, String day) throws Exception {
        byte[] b = json.getBytes(StandardCharsets.UTF_8);
        String dated = day != null && day.matches("\\d{4}-\\d{2}-\\d{2}") ? PREFIX + day + ".json" : null;
        if (Build.VERSION.SDK_INT >= 29) {
            write29(c, LATEST, b);
            if (dated != null) { write29(c, dated, b); prune29(c); }
            return "Descărcări/BetPredict";
        }
        File dir = c.getExternalFilesDir(Environment.DIRECTORY_DOCUMENTS);
        if (dir == null) dir = new File(c.getFilesDir(), "backup");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("nu pot crea folderul");
        writeFile(new File(dir, LATEST), b);
        if (dated != null) {
            writeFile(new File(dir, dated), b);
            File[] old = dir.listFiles((d, n) -> n.startsWith(PREFIX) && n.endsWith(".json"));
            if (old != null && old.length > KEEP) {
                Arrays.sort(old, (x, y) -> y.getName().compareTo(x.getName()));
                for (int i = KEEP; i < old.length; i++) //noinspection ResultOfMethodCallIgnored
                    old[i].delete();
            }
        }
        return dir.getAbsolutePath();
    }

    private static void writeFile(File f, byte[] b) throws Exception {
        try (FileOutputStream o = new FileOutputStream(f, false)) { o.write(b); }
    }

    @androidx.annotation.RequiresApi(29)
    private static void write29(Context c, String name, byte[] b) throws Exception {
        ContentResolver r = c.getContentResolver();
        Uri col = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        Uri u = null;
        try (Cursor q = r.query(col, new String[] { MediaStore.MediaColumns._ID },
                MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.DISPLAY_NAME + "=?",
                new String[] { REL, name }, null)) {
            if (q != null && q.moveToFirst()) u = ContentUris.withAppendedId(col, q.getLong(0));
        }
        if (u == null) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, REL);
            u = r.insert(col, v);
            if (u == null) throw new Exception("nu pot crea fișierul în Descărcări");
        }
        try (OutputStream o = r.openOutputStream(u, "wt")) {
            if (o == null) throw new Exception("nu pot scrie în Descărcări");
            o.write(b);
        }
    }

    @androidx.annotation.RequiresApi(29)
    private static void prune29(Context c) {
        ContentResolver r = c.getContentResolver();
        Uri col = MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        List<Long> ids = new ArrayList<>();
        try (Cursor q = r.query(col, new String[] { MediaStore.MediaColumns._ID },
                MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?",
                new String[] { REL, PREFIX + "%" }, MediaStore.MediaColumns.DISPLAY_NAME + " DESC")) {
            while (q != null && q.moveToNext()) ids.add(q.getLong(0));
        } catch (Exception ignored) { return; }
        for (int i = KEEP; i < ids.size(); i++) {
            try { r.delete(ContentUris.withAppendedId(col, ids.get(i)), null, null); } catch (Exception ignored) { }
        }
    }
}
