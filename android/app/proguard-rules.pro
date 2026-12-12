-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.dxlread.app.MainActivity$AndroidJsBridge { *; }
