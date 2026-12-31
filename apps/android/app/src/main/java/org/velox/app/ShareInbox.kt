package org.velox.app

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.WebResourceResponse
import androidx.core.content.IntentCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.UUID

/**
 * Menu « Partager » d'Android : fichiers et texte reçus d'une autre application. Rien ne part tout seul,
 * la personne choisit les conversations dans l'écran « Envoyer vers… ».
 * Les fichiers sont servis à la page sous /__share/<lot>/<numéro>, sans passer par le réseau.
 */
object ShareInbox {
    private const val MAX_FILES = 10

    private class Batch(val id: String, val text: String, val uris: List<Uri>)

    @Volatile
    private var batch: Batch? = null

    /** Range le contenu partagé. Renvoie false si l'intention n'est pas un partage utilisable. */
    fun take(ctx: Context, i: Intent?): Boolean {
        if (i == null || (i.action != Intent.ACTION_SEND && i.action != Intent.ACTION_SEND_MULTIPLE)) return false
        // Retour par la liste des applications récentes : ce partage a déjà été traité.
        if (i.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return false
        val list = runCatching {
            if (i.action == Intent.ACTION_SEND) listOfNotNull(IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java))
            else IntentCompat.getParcelableArrayListExtra(i, Intent.EXTRA_STREAM, Uri::class.java).orEmpty().filterNotNull()
        }.getOrDefault(emptyList())
        // content:// seulement, et jamais nos propres fichiers : une autre application ne peut pas
        // faire lire à Zouplin un fichier de son stockage privé.
        val safe = list.filter { it.scheme == "content" && it.authority?.substringAfter('@')?.startsWith(ctx.packageName) == false }.distinct().take(MAX_FILES)
        val text = runCatching { i.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString() }.getOrNull().orEmpty().trim().take(4000)
        i.action = Intent.ACTION_MAIN
        i.removeExtra(Intent.EXTRA_STREAM)
        i.removeExtra(Intent.EXTRA_TEXT)
        if (safe.isEmpty() && text.isEmpty()) return false
        batch = Batch(UUID.randomUUID().toString(), text, safe)
        return true
    }

    fun clear() { batch = null }

    /** {id, text, files: [{name, mime, size}]}, ou une chaîne vide s'il n'y a rien. */
    fun json(ctx: Context): String {
        val b = batch ?: return ""
        val files = JSONArray()
        b.uris.forEach { u ->
            var name = "fichier"
            var size = 0L
            runCatching {
                ctx.contentResolver.query(u, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        if (!c.isNull(0)) name = c.getString(0)
                        if (!c.isNull(1)) size = c.getLong(1)
                    }
                }
            }
            files.put(JSONObject().put("name", name.replace(Regex("[\\\\/\\p{Cntrl}]"), "_").take(120)).put("mime", mime(ctx, u)).put("size", size))
        }
        return JSONObject().put("id", b.id).put("text", b.text).put("files", files).toString()
    }

    private fun mime(ctx: Context, u: Uri) = runCatching { ctx.contentResolver.getType(u) }.getOrNull()?.takeIf { it.matches(Regex("[\\w.+-]+/[\\w.+-]+")) } ?: "application/octet-stream"

    fun serve(ctx: Context, path: String): WebResourceResponse? {
        if (!path.startsWith("/__share/")) return null
        val parts = path.removePrefix("/__share/").split('/')
        val b = batch
        val uri = parts.getOrNull(1)?.toIntOrNull()?.let { b?.uris?.getOrNull(it) }
        if (b == null || parts.size != 2 || parts[0] != b.id || uri == null) return notFound()
        return runCatching {
            val type = mime(ctx, uri)
            // Une page ou un SVG reçu ne doit jamais s'exécuter sur l'adresse de Zouplin.
            val safe = if (Regex("(image/(png|jpe?g|gif|webp|avif|bmp|heic|heif))|((video|audio)/.+)").matches(type)) type else "application/octet-stream"
            WebResourceResponse(safe, null, ctx.contentResolver.openInputStream(uri) ?: return notFound()).apply {
                responseHeaders = mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff")
            }
        }.getOrElse { notFound() }
    }

    private fun notFound() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
}
