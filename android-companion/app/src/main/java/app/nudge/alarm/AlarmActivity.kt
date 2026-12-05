package app.nudge.alarm

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

class AlarmActivity : Activity() {
    private var player: MediaPlayer? = null
    private var vibrator: Vibrator? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON,
            )
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, null)
        }

        val id = intent.getStringExtra("sessionID").orEmpty()
        val title = intent.getStringExtra("title").orEmpty().ifEmpty { "Session finished" }
        val project = intent.getStringExtra("project").orEmpty()
        if (id.isNotEmpty()) {
            getSystemService(NotificationManager::class.java).cancel(id.hashCode())
        }

        val ink = Color.parseColor("#0A0908")
        val pad = dp(20)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#FF5A36"))
            setPadding(pad, dp(64), pad, dp(24))
            gravity = Gravity.CENTER_VERTICAL
        }
        val kicker = TextView(this).apply {
            text = "FINISHED"
            setTextColor(ink)
            textSize = 14f
            letterSpacing = 0.25f
        }
        val titleView = TextView(this).apply {
            text = title
            setTextColor(ink)
            textSize = 34f
            setTypeface(typeface, Typeface.BOLD)
            setPadding(0, dp(16), 0, dp(4))
        }
        val projectView = TextView(this).apply {
            text = project.uppercase()
            setTextColor(Color.parseColor("#660A0908"))
            textSize = 14f
        }
        val open = Button(this).apply {
            text = "Open Nudge"
            setOnClickListener {
                val base = Prefs(this@AlarmActivity).serverUrl
                val url = if (id.isNotEmpty()) "$base/?attention=$id" else base
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                finish()
            }
        }
        val dismiss = Button(this).apply {
            text = "I'm on it"
            setOnClickListener { finish() }
        }
        root.addView(kicker)
        root.addView(titleView)
        root.addView(projectView)
        root.addView(
            open,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(64)).apply { topMargin = dp(40) },
        )
        root.addView(
            dismiss,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(64)).apply { topMargin = dp(12) },
        )
        setContentView(root)
        playAlarm()
    }

    private fun playAlarm() {
        try {
            val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            player = MediaPlayer().apply {
                setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ALARM)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build(),
                )
                setDataSource(this@AlarmActivity, uri)
                isLooping = true
                prepare()
                start()
            }
        } catch (_: Exception) {
            // No alarm sound available; the screen takeover still happens.
        }

        vibrator = getSystemService(Vibrator::class.java)
        val pattern = longArrayOf(0, 600, 300, 600)
        if (Build.VERSION.SDK_INT >= 26) {
            vibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
            @Suppress("DEPRECATION")
            vibrator?.vibrate(pattern, 0)
        }
    }

    override fun onDestroy() {
        try {
            player?.stop()
        } catch (_: Exception) {
        }
        player?.release()
        player = null
        vibrator?.cancel()
        super.onDestroy()
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
