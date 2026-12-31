package org.velox.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * « Répondre » et « Marquer comme lu » depuis une notification, sans ouvrir Zouplin.
 *
 * Un message privé est chiffré ici, sur le téléphone, avec les mêmes clés que l'interface. S'il manque
 * une clé, ou si celle d'un contact a changé, rien ne part : jamais de message privé envoyé en clair.
 */
class ReplyReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_REPLY = "org.velox.app.REPLY"
        const val ACTION_READ = "org.velox.app.READ"
        const val ACTION_LOGIN_OK = "org.velox.app.LOGIN_OK"
        const val KEY_TEXT = "velox_reply"
        const val EXTRA_USER = "velox_user_id"
        const val EXTRA_MESSAGE = "velox_message_id"
        private const val MAX = 4000
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val client = OkHttpClient.Builder().connectTimeout(8, TimeUnit.SECONDS).callTimeout(15, TimeUnit.SECONDS).build()
        private val worker = java.util.concurrent.Executors.newSingleThreadExecutor()
    }

    private class Refused(message: String) : Exception(message)

    override fun onReceive(context: Context, intent: Intent) {
        val ctx = context.applicationContext
        if (intent.action == ACTION_LOGIN_OK) return Notifications.cancelLogin(ctx, intent.getLongExtra(Notifications.EXTRA_ALERT, 0L))
        val channel = intent.getLongExtra(Notifications.EXTRA_CHANNEL, 0L)
        val server = intent.getLongExtra(Notifications.EXTRA_SERVER, 0L)
        val user = intent.getLongExtra(EXTRA_USER, 0L)
        if (channel <= 0L || user <= 0L) return
        val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_TEXT)?.toString()?.trim().orEmpty()
        val pending = goAsync()
        worker.execute {
            try {
                when (intent.action) {
                    ACTION_READ -> {
                        call(ctx, user, "/channels/$channel/read", JSONObject().put("message_id", intent.getLongExtra(EXTRA_MESSAGE, 0L)))
                        Notifications.cancel(ctx, channel)
                    }
                    ACTION_REPLY -> if (text.isNotEmpty()) {
                        send(ctx, user, channel, server, text)
                        Notifications.replied(ctx, channel, text, null)
                    }
                }
            } catch (e: Exception) {
                val why = if (e is Refused) e.message else "Pas de connexion"
                if (intent.action == ACTION_REPLY) Notifications.replied(ctx, channel, text, why)
            } finally {
                pending.finish()
            }
        }
    }

    private fun send(ctx: Context, user: Long, channel: Long, server: Long, text: String) {
        if (text.length > MAX) throw Refused("Message trop long")
        val body = JSONObject().put("kind", "default").put("nonce", UUID.randomUUID().toString())
        if (server != 0L) body.put("content", text).put("encrypted", false)
        else {
            // Membres et clés demandés maintenant : un groupe a pu changer depuis la dernière ouverture.
            val list = JSONArray(call(ctx, user, "/channels", null))
            val c = (0 until list.length()).map { list.getJSONObject(it) }.firstOrNull { it.optLong("id") == channel } ?: throw Refused("Conversation introuvable")
            if (!c.optBoolean("e2ee")) throw Refused("Ouvrez Zouplin pour répondre")
            val members = c.getJSONArray("members")
            val ids = (0 until members.length()).map { members.getJSONObject(it).getLong("id") }.toSet() + user
            val keys = JSONObject(call(ctx, user, "/users/keys", JSONObject().put("ids", JSONArray(ids.toList()))))
            val content = MessageKeys.seal(ctx, user, channel, ids, keys, text) ?: throw Refused("Ouvrez Zouplin pour répondre")
            body.put("content", content).put("encrypted", true)
        }
        call(ctx, user, "/channels/$channel/messages", body)
    }

    /** `body` nul : lecture. Le jeton ne sert que pour le compte à qui la notification était adressée. */
    private fun call(ctx: Context, user: Long, path: String, body: JSONObject?): String {
        val token = PushService.tokenFor(ctx, user) ?: throw Refused("Ouvrez Zouplin pour répondre")
        val req = Request.Builder().url(BuildConfig.VELOX_URL.trimEnd('/') + "/api" + path)
            .header("Authorization", "Bearer $token").header("X-Velox-Client", "android")
        if (body != null) req.post(body.toString().toRequestBody(JSON))
        return client.newCall(req.build()).execute().use { r ->
            val out = r.body?.string().orEmpty()
            if (!r.isSuccessful) throw Refused(runCatching { JSONObject(out).getString("message") }.getOrNull()?.take(120) ?: "Erreur ${r.code}")
            out
        }
    }
}
