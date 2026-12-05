package app.nudge.alarm

import android.util.Base64
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

data class Session(
    val id: String,
    val title: String,
    val project: String,
    val idle: Long,
    val viewed: Long,
    val busy: Long,
    val running: Boolean,
)

object Api {
    fun sessions(base: String, password: String): List<Session> {
        val conn = URL("$base/api/session?limit=20&order=desc").openConnection() as HttpURLConnection
        conn.connectTimeout = 8000
        conn.readTimeout = 8000
        conn.requestMethod = "GET"
        if (password.isNotEmpty()) {
            val auth = Base64.encodeToString("opencode:$password".toByteArray(), Base64.NO_WRAP)
            conn.setRequestProperty("Authorization", "Basic $auth")
        }
        try {
            val text = conn.inputStream.bufferedReader().use { it.readText() }
            val data = JSONObject(text).optJSONArray("data") ?: return emptyList()
            val out = ArrayList<Session>(data.length())
            for (i in 0 until data.length()) {
                val o = data.optJSONObject(i) ?: continue
                // Skip subagent sessions; they report to their parent.
                if (!o.isNull("parentID")) continue
                val time = o.optJSONObject("time") ?: continue
                val busy = time.optLong("busy", 0L)
                val idle = time.optLong("idle", 0L)
                val viewed = time.optLong("viewed", 0L)
                val running = busy > 0L && (idle == 0L || busy > idle)
                val dir = o.optJSONObject("location")?.optString("directory").orEmpty()
                val project = dir.split('\\', '/').filter { it.isNotEmpty() }.lastOrNull() ?: dir
                val title = o.optString("title").ifEmpty { "Untitled session" }
                out.add(Session(o.optString("id"), title, project, idle, viewed, busy, running))
            }
            return out
        } finally {
            conn.disconnect()
        }
    }
}
