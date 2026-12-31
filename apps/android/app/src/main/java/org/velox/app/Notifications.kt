package org.velox.app

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Shader
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat

object Notifications {
    const val CHANNEL_ID = "velox_messages"
    /** Même chose sans son ni vibration : salons et MP réglés « sans son ». */
    const val SILENT_CHANNEL_ID = "velox_messages_silent"
    const val EXTRA_CHANNEL = "velox_channel_id"
    const val EXTRA_SERVER = "velox_server_id"
    const val EXTRA_ALERT = "velox_login_alert"

    fun createChannel(ctx: Context) {
        val ch = NotificationChannel(CHANNEL_ID, ctx.getString(R.string.channel_messages), NotificationManager.IMPORTANCE_HIGH).apply {
            description = ctx.getString(R.string.channel_messages_desc)
            enableVibration(true)
            // Contenu masqué sur l'écran verrouillé.
            lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
        }
        val silent = NotificationChannel(SILENT_CHANNEL_ID, ctx.getString(R.string.channel_messages_silent), NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = ctx.getString(R.string.channel_messages_silent_desc)
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = android.app.Notification.VISIBILITY_PRIVATE
        }
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(ch)
        nm.createNotificationChannel(silent)
    }

    fun canPost(ctx: Context): Boolean =
        android.os.Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun show(ctx: Context, title: String, body: String, channelId: Long, serverId: Long, avatar: Bitmap? = null, silent: Boolean = false) =
        post(ctx, title, body, channelId, serverId, avatar, silent, NotificationCompat.BigTextStyle().bigText(body))

    private fun post(ctx: Context, title: String, body: String, channelId: Long, serverId: Long, avatar: Bitmap?, silent: Boolean, style: NotificationCompat.Style, me: Long = 0L, messageId: Long = 0L) {
        val channel = if (silent) SILENT_CHANNEL_ID else CHANNEL_ID
        if (!canPost(ctx)) return
        val intent = Intent(ctx, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra(EXTRA_CHANNEL, channelId)
            putExtra(EXTRA_SERVER, serverId)
        }
        val pending = PendingIntent.getActivity(
            ctx, channelId.toInt(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val b = NotificationCompat.Builder(ctx, channel)
            .setSilent(silent || Bubbles.open == channelId)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(body)
            .setLargeIcon(avatar)
            .setStyle(style)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(ctx, channel)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle("Zouplin")
                    .setContentText("Nouveau message")
                    .build(),
            )
            .setContentIntent(pending)
        // Répondre : tous les messages de serveur, et les messages privés dont les clés sont sur ce téléphone.
        if (me > 0L && channelId > 0L && messageId > 0L) {
            b.addExtras(Bundle().apply { putLong(EXTRA_SERVER, serverId); putLong(ReplyReceiver.EXTRA_USER, me); putLong(ReplyReceiver.EXTRA_MESSAGE, messageId) })
            if (serverId != 0L || MessageKeys.canReply(ctx, me)) {
                val input = RemoteInput.Builder(ReplyReceiver.KEY_TEXT).setLabel(ctx.getString(R.string.reply_hint)).build()
                b.addAction(
                    NotificationCompat.Action.Builder(0, ctx.getString(R.string.reply), action(ctx, ReplyReceiver.ACTION_REPLY, channelId, serverId, me, messageId))
                        .addRemoteInput(input)
                        .setAllowGeneratedReplies(false)
                        .setShowsUserInterface(false)
                        // Téléphone verrouillé : Android demande de le déverrouiller avant d'écrire en votre nom.
                        .setAuthenticationRequired(true)
                        .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                        .build(),
                )
            }
            b.addAction(
                NotificationCompat.Action.Builder(0, ctx.getString(R.string.mark_read), action(ctx, ReplyReceiver.ACTION_READ, channelId, serverId, me, messageId))
                    .setShowsUserInterface(false)
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ)
                    .build(),
            )
        }
        if (me > 0L && messageId > 0L && Bubbles.allowed(ctx, channelId, serverId)) Bubbles.attach(ctx, b, channelId, title, avatar)
        val n = b.build()
        NotificationManagerCompat.from(ctx).notify(channelId.toInt(), n)
    }

    private fun action(ctx: Context, name: String, channelId: Long, serverId: Long, me: Long, messageId: Long): PendingIntent {
        val i = Intent(ctx, ReplyReceiver::class.java).setAction(name)
            .putExtra(EXTRA_CHANNEL, channelId).putExtra(EXTRA_SERVER, serverId)
            .putExtra(ReplyReceiver.EXTRA_USER, me).putExtra(ReplyReceiver.EXTRA_MESSAGE, messageId)
        // Le texte tapé est ajouté par Android : l'intention doit rester modifiable, mais ne vise que Zouplin.
        val mutable = if (name == ReplyReceiver.ACTION_REPLY && Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE
        else if (name == ReplyReceiver.ACTION_REPLY) 0 else PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getBroadcast(ctx, channelId.toInt(), i, PendingIntent.FLAG_UPDATE_CURRENT or mutable)
    }

    /** Nouvelle connexion au compte : « Ce n'est pas moi » ouvre la page de confirmation dans Zouplin. */
    fun showLogin(ctx: Context, alert: Long, title: String, body: String) {
        if (!canPost(ctx) || alert <= 0L) return
        val open = PendingIntent.getActivity(
            ctx, alert.toInt(),
            Intent(ctx, MainActivity::class.java).setAction("org.velox.app.LOGIN_ALERT").putExtra(EXTRA_ALERT, alert)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val mine = PendingIntent.getBroadcast(
            ctx, alert.toInt(), Intent(ctx, ReplyReceiver::class.java).setAction(ReplyReceiver.ACTION_LOGIN_OK).putExtra(EXTRA_ALERT, alert),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title).setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setContentIntent(open)
            .addAction(0, "Ce n'est pas moi", open)
            .addAction(0, "C'était moi", mine)
            .build()
        NotificationManagerCompat.from(ctx).notify("login", alert.toInt(), n)
    }

    fun cancelLogin(ctx: Context, alert: Long) = NotificationManagerCompat.from(ctx).cancel("login", alert.toInt())

    private fun active(ctx: Context, channelId: Long) = runCatching {
        ctx.getSystemService(NotificationManager::class.java).activeNotifications.firstOrNull { it.tag == null && it.id == channelId.toInt() }?.notification
    }.getOrNull()

    fun cancel(ctx: Context, channelId: Long) = NotificationManagerCompat.from(ctx).cancel(channelId.toInt())

    /** Réponse envoyée (ou refusée, avec la raison) : la notification le montre, sans son. */
    fun replied(ctx: Context, channelId: Long, text: String, error: String?) {
        val n = active(ctx, channelId) ?: return
        val old = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n) ?: return cancel(ctx, channelId)
        val style = NotificationCompat.MessagingStyle(old.user).setConversationTitle(old.conversationTitle).setGroupConversation(old.isGroupConversation)
        old.messages.takeLast(6).forEach { style.addMessage(it) }
        val line = if (error == null) text else "$text\n${ctx.getString(R.string.reply_failed, error)}"
        style.addMessage(line, System.currentTimeMillis(), null as Person?)
        val title = n.extras.getCharSequence(NotificationCompat.EXTRA_TITLE)?.toString() ?: "Zouplin"
        @Suppress("DEPRECATION")
        val avatar = n.extras.getParcelable<android.os.Parcelable>(NotificationCompat.EXTRA_LARGE_ICON) as? Bitmap
        post(ctx, title, if (error == null) ctx.getString(R.string.reply_sent) else line, channelId, n.extras.getLong(EXTRA_SERVER), avatar, true, style,
            n.extras.getLong(ReplyReceiver.EXTRA_USER), n.extras.getLong(ReplyReceiver.EXTRA_MESSAGE))
    }

    /**
     * Message d'une conversation, à la façon d'une messagerie : les messages reçus à la suite
     * s'empilent sous le nom de leur auteur, avec le groupe ou le salon en titre.
     */
    fun showMessage(ctx: Context, author: String, body: String, title: String?, channelId: Long, serverId: Long, avatar: Bitmap?, silent: Boolean, me: Long, messageId: Long) {
        if (!canPost(ctx)) return
        val shown = active(ctx, channelId)
        val before = shown?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }?.messages.orEmpty().takeLast(5)
        val person = Person.Builder().setName(author).apply { if (avatar != null) setIcon(IconCompat.createWithBitmap(avatar)) }.build()
        val style = NotificationCompat.MessagingStyle(Person.Builder().setName("Vous").build())
            .setConversationTitle(title)
            .setGroupConversation(title != null)
        before.forEach { style.addMessage(it) }
        style.addMessage(body, System.currentTimeMillis(), person)
        post(ctx, author, body, channelId, serverId, avatar, silent, style, me, messageId)
    }

    /** Zouplin vient d'être ouvert : les messages s'y lisent, leurs notifications n'ont plus d'utilité. */
    fun clearMessages(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        runCatching {
            nm.activeNotifications
                .filter { it.tag != "login" && (it.notification.channelId == CHANNEL_ID || it.notification.channelId == SILENT_CHANNEL_ID) }
                .forEach { nm.cancel(it.tag, it.id) }
        }
    }

    /** Photo de profil ronde pour l'icône de la notification (null si absente ou illisible). */
    fun circle(bytes: ByteArray?): Bitmap? {
        val src = bytes?.let { runCatching { BitmapFactory.decodeByteArray(it, 0, it.size) }.getOrNull() } ?: return null
        val size = minOf(src.width, src.height).coerceAtMost(256)
        val out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val scaled = Bitmap.createScaledBitmap(src, size, size, true)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = BitmapShader(scaled, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP) }
        Canvas(out).drawCircle(size / 2f, size / 2f, size / 2f, paint)
        return out
    }
}
