package org.velox.app

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.text.InputType
import android.widget.EditText
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread

/**
 * Zouplin Beta seulement : relie le téléphone au serveur d'essai du PC par le Wi-Fi de la maison.
 * Le téléphone ouvre http://localhost:8093 (adresse jugée sûre : micro et chiffrement marchent) et cette
 * classe transmet tout au PC. Elle n'écoute que sur le téléphone, et n'existe pas dans la vraie application.
 */
object BetaLink {
    private const val PORT = 8093

    @Volatile
    private var server: ServerSocket? = null

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("velox_beta", Context.MODE_PRIVATE)
    fun host(ctx: Context): String = prefs(ctx).getString("host", null) ?: BuildConfig.BETA_HOST

    @Synchronized
    fun start(ctx: Context) {
        if (!BuildConfig.BETA || server != null) return
        val app = ctx.applicationContext
        val s = runCatching { ServerSocket(PORT, 50, InetAddress.getByName("127.0.0.1")) }.getOrNull() ?: return
        server = s
        thread(isDaemon = true) {
            while (true) {
                val c = runCatching { s.accept() }.getOrNull() ?: break
                thread(isDaemon = true) { relay(app, c) }
            }
        }
    }

    private fun relay(ctx: Context, phone: Socket) {
        val pc = Socket()
        runCatching {
            pc.connect(InetSocketAddress(host(ctx), PORT), 5000)
            val up = thread(isDaemon = true) { pump(phone, pc) }
            pump(pc, phone)
            up.join()
        }
        runCatching { pc.close() }
        runCatching { phone.close() }
    }

    private fun pump(from: Socket, to: Socket) {
        runCatching { from.getInputStream().copyTo(to.getOutputStream()) }
        runCatching { to.shutdownOutput() }
    }

    /** PC introuvable : demander son adresse. */
    fun ask(a: Activity, then: () -> Unit) {
        val field = EditText(a).apply { setText(host(a)); inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI; hint = "192.168.1.20" }
        AlertDialog.Builder(a).setTitle("PC introuvable")
            .setMessage("Ouvrez Zouplin Beta sur le PC et mettez le téléphone sur le même Wi-Fi. L'adresse du PC est écrite dans A-TESTER.md.")
            .setView(field)
            .setPositiveButton("Réessayer") { _, _ ->
                val h = field.text.toString().trim()
                if (Regex("[A-Za-z0-9.-]{1,100}").matches(h)) prefs(a).edit().putString("host", h).apply()
                then()
            }
            .setNegativeButton("Fermer", null).show()
    }
}
