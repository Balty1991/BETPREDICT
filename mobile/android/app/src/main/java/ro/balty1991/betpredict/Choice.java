package ro.balty1991.betpredict;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * „Câte bilete vrei” (Setări), aplicat la notificări. Site-ul trimite aici treptele limitate ({"acca_super:s50": 1, …});
 * serverul pune pe fiecare anunț treapta biletului (`tier`) și biletele cu care își împarte locurile (`group`, în ordine).
 * Aceeași regulă ca în site (frontend/src/lib/counts.ts): întâi cele jucate, apoi în ordinea apariției, până la numărul ales.
 */
final class Choice {
    private Choice() {}

    /** Id-urile biletelor marcate „Îl joc”, din copia salvată de site. */
    static Set<String> played(String payload) {
        Set<String> out = new HashSet<>();
        try {
            JSONArray ts = new JSONObject(payload).optJSONArray("tickets");
            for (int i = 0; ts != null && i < ts.length(); i++) {
                JSONObject t = ts.optJSONObject(i);
                if (t == null || !t.optBoolean("followed")) continue;
                out.add(t.optString("id"));
                if (!t.isNull("played_as")) out.add(t.optString("played_as"));  // „L-am jucat altfel”: copia are alt id
            }
        } catch (Exception ignored) { /* fără copie: niciun bilet jucat */ }
        return out;
    }

    /** Biletul nu se vede în aplicație după alegerea din Setări. Fără treaptă sau fără limită se vede mereu. */
    static boolean hidden(JSONObject a, JSONObject counts, Set<String> played) {
        String tier = a.optString("tier"), id = a.optString("tid");
        if (tier.isEmpty() || !counts.has(tier) || played.contains(id)) return false;
        if (a.optBoolean("test")) return true;  // bilet de probă pe o cotă limitată
        int want = counts.optInt(tier, Integer.MAX_VALUE), ahead = 0;
        boolean passed = false;
        JSONArray g = a.optJSONArray("group");
        for (int i = 0; g != null && i < g.length(); i++) {
            String x = g.optString(i);
            if (x.equals(id)) passed = true;
            else if (played.contains(x) || !passed) ahead++;
        }
        return ahead >= want;
    }

    /** Bilet din afara listei „Ce joc azi” (`other`), pe care nu l-am pus: câștigul lui nu mă privește. La cele puse,
     *  „mai lipsește un meci” vine din copia mea, cu suma reală (Checker.lastLegs), deci anunțul serverului e în plus. */
    static boolean notMine(JSONObject a, Set<String> played) {
        boolean put = played.contains(a.optString("tid"));
        return a.optBoolean("other") && !put || put && a.optString("id").startsWith("one-");
    }

    /** „Ce joc azi” refăcut doar din biletele alese; fără limite rămâne cel scris de server. */
    static JSONObject plan(JSONObject a, JSONObject counts, Set<String> played) throws JSONException {
        JSONArray pool = a.optJSONArray("pool"), slots = a.optJSONArray("slots");
        if (pool == null || slots == null || counts.length() == 0) return a;
        JSONArray lines = new JSONArray();
        Set<Long> used = new HashSet<>();
        double left = a.optDouble("left", 0), sum = 0;
        for (int s = 0; s < slots.length(); s++) {
            int n = slots.optInt(s);
            for (int i = 0; n > 0 && i < pool.length(); i++) {
                JSONObject x = pool.optJSONObject(i);
                if (x == null || x.optInt("slot", -1) != s || x.optDouble("lei") > left || hidden(x, counts, played)) continue;
                List<Long> ids = new ArrayList<>();
                JSONArray m = x.optJSONArray("m");
                boolean common = false;
                for (int k = 0; m != null && k < m.length(); k++) { ids.add(m.optLong(k)); common |= used.contains(m.optLong(k)); }
                if (common) continue;
                used.addAll(ids);
                lines.put(x.optString("line"));
                left -= x.optDouble("lei");
                sum += x.optDouble("lei");
                n--;
            }
        }
        JSONObject out = new JSONObject(a.toString());
        out.put("lines", lines);
        if (lines.length() == 0) {
            out.put("title", "Azi mai bine sari peste");
            out.put("text", "Niciunul din biletele alese de tine nu trece de pragul de valoare. Banii rămân pentru altă zi.");
        } else {
            long lei = Math.round(sum);
            out.put("title", "Ce joc azi: " + (lines.length() == 1 ? "1 bilet" : lines.length() + " bilete") + ", " + (lei == 1 ? "1 leu" : lei + " lei"));
        }
        return out;
    }
}
