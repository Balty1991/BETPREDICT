package ro.balty1991.betpredict;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONException;
import org.json.JSONObject;

/** Preferințele de notificare, păstrate nativ ca să le poată citi verificarea din fundal (fără WebView). */
final class NotifyPrefs {
    static final String FILE = "bp_notify_prefs";

    /** Tipurile de notificare, în ordinea din ecranul de setări. Cheile sunt aceleași în JS. */
    static final String TICKETS_NEW = "tickets_new";
    static final String TICKETS_WON = "tickets_won";
    static final String TICKETS_LOST = "tickets_lost";
    static final String PYRAMID = "pyramid";
    static final String DAILY = "daily";
    static final String WEEKLY = "weekly";
    static final String LEGS = "legs";
    /** Mai e un singur meci pe un bilet al meu: moment de Cash Out sau de contra. */
    static final String CASHOUT = "cashout";
    static final String QUIET = "quiet_hours";
    /** „Câte bilete vrei”: doar treptele limitate, ca {"acca_super:s50": 1}. Lipsa unei trepte = toate. */
    static final String COUNTS = "ticket_counts";

    static final String[] TYPES = { TICKETS_NEW, TICKETS_WON, TICKETS_LOST, PYRAMID, DAILY, WEEKLY, LEGS, CASHOUT };

    private NotifyPrefs() {}

    static SharedPreferences sp(Context c) {
        return c.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static boolean defaultFor(String key) {
        // De la 2.01.2027 pornesc doar cele de care ai nevoie ca să joci lista: „Ce joc azi”, Cash Out și câștigurile. Restul se pornesc din Setări.
        switch (key) {
            case TICKETS_WON:
            case DAILY:
            case CASHOUT:
            case QUIET:
                return true;
            default:
                return false;
        }
    }

    static boolean get(Context c, String key) {
        return sp(c).getBoolean(key, defaultFor(key));
    }

    static boolean anyEnabled(Context c) {
        for (String t : TYPES) if (get(c, t)) return true;
        return false;
    }

    static JSONObject toJson(Context c) throws JSONException {
        JSONObject o = new JSONObject();
        for (String t : TYPES) o.put(t, get(c, t));
        o.put(QUIET, get(c, QUIET));
        o.put(COUNTS, counts(c));
        return o;
    }

    static JSONObject counts(Context c) {
        try { return new JSONObject(sp(c).getString(COUNTS, "{}")); } catch (JSONException e) { return new JSONObject(); }
    }

    static void apply(Context c, JSONObject in) {
        SharedPreferences.Editor e = sp(c).edit();
        for (String t : TYPES) if (in.has(t)) e.putBoolean(t, in.optBoolean(t, defaultFor(t)));
        if (in.has(QUIET)) e.putBoolean(QUIET, in.optBoolean(QUIET, true));
        if (in.optJSONObject(COUNTS) != null) e.putString(COUNTS, in.optJSONObject(COUNTS).toString());
        e.apply();
    }
}
