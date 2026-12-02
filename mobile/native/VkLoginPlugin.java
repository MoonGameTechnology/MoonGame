package __APP_ID__;

import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "AverionVkLogin")
public class VkLoginPlugin extends Plugin {
    private String pending;

    @PluginMethod
    public void identity(PluginCall call) {
        JSObject result = new JSObject();
        result.put("app", getContext().getPackageName());
        call.resolve(result);
    }

    @PluginMethod
    public void open(PluginCall call) {
        Uri uri = Uri.parse(call.getString("url", ""));
        if (!"https".equals(uri.getScheme()) || !"id.vk.ru".equals(uri.getAuthority())
                || !"/authorize".equals(uri.getPath())) {
            call.reject("E_VK_URL");
            return;
        }
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, uri));
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("E_VK_BROWSER");
        }
    }

    private synchronized void capture(Intent intent) {
        Uri uri = intent == null ? null : intent.getData();
        if (uri == null || !"averion".equals(uri.getScheme()) || !"vk".equals(uri.getAuthority())
                || !"/return".equals(uri.getPath()) || uri.getEncodedQuery() == null
                || uri.getEncodedQuery().length() > 8192) return;
        pending = uri.getEncodedQuery();
        intent.setData(null);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        capture(intent);
        getBridge().triggerJSEvent("averion-vk-return", "window");
    }

    @PluginMethod
    public synchronized void takeReturn(PluginCall call) {
        capture(getActivity().getIntent());
        JSObject result = new JSObject();
        if (pending != null) result.put("query", pending);
        pending = null;
        call.resolve(result);
    }
}
