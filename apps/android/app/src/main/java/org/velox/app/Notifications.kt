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
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat

object Notifications {
    const val CHANNEL_ID = "velox_messages"
    /** Même chose sans son ni vibration : salons et MP réglés « sans son ». */
    const val SILENT_CHANNEL_ID = "velox_messages_silent"
    const val EXTRA_CHANNEL = "velox_channel_id"
    const val EXTRA_SERVER = "velox_server_id"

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

    private fun post(ctx: Context, title: String, body: String, channelId: Long, serverId: Long, avatar: Bitmap?, silent: Boolean, style: NotificationCompat.Style) {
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
        val n = NotificationCompat.Builder(ctx, channel)
            .setSilent(silent)
            .setSmallIcon(R.mipmap.ic_launcher_foreground)
            .setContentTitle(title)
            .setContentText(body)
            .setLargeIcon(avatar)
            .setStyle(style)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(
                NotificationCompat.Builder(ctx, channel)
                    .setSmallIcon(R.mipmap.ic_launcher_foreground)
                    .setContentTitle("VELOX")
                    .setContentText("Nouveau message")
                    .build(),
            )
            .setContentIntent(pending)
            .build()
        NotificationManagerCompat.from(ctx).notify(channelId.toInt(), n)
    }

    /**
     * Message d'une conversation, à la façon d'une messagerie : les messages reçus à la suite
     * s'empilent sous le nom de leur auteur, avec le groupe ou le salon en titre.
     */
    fun showMessage(ctx: Context, author: String, body: String, title: String?, channelId: Long, serverId: Long, avatar: Bitmap?, silent: Boolean) {
        if (!canPost(ctx)) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val shown = runCatching { nm.activeNotifications.firstOrNull { it.tag == null && it.id == channelId.toInt() }?.notification }.getOrNull()
        val before = shown?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it) }?.messages.orEmpty().takeLast(5)
        val person = Person.Builder().setName(author).apply { if (avatar != null) setIcon(IconCompat.createWithBitmap(avatar)) }.build()
        val style = NotificationCompat.MessagingStyle(Person.Builder().setName("Vous").build())
            .setConversationTitle(title)
            .setGroupConversation(title != null)
        before.forEach { style.addMessage(it) }
        style.addMessage(body, System.currentTimeMillis(), person)
        post(ctx, author, body, channelId, serverId, avatar, silent, style)
    }

    /** VELOX vient d'être ouvert : les messages s'y lisent, leurs notifications n'ont plus d'utilité. */
    fun clearMessages(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        runCatching {
            nm.activeNotifications
                .filter { it.notification.channelId == CHANNEL_ID || it.notification.channelId == SILENT_CHANNEL_ID }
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
