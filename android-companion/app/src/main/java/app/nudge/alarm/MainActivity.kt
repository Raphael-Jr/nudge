package app.nudge.alarm

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

class MainActivity : Activity() {
    private lateinit var prefs: Prefs
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = Prefs(this)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#121110"))
            setPadding(48, 72, 48, 48)
        }
        val title = TextView(this).apply {
            text = "Nudge Alarm"
            setTextColor(Color.parseColor("#ECE7DB"))
            textSize = 30f
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        }
        val sub = TextView(this).apply {
            text = "Full-screen alarm when an OpenCode session finishes. Polls over Tailscale."
            setTextColor(Color.parseColor("#A8A296"))
            textSize = 14f
            setPadding(0, 8, 0, 24)
        }
        val url = EditText(this).apply {
            setText(prefs.serverUrl)
            setTextColor(Color.parseColor("#ECE7DB"))
            setHintTextColor(Color.parseColor("#8A8477"))
            hint = "https://pc.markhor-piano.ts.net"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        }
        val password = EditText(this).apply {
            setText(prefs.password)
            setTextColor(Color.parseColor("#ECE7DB"))
            hint = "optional"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        val start = Button(this).apply {
            text = "Start monitoring"
            setOnClickListener {
                prefs.serverUrl = url.text.toString()
                prefs.password = password.text.toString()
                startForegroundService(Intent(this@MainActivity, MonitorService::class.java))
                status.text = "Monitoring started. Keep Tailscale connected."
            }
        }
        val stop = Button(this).apply {
            text = "Stop"
            setOnClickListener {
                stopService(Intent(this@MainActivity, MonitorService::class.java))
                status.text = "Stopped."
            }
        }
        val test = Button(this).apply {
            text = "Test full-screen alarm"
            setOnClickListener {
                startActivity(
                    Intent(this@MainActivity, AlarmActivity::class.java)
                        .putExtra("sessionID", "test")
                        .putExtra("title", "Test session finished")
                        .putExtra("project", "nudge"),
                )
            }
        }
        val fullScreen = Button(this).apply {
            text = "Allow full-screen alarms"
            setOnClickListener { openFullScreenSettings() }
        }
        val battery = Button(this).apply {
            text = "Disable battery optimization"
            setOnClickListener {
                startActivity(
                    Intent(
                        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:$packageName"),
                    ),
                )
            }
        }
        status = TextView(this).apply {
            setTextColor(Color.parseColor("#B6E36B"))
            textSize = 14f
            setPadding(0, 24, 0, 0)
        }

        listOf(
            title,
            sub,
            label("Server URL"),
            url,
            label("Password (blank for the Tailscale front door)"),
            password,
            start,
            stop,
            test,
            fullScreen,
            battery,
            status,
        ).forEach { root.addView(it) }

        setContentView(root)
        requestNotificationPermission()
    }

    private fun label(text: String): TextView = TextView(this).apply {
        this.text = text
        setTextColor(Color.parseColor("#8A8477"))
        textSize = 12f
        setPadding(0, 20, 0, 6)
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
    }

    private fun openFullScreenSettings() {
        if (Build.VERSION.SDK_INT >= 34) {
            val nm = getSystemService(NotificationManager::class.java)
            if (!nm.canUseFullScreenIntent()) {
                startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                        Uri.parse("package:$packageName"),
                    ),
                )
            }
        }
    }
}
