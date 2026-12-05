package app.nudge.alarm

import android.content.Context

class Prefs(context: Context) {
    private val sp = context.getSharedPreferences("nudge", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = sp.getString("serverUrl", "https://pc.markhor-piano.ts.net") ?: "https://pc.markhor-piano.ts.net"
        set(value) {
            sp.edit().putString("serverUrl", value.trim().trimEnd('/')).apply()
        }

    var password: String
        get() = sp.getString("password", "") ?: ""
        set(value) {
            sp.edit().putString("password", value).apply()
        }
}
