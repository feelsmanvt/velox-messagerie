package org.velox.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

/**
 * Mise à jour de l'application elle-même (rare : l'interface vient du site).
 * L'APK est téléchargé puis remis à l'installateur d'Android, qui demande la confirmation et
 * n'accepte qu'un fichier signé avec la même clé que la version installée.
 */
object AppUpdate {
    private val running = AtomicBoolean(false)
    private const val MAX_BYTES = 200L * 1024 * 1024
    private val APK_PATH = Regex("^/media/download/(velox|zouplin)-\\d+\\.\\d+\\.\\d+\\.apk$")

    /** Seuls les APK publiés par Zouplin sont acceptés. */
    private fun official(url: String): Boolean {
        val uri = Uri.parse(url)
        val site = Uri.parse(BuildConfig.VELOX_URL)
        return uri.scheme == site.scheme && uri.host == site.host && uri.port == site.port && APK_PATH.matches(uri.path ?: "")
    }

    fun install(context: Context, url: String) {
        val app = context.applicationContext
        if (!official(url)) return
        if (!running.compareAndSet(false, true)) return
        thread(name = "velox-update") {
            runCatching { download(app, url) }.onFailure { failed(app) }
            running.set(false)
        }
    }

    private fun download(app: Context, url: String) {
        val installer = app.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(app.packageName)
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                val http = URL(url).openConnection() as HttpURLConnection
                http.instanceFollowRedirects = false
                http.connectTimeout = 15_000
                http.readTimeout = 30_000
                try {
                    check(http.responseCode == 200) { "réponse ${http.responseCode}" }
                    session.openWrite("velox.apk", 0, -1).use { out ->
                        http.inputStream.use { input ->
                            val buffer = ByteArray(64 * 1024)
                            var total = 0L
                            while (true) {
                                val n = input.read(buffer)
                                if (n < 0) break
                                total += n
                                check(total <= MAX_BYTES) { "fichier trop gros" }
                                out.write(buffer, 0, n)
                            }
                        }
                        session.fsync(out)
                    }
                } finally {
                    http.disconnect()
                }
                // Android complète cet intent avec l'état de l'installation : il doit rester modifiable.
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                val intent = Intent(app, UpdateReceiver::class.java)
                session.commit(PendingIntent.getBroadcast(app, id, intent, flags).intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        }
    }

    fun failed(app: Context) = Handler(Looper.getMainLooper()).post {
        Toast.makeText(app, R.string.update_failed, Toast.LENGTH_LONG).show()
    }
}

/** Réponse de l'installateur Android : affiche sa fenêtre de confirmation, ou signale l'échec. */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                runCatching { context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    .onFailure { AppUpdate.failed(context.applicationContext) }
            }
            // Refusée par la personne : rien à signaler.
            PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> Unit
            else -> AppUpdate.failed(context.applicationContext)
        }
    }
}
