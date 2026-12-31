package org.velox.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/**
 * Service d'arrière-plan Zouplin : garde une connexion WebSocket légère (« background »)
 * vers le serveur pour recevoir les messages privés, mentions et appels quand
 * l'application est fermée. Aucun service tiers (pas de Firebase) : la connexion va
 * uniquement vers le serveur Zouplin.
 *
 * Côté serveur, une connexion « background » ne compte pas comme « en ligne » et ne
 * reçoit qu'un sous-ensemble d'événements ; les messages chiffrés sont lus sur le téléphone
 * (MessageKeys), le serveur ne voit jamais leur contenu.
 */
class PushService : Service() {

    companion object {
        private const val SERVICE_CHANNEL = "velox_service"
        const val CALL_CHANNEL = "velox_calls"
        private const val SERVICE_NOTIFICATION_ID = 1
        private const val PREFS = "velox_session"

        /** Vrai quand la connexion d'arrière-plan est établie (évite les doublons avec la WebView). */
        @Volatile
        var connected: Boolean = false

        private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

        fun saveSession(ctx: Context, token: String?) {
            val p = prefs(ctx)
            p.edit().apply {
                // Autre session : le compte n'est de nouveau connu qu'une fois confirmé par le serveur.
                if (token == null || token != p.getString("token", null)) remove("user")
                if (token == null) remove("token") else putString("token", token)
            }.apply()
        }

        /** Jeton de la session, seulement si elle appartient bien à ce compte. */
        fun tokenFor(ctx: Context, user: Long): String? = prefs(ctx).run { if (user != 0L && getLong("user", 0L) == user) getString("token", null) else null }

        /** Ferme la session sur le serveur (code oublié). Sans réseau, elle reste visible dans « Appareils ». */
        fun logout(ctx: Context) {
            val token = prefs(ctx).getString("token", null) ?: return
            val c = OkHttpClient.Builder().callTimeout(4, TimeUnit.SECONDS).build()
            c.newCall(Request.Builder().url(BuildConfig.VELOX_URL.trimEnd('/') + "/api/auth/logout").header("Authorization", "Bearer $token")
                .post(okhttp3.RequestBody.create(null, ByteArray(0))).build()).execute().close()
        }

        fun setEnabled(ctx: Context, enabled: Boolean) {
            prefs(ctx).edit().putBoolean("enabled", enabled).apply()
            if (enabled) start(ctx) else stop(ctx)
        }

        fun start(ctx: Context) {
            val p = prefs(ctx)
            if (p.getString("token", null) == null || !p.getBoolean("enabled", false)) return
            runCatching { ContextCompat.startForegroundService(ctx, Intent(ctx, PushService::class.java)) }
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, PushService::class.java))
        }

        fun createChannels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(
                NotificationChannel(SERVICE_CHANNEL, ctx.getString(R.string.channel_service), NotificationManager.IMPORTANCE_MIN).apply {
                    description = ctx.getString(R.string.channel_service_desc)
                    setShowBadge(false)
                },
            )
            nm.createNotificationChannel(
                NotificationChannel(CALL_CHANNEL, ctx.getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = ctx.getString(R.string.channel_calls_desc)
                    enableVibration(true)
                    lockscreenVisibility = Notification.VISIBILITY_PRIVATE
                },
            )
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val client = OkHttpClient.Builder()
        .pingInterval(0, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    private var socket: WebSocket? = null
    private var backoff = 2_000L
    private var stopped = false

    // Réglages de l'utilisateur, reçus dans READY puis SETTINGS_UPDATE.
    private var status = "online"
    private var notificationsOn = true
    private var previews = true
    /** Mode confidentialité : ni expéditeur ni photo dans les notifications. */
    private var privacy = false
    /** Conversations dont l'utilisateur a coupé les notifications. */
    private var muted: Set<Long> = emptySet()
    /** Discussions masquées : leurs notifications ne disent ni qui écrit, ni quoi. */
    private var masked: Set<Long> = emptySet()
    /** Réglages par serveur (« s12 ») et par salon ou MP (« c34 ») : niveau (all, mentions, none) et son. */
    private var notifPrefs: JSONObject = JSONObject()
    private var myId = 0L

    /** Niveau et son d'un salon : le sien, sinon celui du serveur, sinon tout en MP et mentions en serveur. */
    private fun prefFor(channelId: Long, serverId: Long): Pair<String, Boolean> {
        val c = notifPrefs.optJSONObject("c$channelId")
        val s = if (serverId != 0L) notifPrefs.optJSONObject("s$serverId") else null
        fun lvl(o: JSONObject?) = o?.optString("level", "")?.takeIf { it == "all" || it == "mentions" || it == "none" }
        val level = lvl(c) ?: (if (channelId in muted) "none" else null) ?: lvl(s) ?: (if (serverId != 0L) "mentions" else "all")
        val sound = when {
            c != null && c.has("sound") -> c.optBoolean("sound", true)
            s != null && s.has("sound") -> s.optBoolean("sound", true)
            else -> true
        }
        return level to sound
    }

    private val pinger = object : Runnable {
        override fun run() {
            socket?.send("""{"op":"PING","d":{}}""")
            main.postDelayed(this, 25_000)
        }
    }

    private val reconnect = Runnable { connect() }

    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(n: Network) {
            main.post {
                if (!connected && !stopped) {
                    backoff = 2_000L
                    main.removeCallbacks(reconnect)
                    connect()
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        BetaLink.start(this)
        createChannels(this)
        Notifications.createChannel(this)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, SERVICE_CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(getString(R.string.service_title))
            .setContentText(getString(R.string.service_text))
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setContentIntent(open)
            .build()
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING else 0
        ServiceCompat.startForeground(this, SERVICE_NOTIFICATION_ID, n, type)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(network)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        stopped = false
        if (socket == null) connect()
        return START_STICKY
    }

    override fun onDestroy() {
        stopped = true
        connected = false
        main.removeCallbacksAndMessages(null)
        runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network) }
        socket?.close(1000, null)
        socket = null
        worker.shutdown()
        super.onDestroy()
    }

    private fun token(): String? = prefs(this).getString("token", null)

    private val worker = java.util.concurrent.Executors.newSingleThreadExecutor()
    /** Messages déjà affichés : leur notification de mention ou de réponse ne doit pas les remplacer. */
    private val shownIds = LinkedHashSet<Long>()

    private val avatarCache = object : android.util.LruCache<String, android.graphics.Bitmap>(32) {}

    /** Télécharge la photo (chemin /media/… du serveur Zouplin) hors du fil de la WebSocket, puis affiche. */
    private fun withAvatar(path: String?, show: (android.graphics.Bitmap?) -> Unit) {
        // Un seul fil : les messages s'affichent dans l'ordre d'arrivée.
        if (worker.isShutdown) return
        worker.execute {
            if (path.isNullOrBlank() || !path.startsWith("/media/")) return@execute show(null)
            val bmp = avatarCache.get(path) ?: runCatching {
                val req = okhttp3.Request.Builder().url(BuildConfig.VELOX_URL.trimEnd('/') + path).build()
                client.newCall(req).execute().use { r -> if (r.isSuccessful) Notifications.circle(r.body?.bytes()) else null }
            }.getOrNull()
            if (bmp != null) avatarCache.put(path, bmp)
            show(bmp)
        }
    }

    private fun wsUrl(): String = BuildConfig.VELOX_URL.trimEnd('/').replaceFirst("http", "ws") + "/api/ws"

    private fun connect() {
        if (stopped) return
        val tok = token() ?: return stopSelf()
        socket?.cancel()
        socket = client.newWebSocket(Request.Builder().url(wsUrl()).header("X-Velox-Client", "android").build(), Listener(tok))
    }

    private fun scheduleReconnect() {
        connected = false
        main.removeCallbacks(pinger)
        if (stopped) return
        main.removeCallbacks(reconnect)
        main.postDelayed(reconnect, backoff)
        backoff = (backoff * 2).coerceAtMost(120_000L)
    }

    private inner class Listener(private val tok: String) : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            val identify = JSONObject().put("op", "IDENTIFY").put("d", JSONObject().put("token", tok).put("background", true).put("server_messages", true))
            webSocket.send(identify.toString())
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val ev = runCatching { JSONObject(text) }.getOrNull() ?: return
            main.post { handle(ev.optString("t"), ev.optJSONObject("d") ?: JSONObject()) }
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (webSocket === socket) main.post { scheduleReconnect() }
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (webSocket === socket) main.post { scheduleReconnect() }
        }
    }

    private fun applySettings(s: JSONObject?) {
        if (s == null) return
        if (s.has("desktopNotifications")) notificationsOn = s.optBoolean("desktopNotifications", true)
        val showPreviews = if (s.has("showPreviews")) s.optBoolean("showPreviews") else previews
        privacy = s.optBoolean("privacyMode", false)
        s.optJSONArray("mutedChannels")?.let { a -> muted = (0 until a.length()).map { a.optLong(it) }.toSet() }
        s.optJSONArray("maskedDms")?.let { a -> masked = (0 until a.length()).map { a.optLong(it) }.toSet() }
        if (s.has("notifPrefs")) notifPrefs = s.optJSONObject("notifPrefs") ?: JSONObject()
        previews = showPreviews && !privacy
        if (s.has("androidBackground") && !s.optBoolean("androidBackground")) {
            prefs(this).edit().putBoolean("enabled", false).apply()
            stopSelf()
        }
    }

    private fun quiet(): Boolean = !notificationsOn || status == "dnd" || VeloxBridge.foreground

    private fun handle(t: String, d: JSONObject) {
        when (t) {
            "READY" -> {
                connected = true
                backoff = 2_000L
                val user = d.optJSONObject("user")
                status = user?.optString("status", "online") ?: "online"
                myId = user?.optLong("id", 0L) ?: 0L
                prefs(this).edit().putLong("user", myId).apply()
                applySettings(user?.optJSONObject("settings"))
                main.removeCallbacks(pinger)
                main.postDelayed(pinger, 25_000)
            }
            "INVALID_SESSION" -> {
                // Session révoquée ou expirée : on oublie le jeton.
                saveSession(this, null)
                // Effacement demandé depuis un autre appareil : le reste part à l'ouverture de Zouplin (session.ts).
                if (d.optString("code") == "wipe") {
                    MessageKeys.clear(this); KeyVault.clear(this); OfflineImages.clear(this)
                    Notifications.clearMessages(this); IconShortcuts.clear(this); VeloxWidget.clear(this)
                }
                stopped = true
                stopSelf()
            }
            "SETTINGS_UPDATE" -> applySettings(d.optJSONObject("settings") ?: d)
            "PRESENCE_UPDATE" -> status = d.optString("status", status)
            "MESSAGE_CREATE" -> {
                if (quiet() || d.optString("kind") == "system") return
                val channelId = d.optLong("channel_id")
                val serverId = d.optLong("server_id", 0L)
                // Ouvert avec le code d'urgence : aucune trace des conversations privées.
                if (serverId == 0L && AppLock.decoy(this)) return
                val (level, sound) = prefFor(channelId, serverId)
                if (level == "none") return
                if (serverId != 0L) {
                    val mentions = d.optJSONArray("mentions")
                    val ids = if (mentions == null) emptyList() else (0 until mentions.length()).map { mentions.optLong(it) }
                    // Mention directe : la notification « mention » s'en charge.
                    if (myId != 0L && myId in ids) return
                    if (level != "all" && -1L !in ids) return
                }
                if (channelId in masked) return Notifications.show(this, "Zouplin", getString(R.string.new_message), 0L, 0L, silent = !sound)
                val author = d.optJSONObject("author")
                val name = author?.optString("display_name")?.takeIf { it.isNotBlank() && it != "null" }
                    ?: author?.optString("username") ?: "Zouplin"
                shownIds.add(d.optLong("id"))
                if (shownIds.size > 200) shownIds.remove(shownIds.first())
                val generic = getString(if (serverId != 0L) R.string.new_message else R.string.new_private_message)
                // L'expéditeur et sa photo sont toujours affichés, sauf en mode confidentialité.
                val avatar = if (privacy) null else author?.optString("avatar_url")
                val hidden = privacy
                // Zouplin verrouillé : le nom reste, le texte et la réponse rapide disparaissent.
                val locked = AppLock.locked(this)
                val content = previews && !locked
                val me = myId
                val messageId = d.optLong("id")
                withAvatar(avatar) { bmp ->
                    if (hidden) return@withAvatar Notifications.show(this, "Zouplin", generic, channelId, serverId, silent = !sound)
                    // Message chiffré : lu ici, sur le téléphone, avec les clés confiées par l'interface.
                    val body = (if (content) messageText(me, d) else null) ?: generic
                    Notifications.showMessage(this, name, body, MessageKeys.title(this, me, channelId), channelId, serverId, bmp, silent = !sound, me = if (locked) 0L else me, messageId = messageId)
                }
            }
            "NOTIFICATION" -> {
                if (quiet()) return
                val kind = d.optString("kind")
                val data = d.optJSONObject("data") ?: JSONObject()
                val aboutMessage = kind == "mention" || kind == "reply"
                if (aboutMessage && data.optLong("message_id") in shownIds) return
                if (kind != "new_login" && data.optLong("server_id", 0L) == 0L && AppLock.decoy(this)) return
                val (title, body) = describe(kind, data)
                if (kind == "new_login") return Notifications.showLogin(this, data.optLong("alert_id"), title, body)
                val channel = data.optLong("channel_id", 0L)
                if (channel in masked) return Notifications.show(this, "Zouplin", getString(R.string.new_message), 0L, 0L)
                // Mentions et réponses : réglage du salon (« Aucune » coupe tout, « sans son » rend silencieux).
                var silent = false
                if (channel != 0L) {
                    val (level, sound) = prefFor(channel, data.optLong("server_id", 0L))
                    if (level == "none") return
                    silent = !sound
                }
                val avatar = d.optJSONObject("actor")?.optString("avatar_url")
                val preview = data.optString("preview", "").takeIf { it != "null" && it.isNotBlank() }
                if (aboutMessage && !privacy && previews && preview != null && !AppLock.locked(this)) {
                    val me = myId
                    withAvatar(avatar) { bmp ->
                        Notifications.showMessage(this, title, MessageKeys.plain(this, me, preview), MessageKeys.title(this, me, channel), channel, data.optLong("server_id", 0L), bmp, silent, me, data.optLong("message_id"))
                    }
                    return
                }
                withAvatar(avatar) { bmp -> Notifications.show(this, title, body, if (channel != 0L) channel else -d.optLong("id"), data.optLong("server_id", 0L), bmp, silent) }
            }
            "CALL_RING" -> {
                if (!notificationsOn || status == "dnd" || VeloxBridge.foreground || AppLock.decoy(this)) return
                val hide = d.optLong("channel_id") in masked
                showCall(d.optLong("channel_id"), if (hide) null else d.optString("username", "Quelqu'un"), d.optBoolean("video"))
            }
            "CALL_DECLINED" -> NotificationManagerCompat.from(this).cancel("call", d.optLong("channel_id").toInt())
        }
    }

    /** Texte affichable d'un message, chiffré ou non (null : rien à montrer). */
    private fun messageText(me: Long, d: JSONObject): String? {
        if (d.optBoolean("encrypted")) MessageKeys.read(this, me, d)?.let { return it }
        else {
            MessageKeys.plain(this, me, d.optString("content", "")).ifBlank { null }?.let { return it }
            MessageKeys.attachment(d.optJSONArray("attachments")?.optJSONObject(0), d.optString("kind"))?.let { return it }
        }
        return if (d.optJSONObject("sticker") != null) "Autocollant" else null
    }

    private fun describe(kind: String, d: JSONObject): Pair<String, String> {
        fun s(k: String) = d.optString(k, "")
        return when (kind) {
            "friend_request" -> "Demande d'ami" to "${s("username")} vous a envoyé une demande d'ami"
            "friend_accepted" -> "Nouvel ami" to "${s("username")} a accepté votre demande d'ami"
            "mention" -> s("author").ifBlank { "Zouplin" } to "Vous a mentionné"
            "reply" -> s("author").ifBlank { "Zouplin" } to "A répondu à votre message"
            "flame_proposal" -> "🔥 Flamme" to "${s("username")} vous propose une flamme"
            "flame_lost" -> "💀 Flamme perdue" to "La conversation est gelée pendant 24 h"
            "event_reminder" -> "📅 Événement" to "« ${s("title")} » commence bientôt"
            "achievement" -> "🏆 Succès débloqué" to s("name").ifBlank { "Nouveau succès" }
            "new_login" -> "Nouvelle connexion à votre compte" to "${s("device")}, ${s("place")}. Si c'était vous, vous n'avez rien à faire."
            "server_notice" -> s("server_name").ifBlank { "Zouplin" } to s("text")
            "nudge" -> "Toujours pas de réponse" to "Vous vouliez relancer cette conversation"
            "scheduled_failed" -> "Message programmé" to "Le message n'a pas pu être envoyé"
            else -> "Zouplin" to "Nouvelle notification"
        }
    }

    private fun showCall(channelId: Long, from: String?, video: Boolean) {
        val intent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra(Notifications.EXTRA_CHANNEL, if (from == null) 0L else channelId)
            putExtra(Notifications.EXTRA_SERVER, 0L)
        }
        val pending = PendingIntent.getActivity(this, channelId.toInt(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, CALL_CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(if (video) "📹 Appel vidéo entrant" else "📞 Appel entrant")
            .setContentText(if (from == null) "Ouvrez Zouplin pour répondre" else "$from vous appelle")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setAutoCancel(true)
            .setTimeoutAfter(45_000)
            .setContentIntent(pending)
            .addAction(0, getString(R.string.call_open), pending)
            .build()
        if (Notifications.canPost(this)) NotificationManagerCompat.from(this).notify("call", channelId.toInt(), n)
    }
}
