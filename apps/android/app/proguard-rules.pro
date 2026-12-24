# Le pont JavaScript doit conserver ses méthodes annotées.
-keepclassmembers class org.velox.app.VeloxBridge {
    @android.webkit.JavascriptInterface <methods>;
}
