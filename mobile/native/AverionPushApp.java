package __APP_ID__;

import android.app.Application;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import org.json.JSONObject;
import ru.rustore.sdk.pushclient.RuStorePushClient;

// Android can start a cold process directly into the messaging service, before any Activity opens.
public final class AverionPushApp extends Application {
    static final CompletableFuture<String> project = new CompletableFuture<>();

    @Override public void onCreate() {
        super.onCreate();
        String pinned = "__PROJECT_ID__";
        if (!pinned.isEmpty()) {
            initialize(pinned);
            return;
        }
        SharedPreferences prefs = getSharedPreferences("averion-push", MODE_PRIVATE);
        String cached = prefs.getString("playerProject", "");
        if (!cached.isEmpty()) initialize(cached);
        // A subscribed device already has a cached ID and its SDK is ready before the service starts.
        // Refresh a changed project for the next launch. On first install wait for discovery.
        new Thread(() -> {
            String id = playerProject(prefs, cached);
            if (cached.isEmpty()) new Handler(Looper.getMainLooper()).post(() -> initialize(id));
        }, "averion-push-discovery").start();
    }

    private void initialize(String id) {
        try {
            if (!id.isEmpty()) RuStorePushClient.INSTANCE.init(this, id);
            project.complete(id);
        } catch (Exception ex) {
            project.complete("");
        }
    }

    private String playerProject(SharedPreferences prefs, String cached) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL("__PUSH_ORIGIN__/push/android/config").openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(2500);
            connection.setReadTimeout(2500);
            if (connection.getResponseCode() != 200) return cached;
            byte[] bytes = new byte[4097];
            int n, total = 0;
            try (InputStream in = connection.getInputStream()) {
                while (total < bytes.length && (n = in.read(bytes, total, bytes.length - total)) != -1) total += n;
            }
            if (total == bytes.length) return cached;
            String id = new JSONObject(new String(bytes, 0, total, StandardCharsets.UTF_8)).getString("playerProjectId");
            if (id.isEmpty()) {
                prefs.edit().remove("playerProject").apply();
                return "";
            }
            if (!id.matches("[a-zA-Z0-9_-]{1,128}")) return cached;
            prefs.edit().putString("playerProject", id).apply();
            return id;
        } catch (Exception ex) {
            return cached;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
