package org.velox.app

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutManager
import android.graphics.Bitmap
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONArray

/** Une conversation dans une bulle, par-dessus les autres applications (Android 11 et plus). */
class BubbleActivity : MainActivity() {
    override val bubble: Long get() = intent?.getLongExtra(Notifications.EXTRA_CHANNEL, 0L) ?: 0L
}

/** Conversations autorisées à ouvrir une bulle : liste calculée par l'interface, jamais une discussion masquée. */
object Bubbles {
    private const val PREFS = "velox_bubbles"

    /** Bulle ouverte en ce moment : ses messages s'y lisent, sans son. */
    @Volatile
    var open: Long = 0L

    fun supported(ctx: Context): Boolean = Build.VERSION.SDK_INT >= 30 && !ctx.getSystemService(android.app.ActivityManager::class.java).isLowRamDevice

    fun save(ctx: Context, json: String) {
        val ids = runCatching { JSONArray(json) }.getOrNull() ?: return
        val set = (0 until minOf(ids.length(), 500)).map { ids.optLong(it) }.filter { it > 0 }.map { it.toString() }.toSet()
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putStringSet("ids", set).apply()
    }

    fun clear(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()

    fun allowed(ctx: Context, channelId: Long, serverId: Long): Boolean =
        serverId == 0L && channelId > 0L && supported(ctx) && !AppLock.locked(ctx) && !AppLock.decoy(ctx) &&
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getStringSet("ids", null)?.contains(channelId.toString()) == true

    /** Android n'ouvre une bulle que pour une conversation connue de lui : on la déclare, puis on relie la notification. */
    fun attach(ctx: Context, b: NotificationCompat.Builder, channelId: Long, name: String, avatar: Bitmap?) {
        val icon = if (avatar != null) IconCompat.createWithBitmap(avatar) else IconCompat.createWithResource(ctx, R.mipmap.ic_launcher)
        val id = "c$channelId"
        val open = Intent(ctx, MainActivity::class.java).setAction(Intent.ACTION_VIEW)
            .putExtra(Notifications.EXTRA_CHANNEL, channelId).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        runCatching {
            ShortcutManagerCompat.pushDynamicShortcut(
                ctx,
                ShortcutInfoCompat.Builder(ctx, id).setShortLabel(name.take(40)).setIcon(icon).setIntent(open).setLongLived(true)
                    .setLocusId(LocusIdCompat(id)).setPerson(Person.Builder().setName(name).setIcon(icon).setImportant(true).build()).setRank(5).build(),
            )
            val inside = Intent(ctx, BubbleActivity::class.java).setAction(Intent.ACTION_VIEW)
                .setData(android.net.Uri.parse("velox-bulle:$channelId")).putExtra(Notifications.EXTRA_CHANNEL, channelId)
            // Une bulle demande une intention modifiable ; elle ne vise que BubbleActivity.
            val pending = android.app.PendingIntent.getActivity(
                ctx, channelId.toInt(), inside, android.app.PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) android.app.PendingIntent.FLAG_MUTABLE else 0),
            )
            b.setShortcutId(id).setLocusId(LocusIdCompat(id))
                .setBubbleMetadata(NotificationCompat.BubbleMetadata.Builder(pending, icon).setDesiredHeight(560).build())
        }
    }
}

/** Raccourcis de l'icône (appui long) : nouveau message, scanner, dernière conversation, dernier vocal. */
object IconShortcuts {
    const val EXTRA_ACTION = "velox_action"

    fun set(ctx: Context, json: String) {
        val items = runCatching { JSONArray(json) }.getOrNull() ?: JSONArray()
        val list = mutableListOf(
            action(ctx, "new", "Nouveau message", R.drawable.ic_short_new, 0),
            action(ctx, "scan", "Scanner un code", R.drawable.ic_short_scan, 1),
        )
        // Zouplin verrouillé par un code : aucun nom sur l'écran d'accueil.
        if (!AppLock.enabled(ctx)) for (i in 0 until minOf(items.length(), 2)) {
            val o = items.optJSONObject(i) ?: continue
            val channel = o.optLong("channel")
            val name = o.optString("name").take(40)
            if (channel <= 0L || name.isBlank()) continue
            val voice = o.optString("kind") == "voice"
            val intent = Intent(ctx, MainActivity::class.java).setAction(Intent.ACTION_VIEW).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(Notifications.EXTRA_CHANNEL, channel).putExtra(Notifications.EXTRA_SERVER, o.optLong("server"))
            if (voice) intent.putExtra(EXTRA_ACTION, "voice")
            list += ShortcutInfoCompat.Builder(ctx, if (voice) "voice" else "c$channel").setShortLabel(if (voice) "Rejoindre $name" else name)
                .setIcon(IconCompat.createWithResource(ctx, if (voice) R.drawable.ic_short_voice else R.drawable.ic_short_user))
                .setLongLived(!voice).setIntent(intent).setRank(2 + i).build()
        }
        runCatching { ShortcutManagerCompat.setDynamicShortcuts(ctx, list.take(ShortcutManagerCompat.getMaxShortcutCountPerActivity(ctx))) }
    }

    private fun action(ctx: Context, name: String, label: String, icon: Int, rank: Int) =
        ShortcutInfoCompat.Builder(ctx, name).setShortLabel(label).setIcon(IconCompat.createWithResource(ctx, icon)).setRank(rank)
            .setIntent(Intent(ctx, MainActivity::class.java).setAction(Intent.ACTION_VIEW).putExtra(EXTRA_ACTION, name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
            .build()

    /** Déconnexion : plus aucun nom, y compris dans les conversations gardées par Android. */
    fun clear(ctx: Context) {
        runCatching {
            val ids = ShortcutManagerCompat.getDynamicShortcuts(ctx).map { it.id }
            ShortcutManagerCompat.removeAllDynamicShortcuts(ctx)
            if (Build.VERSION.SDK_INT >= 30) {
                val sm = ctx.getSystemService(ShortcutManager::class.java)
                val cached = sm.getShortcuts(ShortcutManager.FLAG_MATCH_CACHED).map { it.id }
                ShortcutManagerCompat.removeLongLivedShortcuts(ctx, (ids + cached).distinct())
            }
        }
    }
}
