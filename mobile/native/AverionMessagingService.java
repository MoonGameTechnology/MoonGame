package __APP_ID__;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import java.net.HttpURLConnection;
import java.net.URL;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.json.JSONObject;
import ru.rustore.sdk.pushclient.messaging.model.RemoteMessage;
import ru.rustore.sdk.pushclient.messaging.service.RuStoreMessagingService;

public final class AverionMessagingService extends RuStoreMessagingService {
    static final String CHANNEL = "averion.matches";

    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String,String> data = message.getData();
        SharedPreferences prefs = AverionPushPlugin.prefs(this);
        String binding = prefs.getString("binding", "");
        if (data == null || binding.isEmpty() || !binding.equals(data.get("binding"))) return;
        String match = data.get("matchId"), key = data.get("key");
        if (match == null || !match.matches("[A-Za-z0-9_-]{1,64}") || key == null) return;
        try {
            JSONObject texts = new JSONObject(prefs.getString("texts", "{}"));
            String title = texts.optString(key);
            if (title.isEmpty()) return;
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (Build.VERSION.SDK_INT >= 26) {
                nm.createNotificationChannel(new NotificationChannel(CHANNEL, getString(R.string.app_name),
                    NotificationManager.IMPORTANCE_DEFAULT));
            }
            Intent intent = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .setAction("averion.push.open." + match)
                .putExtra("averion.push.match", match);
            PendingIntent open = PendingIntent.getActivity(this, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            NotificationCompat.Builder notice = new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle(title)
                .setContentIntent(open).setAutoCancel(true);
            String more = data.get("more");
            if (more != null && more.matches("[1-9][0-9]{0,5}"))
                notice.setContentText(texts.optString("push.more").replace("{n}", more));
            nm.notify(match, 1, notice.build());
        } catch (org.json.JSONException | SecurityException ignored) {
            // Consent or permission can be withdrawn while an already queued message arrives.
        }
    }

    @Override public void onNewToken(String token) {
        SharedPreferences prefs = AverionPushPlugin.prefs(this);
        String binding = prefs.getString("binding", "");
        if (binding.isEmpty()) return;
        // RuStore invokes this on a worker thread. Refresh on app resume also repairs a missed rotation.
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL("__PUSH_ORIGIN__/push/android/rotate").openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(4000);
            connection.setReadTimeout(4000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json");
            connection.setDoOutput(true);
            byte[] body = new JSONObject().put("installation", prefs.getString("installation", ""))
                .put("binding", binding).put("token", token).toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream out = connection.getOutputStream()) { out.write(body); }
            connection.getResponseCode();
        } catch (Exception ignored) {
            // No account credentials are stored in the background service.
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
