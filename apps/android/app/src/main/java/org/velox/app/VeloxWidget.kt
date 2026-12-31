package org.velox.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import org.json.JSONObject

/**
 * Widget d'écran d'accueil : messages privés non lus, mentions et flammes du jour.
 * Les chiffres viennent de l'interface Zouplin (VeloxAndroid.setWidgetData) et restent sur le téléphone.
 */
class VeloxWidget : AppWidgetProvider() {

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        for (id in ids) manager.updateAppWidget(id, views(context))
    }

    companion object {
        private const val PREFS = "velox_widget"
        private const val KEY = "data"

        /** Enregistre les chiffres reçus de l'interface et redessine tous les widgets. */
        fun save(context: Context, json: String) {
            if (json.length > 2000) return
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, json).apply()
            refresh(context)
        }

        /** Efface les chiffres (déconnexion). */
        fun clear(context: Context) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(KEY).apply()
            refresh(context)
        }

        fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, VeloxWidget::class.java))
            for (id in ids) manager.updateAppWidget(id, views(context))
        }

        private fun views(context: Context): RemoteViews {
            val v = RemoteViews(context.packageName, R.layout.widget_velox)
            val raw = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null)
            val d = runCatching { JSONObject(raw ?: "{}") }.getOrDefault(JSONObject())
            if (raw == null) {
                v.setTextViewText(R.id.w_dms, "–")
                v.setTextViewText(R.id.w_mentions, "–")
                v.setTextViewText(R.id.w_flames, "–")
                v.setTextViewText(R.id.w_status, "Ouvrez Zouplin pour afficher vos non-lus")
            } else {
                val dms = d.optInt("dms"); val mentions = d.optInt("mentions")
                val flames = d.optInt("flames"); val todo = d.optInt("flames_todo")
                v.setTextViewText(R.id.w_dms, dms.toString())
                v.setTextViewText(R.id.w_mentions, mentions.toString())
                v.setTextViewText(R.id.w_flames, if (flames > 0) "$todo/$flames" else "0")
                v.setTextViewText(
                    R.id.w_status,
                    when {
                        todo > 0 -> "🔥 $todo flamme${if (todo > 1) "s" else ""} à entretenir aujourd'hui"
                        flames > 0 -> "🔥 Flammes du jour entretenues"
                        dms + mentions == 0 -> "Tout est lu ✓"
                        else -> "Nouveaux messages"
                    },
                )
            }
            val open = Intent(context, MainActivity::class.java).apply { flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP }
            v.setOnClickPendingIntent(R.id.w_root, PendingIntent.getActivity(context, 4242, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            return v
        }
    }
}
