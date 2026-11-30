package __APP_ID__;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.UUID;
import ru.rustore.sdk.pushclient.RuStorePushClient;

@CapacitorPlugin(name = "AverionPush", permissions = {
    @Permission(alias = "notices", strings = { Manifest.permission.POST_NOTIFICATIONS })
})
public final class AverionPushPlugin extends Plugin {
    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences("averion-push", Context.MODE_PRIVATE);
    }

    @PluginMethod public void state(PluginCall call) {
        AverionPushApp app = (AverionPushApp) getContext().getApplicationContext();
        app.project().thenAccept(id -> resolveState(call, id));
    }

    private void resolveState(PluginCall call, String projectId) {
        SharedPreferences prefs = prefs(getContext());
        String installation = prefs.getString("installation", "");
        if (installation.isEmpty()) {
            installation = UUID.randomUUID().toString();
            prefs.edit().putString("installation", installation).apply();
        }
        String permission = "granted";
        if (!NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) {
            PermissionState state = getPermissionState("notices");
            permission = Build.VERSION.SDK_INT >= 33 && (state == PermissionState.PROMPT ||
                state == PermissionState.PROMPT_WITH_RATIONALE) ? "default" : "denied";
        } else if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = getContext().getSystemService(NotificationManager.class)
                .getNotificationChannel(AverionMessagingService.CHANNEL);
            if (channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE)
                permission = "denied";
        }
        JSObject result = new JSObject();
        result.put("projectId", projectId);
        result.put("installation", installation);
        result.put("binding", prefs.getString("binding", ""));
        result.put("pendingRemoval", prefs.getString("pendingRemoval", ""));
        result.put("permission", permission);
        call.resolve(result);
    }

    @PluginMethod public void token(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notices") != PermissionState.GRANTED) {
            requestPermissionForAlias("notices", call, "afterPermission");
            return;
        }
        afterPermission(call);
    }

    @PermissionCallback private void afterPermission(PluginCall call) {
        if (!NotificationManagerCompat.from(getContext()).areNotificationsEnabled()) {
            call.reject("E_NOTIFICATION_PERMISSION"); return;
        }
        RuStorePushClient.INSTANCE.getToken().addOnSuccessListener(token -> {
            JSObject result = new JSObject();
            result.put("token", token); call.resolve(result);
        }).addOnFailureListener(error -> call.reject("E_RUSTORE_UNAVAILABLE"));
    }

    @PluginMethod public void activate(PluginCall call) {
        String binding = call.getString("binding", "");
        JSObject texts = call.getObject("texts");
        if (!binding.matches("[0-9a-fA-F-]{36}") || texts == null) { call.reject("E_PUSH_BINDING"); return; }
        prefs(getContext()).edit().putString("binding", binding).putString("texts", texts.toString()).remove("pendingRemoval").apply();
        call.resolve();
    }

    @PluginMethod public void disable(PluginCall call) {
        SharedPreferences prefs = prefs(getContext());
        SharedPreferences.Editor edit = prefs.edit();
        if (prefs.contains("binding")) edit.putString("pendingRemoval", prefs.getString("binding", ""));
        edit.remove("binding").remove("texts").apply();
        NotificationManagerCompat.from(getContext()).cancelAll();
        call.resolve();
    }

    @PluginMethod public void removed(PluginCall call) {
        SharedPreferences prefs = prefs(getContext());
        if (prefs.getString("pendingRemoval", "").equals(call.getString("binding")))
            prefs.edit().remove("pendingRemoval").apply();
        call.resolve();
    }

    @PluginMethod public void openedMatch(PluginCall call) {
        Intent intent = getActivity().getIntent();
        String id = intent == null ? null : intent.getStringExtra("averion.push.match");
        if (intent != null) intent.removeExtra("averion.push.match");
        JSObject result = new JSObject();
        result.put("matchId", id == null ? "" : id);
        call.resolve(result);
    }

    @Override protected void handleOnNewIntent(Intent intent) {
        if (intent.hasExtra("averion.push.match")) {
            getActivity().setIntent(intent);
            bridge.triggerWindowJSEvent("averion-push-open");
        }
    }
}
