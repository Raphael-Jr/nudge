package app.nudge.alarm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.IBinder
import android.util.Log
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Polls the same API the PWA uses. When a root session goes idle and is unseen,
 * it fires a full-screen-intent notification — the closest Android gets to an
 * alarm clock takeover.
 */
class MonitorService : Service() {
    private val running = AtomicBoolean(true)
    private val executor = Executors.newSingleThreadExecutor()
    private lateinit var prefs: Prefs
    private val lastAlarm = HashMap<String, Long>()
    private var primed = false
    private var lastWatching = -1

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        createChannels()
        startForeground(NOTIFY_MONITOR, monitorNotification(0))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        running.set(true)
        executor.execute {
            while (running.get()) {
                try {
                    poll()
                } catch (e: Exception) {
                    Log.w(TAG, "poll failed: ${e.message}")
                }
                try {
                    Thread.sleep(5_000)
                } catch (_: InterruptedException) {
                    break
                }
            }
        }
        return START_STICKY
    }

    private fun poll() {
        val sessions = Api.sessions(prefs.serverUrl, prefs.password)
        var watching = 0

        // First pass after start: remember existing idles so old history does
        // not trigger a burst of alarms.
        if (!primed) {
            for (s in sessions) if (s.idle > 0L) lastAlarm[s.id] = s.idle
            primed = true
            return
        }

        for (s in sessions) {
            if (s.running) {
                watching++
                continue
            }
            if (s.idle <= 0L) continue
            if (s.idle <= s.viewed) continue
            val previous = lastAlarm[s.id] ?: 0L
            if (s.idle <= previous) continue
            lastAlarm[s.id] = s.idle
            val age = System.currentTimeMillis() - s.idle
            if (age in 0..120_000) fireAlarm(s)
        }

        if (watching != lastWatching) {
            lastWatching = watching
            getSystemService(NotificationManager::class.java)
                .notify(NOTIFY_MONITOR, monitorNotification(watching))
        }
    }

    private fun fireAlarm(s: Session) {
        val intent = Intent(this, AlarmActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("sessionID", s.id)
            putExtra("title", s.title)
            putExtra("project", s.project)
        }
        val pi = PendingIntent.getActivity(
            this,
            s.id.hashCode(),
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notification = Notification.Builder(this, CHANNEL_ALARM)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Finished — ${s.project}")
            .setContentText(s.title)
            .setCategory(Notification.CATEGORY_ALARM)
            .setFullScreenIntent(pi, true)
            .setAutoCancel(true)
            .setOngoing(true)
            .build()
        getSystemService(NotificationManager::class.java).notify(s.id.hashCode(), notification)
    }

    private fun monitorNotification(watching: Int): Notification {
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val text = if (watching > 0) "$watching running" else "watching for finishes"
        return Notification.Builder(this, CHANNEL_MONITOR)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Nudge Alarm")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    private fun createChannels() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_MONITOR, "Monitoring", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Keeps the alarm watcher running"
                setShowBadge(false)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ALARM, "Finish alarms", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Full-screen alarm when a session finishes"
                setSound(null, null)
                enableVibration(false)
                setShowBadge(true)
            },
        )
    }

    override fun onDestroy() {
        running.set(false)
        executor.shutdownNow()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val TAG = "NudgeAlarm"
        private const val CHANNEL_MONITOR = "nudge_monitor"
        private const val CHANNEL_ALARM = "nudge_alarm"
        private const val NOTIFY_MONITOR = 1
    }
}
