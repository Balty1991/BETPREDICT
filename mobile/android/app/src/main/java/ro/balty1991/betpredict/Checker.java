package ro.balty1991.betpredict;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.Date;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Verificarea propriu-zisă: citește JSON-urile publice ale site-ului (aceleași pe care le afișează aplicația),
 * le compară cu ce a văzut data trecută și afișează notificări locale. Fără server și fără cont:
 * tot ce se publică pe GitHub Pages ajunge pe telefon la următoarea verificare (WorkManager, ~30 min).
 */
final class Checker {
    static final String BASE = "https://balty1991.github.io/BETPREDICT/";
    static final String STATE = "bp_notify_state";
    private static final TimeZone RO = TimeZone.getTimeZone("Europe/Bucharest");

    static final class Result {
        boolean ok;
        boolean seeded;
        boolean skippedQuiet;
        boolean unchanged;
        int newTickets, won, lost, pyramid, daily, weekly;
        String error;

        JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("ok", ok).put("seeded", seeded).put("skippedQuiet", skippedQuiet).put("unchanged", unchanged)
                    .put("newTickets", newTickets).put("won", won).put("lost", lost).put("pyramid", pyramid).put("daily", daily).put("weekly", weekly);
                if (error != null) o.put("error", error);
            } catch (Exception ignored) {}
            return o;
        }
    }

    private Checker() {}

    static synchronized Result run(Context c, boolean manual) {
        Result r = new Result();
        SharedPreferences st = c.getSharedPreferences(STATE, Context.MODE_PRIVATE);
        boolean seeded = st.getBoolean("seeded", false);
        try {
            if (seeded && !manual && NotifyPrefs.get(c, NotifyPrefs.QUIET) && quietNow()) {
                // Noaptea nu deranjăm: nimic nu se marchează „văzut”, deci totul vine dimineață.
                r.ok = true;
                r.skippedQuiet = true;
                return r;
            }

            if (seeded) valueAlerts(c, st);
            if (seeded) lateValueAlerts(c, st);
            if (seeded) legAlerts(c, st);

            // 1) Anunțurile zilei, gata scrise de server (api/notify.json, câțiva KB): ce joc azi, bilete câștigate, piramida.
            Fetched h = fetch("api/notify.json", seeded ? st.getString("etag_notify", null) : null);
            SharedPreferences.Editor ed = st.edit();
            if (h.notModified) {
                r.unchanged = true;
            } else {
                JSONObject next = new JSONObject();
                List<JSONObject> fresh = unseen(new JSONObject(h.body), parseState(st.getString("notify_seen", "{}")), isoNow(),
                    System.currentTimeMillis() / 86_400_000L, next);
                if (seeded && !fresh.isEmpty()) {
                    JSONObject counts = NotifyPrefs.counts(c);
                    Set<String> played = Choice.played(c.getSharedPreferences("betpredict_mine", Context.MODE_PRIVATE).getString("payload", "{}"));
                    for (JSONObject i : fresh) if (!Choice.notMine(i, played) && !Choice.hidden(i, counts, played)) announce(c, r, Choice.plan(i, counts, played));
                }
                ed.putString("notify_seen", next.toString());
                if (h.etag != null) ed.putString("etag_notify", h.etag); else ed.remove("etag_notify");
            }
            // stările vechi (istoricul întreg de bilete) nu mai sunt folosite
            ed.remove("seg_seen").remove("tickets").remove("one_left").remove("etag_history").remove("daily_day").remove("morning_day").remove("summary_day");

            // 2) Raportul săptămânii (api/report/weekly.json, betpredict.report.weekly.v1): o notificare per săptămână.
            //    Verificat cel mult o dată la 2 ore; lipsa fișierului (404) nu e o eroare.
            if (NotifyPrefs.get(c, NotifyPrefs.WEEKLY) && System.currentTimeMillis() - st.getLong("weekly_checked", 0) > 2 * 3600_000L) {
                ed.putLong("weekly_checked", System.currentTimeMillis());
                try {
                    JSONObject w = new JSONObject(fetch("api/report/weekly.json", null).body);
                    String key = w.optString("week", w.optString("generated_at", ""));
                    if (!key.isEmpty() && !key.equals(st.getString("weekly_key", ""))) {
                        if (seeded) {
                            r.weekly = 1;
                            List<String> lines = new ArrayList<>();
                            JSONArray hl = w.optJSONArray("highlights");
                            for (int i = 0; hl != null && i < hl.length(); i++) lines.add(hl.optString(i));
                            String text = w.optString("headline", "");
                            if (text.isEmpty()) text = weeklySummary(w);
                            Notifier.show(c, NotifyPrefs.WEEKLY, 6001, "Raportul săptămânii" + (w.has("week") ? " · " + w.optString("week") : ""),
                                text, lines.isEmpty() ? null : prepend(text, lines), "#/statistici");
                        }
                        ed.putString("weekly_key", key);
                    }
                } catch (Exception notPublished) {
                    // încă nu există raportul (404) sau rețea: încercăm mai târziu
                }
            }

            ed.putBoolean("seeded", true);
            ed.putLong("last_check", System.currentTimeMillis());
            ed.remove("last_error");
            ed.apply();
            r.seeded = !seeded;
            r.ok = true;
        } catch (Exception e) {
            r.ok = false;
            r.error = e.getClass().getSimpleName() + ": " + e.getMessage();
            st.edit().putString("last_error", r.error).putLong("last_error_at", System.currentTimeMillis()).apply();
        }
        return r;
    }

    /** Anunțurile încă valabile care n-au mai fost arătate; în `next` rămân id-urile de ținut minte, 7 zile
     *  (un anunț care lipsește o dată din listă și revine nu se arată de două ori). */
    static List<JSONObject> unseen(JSONObject doc, JSONObject seen, String now, long day, JSONObject next) throws JSONException {
        List<JSONObject> out = new ArrayList<>();
        for (Iterator<String> it = seen.keys(); it.hasNext(); ) {
            String k = it.next();
            if (seen.optLong(k) >= day - 7) next.put(k, seen.optLong(k));
        }
        JSONArray arr = doc.optJSONArray("items");
        for (int i = 0; arr != null && i < arr.length(); i++) {
            JSONObject a = arr.optJSONObject(i);
            String id = a == null ? "" : a.optString("id");
            if (id.isEmpty()) continue;
            next.put(id, day);
            if (!seen.has(id) && a.optString("until", "9999").compareTo(now) > 0) out.add(a);
        }
        return out;
    }

    private static void announce(Context c, Result r, JSONObject a) {
        String ch = a.optString("id").startsWith("one-") ? NotifyPrefs.CASHOUT : a.optString("ch");
        if (!Arrays.asList(NotifyPrefs.TYPES).contains(ch) || !NotifyPrefs.get(c, ch)) return;
        List<String> lines = new ArrayList<>();
        JSONArray ls = a.optJSONArray("lines");
        for (int i = 0; ls != null && i < ls.length(); i++) lines.add(ls.optString(i));
        String text = a.optString("text");
        if (lines.size() == 1) text = lines.get(0);
        // Android nu lasă schimbată importanța unui canal deja creat, iar „daily” era mut: „Ce joc azi” are canalul lui
        Notifier.show(c, NotifyPrefs.DAILY.equals(ch) ? Notifier.PLAN : ch, 10_000 + (a.optString("id").hashCode() & 0xFFFFFF),
            a.optString("title"), text, lines, a.optString("url", "#/"));
        switch (ch) {
            case NotifyPrefs.TICKETS_NEW: r.newTickets++; break;
            case NotifyPrefs.CASHOUT:
            case NotifyPrefs.TICKETS_WON: r.won++; break;
            case NotifyPrefs.TICKETS_LOST: r.lost++; break;
            case NotifyPrefs.PYRAMID: r.pyramid++; break;
            case NotifyPrefs.DAILY: r.daily++; break;
            default: break;
        }
    }

    private static String isoNow() {
        java.text.SimpleDateFormat f = new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date());
    }

    /** Superbet peste prețul corect Pinnacle (≥ 5%). Doar când pipeline-ul a pornit notificările (push_enabled:
     *  istoricul alertelor decontate are ROI ≥ 0 pe destule cazuri). Fiecare alertă o singură dată. */
    static void valueAlerts(Context c, SharedPreferences st) {
        try {
            if (!NotifyPrefs.get(c, NotifyPrefs.TICKETS_NEW)) return;
            JSONObject doc = new JSONObject(fetch("api/alerts/value.json", null).body);
            if (!doc.optBoolean("push_enabled", false)) return;
            JSONArray arr = doc.optJSONArray("alerts");
            String seen = st.getString("va_seen", "");
            StringBuilder nseen = new StringBuilder();
            List<String> lines = new ArrayList<>();
            for (int i = 0; arr != null && i < arr.length(); i++) {
                JSONObject a = arr.optJSONObject(i);
                if (a == null) continue;
                String ko = a.optString("kickoff_utc", "");
                if (!ko.isEmpty() && ko.compareTo(isoNow()) <= 0) continue; // meciul a început
                String id = a.optLong("match_id") + "|" + a.optString("market") + "|" + a.optString("outcome");
                nseen.append(id).append(';');
                if (seen.contains(id + ";")) continue;
                lines.add(a.optString("home") + " – " + a.optString("away") + ": " + a.optString("label", a.optString("outcome"))
                    + " @" + odds(a.optDouble("superbet")) + " (+" + Math.round(a.optDouble("value") * 100) + "%)");
            }
            st.edit().putString("va_seen", nseen.toString()).apply();
            if (lines.isEmpty()) return;
            Notifier.show(c, NotifyPrefs.TICKETS_NEW, 7101, lines.size() == 1 ? "Valoare pe Superbet" : lines.size() + " cote cu valoare pe Superbet",
                lines.get(0), lines, "#/predictii");
        } catch (Exception ignored) {
            // fișier lipsă sau rețea: următoarea verificare
        }
    }

    /** „Valoare în ultimele 3 ore”: Superbet ≥ 8% peste prețul corect Pinnacle, cu cel mult 3 ore înainte de start
     *  (api/alerts/late_value.json). Fiecare selecție o singură dată; meciurile începute nu mai notifică. */
    static void lateValueAlerts(Context c, SharedPreferences st) {
        try {
            if (!NotifyPrefs.get(c, NotifyPrefs.TICKETS_NEW)) return;
            JSONObject doc = new JSONObject(fetch("api/alerts/late_value.json", null).body);
            JSONArray arr = doc.optJSONArray("alerts");
            String now = isoNow();
            String seen = st.getString("lv_seen", "");
            StringBuilder nseen = new StringBuilder();
            List<String> lines = new ArrayList<>();
            for (int i = 0; arr != null && i < arr.length(); i++) {
                JSONObject a = arr.optJSONObject(i);
                if (a == null || a.optString("kickoff_utc", "").compareTo(now) <= 0) continue;
                String id = a.optLong("match_id") + "|" + a.optString("market") + "|" + a.optString("outcome");
                nseen.append(id).append(';');
                if (seen.contains(id + ";")) continue;
                lines.add(hhmm(a.optString("kickoff_utc")) + " " + a.optString("home") + " – " + a.optString("away") + ": "
                    + a.optString("label", a.optString("outcome")) + " @" + odds(a.optDouble("superbet"))
                    + " (corect " + odds(a.optDouble("fair")) + ", +" + Math.round(a.optDouble("edge") * 100) + "%)");
            }
            // o alertă rămâne în listă până la start, deci ajunge să ținem minte doar lista curentă
            st.edit().putString("lv_seen", nseen.toString()).apply();
            if (lines.isEmpty()) return;
            Notifier.show(c, NotifyPrefs.TICKETS_NEW, 7151, lines.size() == 1 ? "Valoare în ultimele 3 ore" : lines.size() + " cote cu valoare înainte de start",
                lines.get(0), lines, "#/");
        } catch (Exception ignored) {
            // fișier lipsă sau rețea: următoarea verificare
        }
    }

    /** Biletele marcate „Îl joc” (copia nativă, scrisă de aplicație) față de cotele de acum: o selecție la care șansa a scăzut
     *  mult înainte de meci se anunță o singură dată. Aceeași regulă ca în aplicație (lib/legWatch.ts). */
    static void legAlerts(Context c, SharedPreferences st) {
        try {
            boolean legs = NotifyPrefs.get(c, NotifyPrefs.LEGS), cash = NotifyPrefs.get(c, NotifyPrefs.CASHOUT);
            if (!legs && !cash) return;
            String mine = c.getSharedPreferences("betpredict_mine", Context.MODE_PRIVATE).getString("payload", null);
            if (mine == null) return;
            JSONObject doc = new JSONObject(fetch("api/leg_watch.json", null).body), seen = parseState(st.getString("legs_seen", "{}")), next = new JSONObject();
            if (cash) for (String[] a : lastLegs(new JSONObject(mine), doc, parseState(st.getString("last_seen", "{}")), isoNow(), System.currentTimeMillis() / 86_400_000L, st))
                Notifier.show(c, NotifyPrefs.CASHOUT, 7401 + (a[0].hashCode() & 0xFFFF), a[1], a[2], null, "#/bilete?bilet=" + a[0]);
            if (!legs) return;
            List<String> lines = changed(new JSONObject(mine), doc, seen, isoNow(), System.currentTimeMillis() / 86_400_000L, next);
            st.edit().putString("legs_seen", next.toString()).apply();
            if (lines.isEmpty()) return;
            Notifier.show(c, NotifyPrefs.LEGS, 7301, lines.size() == 1 ? "S-a schimbat ceva la un bilet al tău" : "S-au schimbat " + lines.size() + " selecții de pe biletele tale",
                lines.get(0), lines, "#/");  // pe Acasă apar toate biletele atinse, cu legătură la fiecare
        } catch (Exception ignored) {
            // fișier lipsă sau rețea: următoarea verificare
        }
    }

    /** Biletele mele la care restul a intrat și mai e un singur meci, neînceput: [id, titlu, text], o singură dată pe bilet.
     *  Aceeași regulă ca în aplicație (lib/lastLeg.ts); rezultatele vin și din „res”, fiindcă pe telefon se scriu doar când deschizi aplicația. */
    static List<String[]> lastLegs(JSONObject mine, JSONObject doc, JSONObject seen, String now, long day, SharedPreferences st) throws JSONException {
        List<String[]> out = new ArrayList<>();
        JSONObject res = doc.optJSONObject("res"), next = new JSONObject();
        JSONArray ts = mine.optJSONArray("tickets");
        if (res == null || ts == null) return out;
        for (Iterator<String> it = seen.keys(); it.hasNext(); ) {
            String k = it.next();
            if (seen.optLong(k) >= day - 10) next.put(k, seen.optLong(k));
        }
        for (int i = 0; i < ts.length(); i++) {
            JSONObject t = ts.optJSONObject(i), left = null;
            JSONArray legs = t == null ? null : t.optJSONArray("legs");
            if (legs == null || legs.length() < 2 || !"pending".equals(t.optString("status", "pending")) || has(t, "cashout_lei") || has(t, "hedge")
                || has(t, "pyr_step") || "pyramid".equals(t.optString("kind"))) continue;
            double stake = has(t, "stake_lei") ? t.optDouble("stake_lei") : t.optDouble("stake", 0), pays = t.optDouble("total_odds", 0), bonus = t.optDouble("superbonus", 0);
            int open = 0;
            boolean lost = false;
            for (int j = 0; j < legs.length(); j++) {
                JSONObject l = legs.optJSONObject(j);
                String r = has(l, "result") ? l.optString("result") : res.optString(legKey(l), "");
                if (r.isEmpty()) { open++; left = l; }
                else if ("void".equals(r)) pays /= Math.max(1, l.optDouble("odds", 1));
                else if (!"won".equals(r) && !"half_won".equals(r)) lost = true;
            }
            String id = t.optString("id");
            if (lost || open != 1 || !(stake > 0) || next.has(id) || left.optString("kickoff_utc", "").compareTo(now) <= 0) continue;
            next.put(id, day);
            if (bonus > 1) bonus /= 100;
            out.add(new String[] {id, "Mai ai un singur meci: " + left.optString("home") + " – " + left.optString("away") + ", " + hhmm(left.optString("kickoff_utc")),
                "Dacă iese, iei cam " + Math.round(stake * (pays + bonus * (pays - 1))) + " lei. Atinge ca să vezi cât poți pune contra."});
        }
        if (st != null) st.edit().putString("last_seen", next.toString()).apply();
        return out;
    }

    private static boolean has(JSONObject o, String k) { return o.has(k) && !o.isNull(k); }

    /** Cheia selecției, ca în api/leg_watch.json: meci|piață|linie|selecție. */
    private static String legKey(JSONObject l) {
        double line = l.optDouble("line", 0);
        String ln = Double.isNaN(line) || line == 0 ? "0" : line == Math.rint(line) ? String.valueOf((long) line) : String.valueOf(line);
        return l.optLong("match_id") + "|" + l.optString("market") + "|" + ln + "|" + l.optString("selection");
    }

    static List<String> changed(JSONObject mine, JSONObject doc, JSONObject seen, String now, long day, JSONObject next) throws JSONException {
        List<String> out = new ArrayList<>();
        for (Iterator<String> it = seen.keys(); it.hasNext(); ) {
            String k = it.next();
            if (seen.optLong(k) >= day - 3) next.put(k, seen.optLong(k));
        }
        String at = doc.optString("generated_at");
        JSONObject odds = doc.optJSONObject("odds");
        JSONArray ts = mine.optJSONArray("tickets");
        if (odds == null || ts == null || ageMinutes(at) > 150) return out;
        double drop = doc.optDouble("drop", 0.05);
        for (int i = 0; i < ts.length(); i++) {
            JSONObject t = ts.optJSONObject(i);
            JSONArray legs = t == null ? null : t.optJSONArray("legs");
            if (legs == null || !"pending".equals(t.optString("status", "pending"))) continue;
            boolean lost = false;
            for (int j = 0; j < legs.length(); j++) lost |= "lost".equals(legs.optJSONObject(j).optString("result"));
            for (int j = 0; !lost && j < legs.length(); j++) {
                JSONObject l = legs.optJSONObject(j);
                double took = l.optDouble("odds", 0);
                String key = legKey(l);
                double cur = odds.optDouble(key, 0);
                if (!l.isNull("result") || l.optString("kickoff_utc", "").compareTo(now) <= 0 || !(took > 1) || !(cur > took)) continue;
                double p = l.optDouble("p", 0), was = Math.min(0.97, p * took > 0.8 && p * took < 1.1 ? p : 0.945 / took), chance = was * took / cur;
                if (was - chance < drop || next.has(key)) continue;
                next.put(key, day);
                out.add(hhmm(l.optString("kickoff_utc")) + " " + l.optString("home") + " – " + l.optString("away") + ", " + l.optString("label") + ": șansa "
                    + Math.round(was * 100) + "% → " + Math.round(chance * 100) + "%");
            }
        }
        return out;
    }

    private static long ageMinutes(String iso) {
        try {
            SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
            f.setTimeZone(TimeZone.getTimeZone("UTC"));
            return (System.currentTimeMillis() - f.parse(iso).getTime()) / 60_000L;
        } catch (Exception e) {
            return Long.MAX_VALUE;
        }
    }

    private static String hhmm(String iso) {
        try {
            SimpleDateFormat in = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
            in.setTimeZone(TimeZone.getTimeZone("UTC"));
            SimpleDateFormat out = new SimpleDateFormat("HH:mm", Locale.US);
            out.setTimeZone(RO);
            return out.format(in.parse(iso));
        } catch (Exception e) {
            return "";
        }
    }

    // ---- formatare ----

    private static String weeklySummary(JSONObject w) {
        JSONObject s = w.optJSONObject("summary");
        JSONObject p = s != null ? s.optJSONObject("predictions") : null;
        if (p == null) return "Bilanțul Robotului pentru săptămâna trecută e gata.";
        StringBuilder b = new StringBuilder();
        if (p.has("n")) b.append(p.optInt("n")).append(" predicții");
        if (p.has("winrate")) b.append(b.length() > 0 ? " · " : "").append("rată ").append(Math.round(p.optDouble("winrate") * 100)).append("%");
        if (p.has("roi")) b.append(b.length() > 0 ? " · " : "").append("ROI ").append(String.format(Locale.US, "%+.1f%%", p.optDouble("roi") * 100));
        return b.length() > 0 ? b.toString() : "Bilanțul Robotului pentru săptămâna trecută e gata.";
    }

    private static List<String> prepend(String first, List<String> rest) {
        List<String> out = new ArrayList<>();
        out.add(first);
        out.addAll(rest);
        return out;
    }

    private static String odds(double o) {
        if (o >= 100) return String.valueOf(Math.round(o));
        return String.format(Locale.US, "%.2f", o);
    }

    // ---- timp ----

    /** Ore de liniște: 23:00–08:00, ora României. */
    static boolean quietNow() {
        int h = Calendar.getInstance(RO).get(Calendar.HOUR_OF_DAY);
        return h >= 23 || h < 8;
    }

    // ---- rețea ----

    static final class Fetched {
        String body;
        String etag;
        boolean notModified;
    }

    static Fetched fetch(String path, String etag) throws IOException {
        HttpURLConnection con = (HttpURLConnection) new URL(BASE + path).openConnection();
        con.setConnectTimeout(15000);
        con.setReadTimeout(20000);
        con.setRequestProperty("User-Agent", "BetPredictApp/" + BuildConfig.VERSION_NAME + " (Android)");
        con.setRequestProperty("Accept", "application/json");
        if (etag != null) con.setRequestProperty("If-None-Match", etag);
        else con.setUseCaches(false);
        try {
            int code = con.getResponseCode();
            Fetched f = new Fetched();
            if (code == HttpURLConnection.HTTP_NOT_MODIFIED) { f.notModified = true; return f; }
            if (code != 200) throw new IOException("HTTP " + code + " pentru " + path);
            try (InputStream in = con.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                f.body = new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
            f.etag = con.getHeaderField("ETag");
            return f;
        } finally {
            con.disconnect();
        }
    }

    private static JSONObject parseState(String s) {
        try { return new JSONObject(s); } catch (Exception e) { return new JSONObject(); }
    }
}
