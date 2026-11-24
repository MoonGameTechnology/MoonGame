package __APP_ID__;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.nl.languageid.LanguageIdentification;
import com.google.mlkit.nl.languageid.LanguageIdentifier;
import com.google.mlkit.nl.translate.TranslateLanguage;
import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;

@CapacitorPlugin(name = "ChatTranslation")
public final class ChatTranslationPlugin extends Plugin {
    @PluginMethod
    public void detect(PluginCall call) {
        String text = call.getString("text", "");
        if (text.isEmpty() || text.length() > 1000) { call.reject("E_TEXT"); return; }
        LanguageIdentifier identifier = LanguageIdentification.getClient();
        identifier.identifyLanguage(text).addOnSuccessListener(language -> {
            JSObject result = new JSObject(); result.put("language", language); call.resolve(result);
        }).addOnFailureListener(error -> call.reject("E_LANGUAGE")).addOnCompleteListener(done -> identifier.close());
    }

    @PluginMethod
    public void translate(PluginCall call) {
        String text = call.getString("text", "");
        String source = TranslateLanguage.fromLanguageTag(call.getString("source", ""));
        String target = TranslateLanguage.fromLanguageTag(call.getString("target", ""));
        if (source == null || target == null || text.isEmpty() || text.length() > 1000) { call.reject("E_LANGUAGE"); return; }
        Translator translator = Translation.getClient(new TranslatorOptions.Builder()
            .setSourceLanguage(source).setTargetLanguage(target).build());
        DownloadConditions.Builder download = new DownloadConditions.Builder();
        if (!Boolean.TRUE.equals(call.getBoolean("mobileData", false))) download.requireWifi();
        translator.downloadModelIfNeeded(download.build()).onSuccessTask(unused -> translator.translate(text))
            .addOnSuccessListener(translated -> {
                JSObject result = new JSObject(); result.put("text", translated); call.resolve(result);
            }).addOnFailureListener(error -> call.reject("E_TRANSLATION"))
            .addOnCompleteListener(done -> translator.close());
    }
}
