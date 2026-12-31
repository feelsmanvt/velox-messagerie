package org.velox.app

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.util.Size
import android.webkit.WebResourceResponse
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream

/**
 * Galerie intégrée du bouton « + » : photos et vidéos de l'appareil, lues via MediaStore
 * après l'autorisation Android (demandée une seule fois).
 * Les miniatures et fichiers sont servis à la WebView sur l'origine Zouplin, sous /__gallery/…,
 * interceptés localement : ils ne passent jamais par le réseau.
 */
object Gallery {

    /** Permissions à demander selon la version d'Android. */
    fun permissions(): Array<String> = when {
        Build.VERSION.SDK_INT >= 34 -> arrayOf(
            Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED,
        )
        Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO)
        else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
    }

    private fun has(ctx: Context, p: String) = ContextCompat.checkSelfPermission(ctx, p) == PackageManager.PERMISSION_GRANTED

    /** "granted" (toute la galerie), "partial" (photos choisies par l'utilisateur, Android 14+) ou "denied". */
    fun status(ctx: Context): String = when {
        Build.VERSION.SDK_INT >= 33 && (has(ctx, Manifest.permission.READ_MEDIA_IMAGES) || has(ctx, Manifest.permission.READ_MEDIA_VIDEO)) -> "granted"
        Build.VERSION.SDK_INT >= 34 && has(ctx, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) -> "partial"
        Build.VERSION.SDK_INT < 33 && has(ctx, Manifest.permission.READ_EXTERNAL_STORAGE) -> "granted"
        else -> "denied"
    }

    private fun uriOf(kind: Char, id: Long): Uri = ContentUris.withAppendedId(
        if (kind == 'v') MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id,
    )

    /** Photos et vidéos, les plus récentes d'abord : [{key, kind, mime, name, size, w, h, duration}]. */
    fun list(ctx: Context, offset: Int, limit: Int): String {
        val out = JSONArray()
        if (status(ctx) == "denied") return out.toString()
        val cols = arrayOf(
            MediaStore.Files.FileColumns._ID, MediaStore.Files.FileColumns.MEDIA_TYPE, MediaStore.Files.FileColumns.MIME_TYPE,
            MediaStore.Files.FileColumns.DISPLAY_NAME, MediaStore.Files.FileColumns.SIZE, MediaStore.Files.FileColumns.WIDTH,
            MediaStore.Files.FileColumns.HEIGHT, MediaStore.Files.FileColumns.DATE_ADDED, "duration",
        )
        val where = "${MediaStore.Files.FileColumns.MEDIA_TYPE} IN (${MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE}, ${MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO})"
        val sort = "${MediaStore.Files.FileColumns.DATE_ADDED} DESC"
        val uri = MediaStore.Files.getContentUri("external")
        val cursor = if (Build.VERSION.SDK_INT >= 26) {
            val args = android.os.Bundle().apply {
                putString(android.content.ContentResolver.QUERY_ARG_SQL_SELECTION, where)
                putString(android.content.ContentResolver.QUERY_ARG_SQL_SORT_ORDER, sort)
                putInt(android.content.ContentResolver.QUERY_ARG_LIMIT, limit.coerceIn(1, 200))
                putInt(android.content.ContentResolver.QUERY_ARG_OFFSET, offset.coerceAtLeast(0))
            }
            ctx.contentResolver.query(uri, cols, args, null)
        } else null
        cursor?.use { c ->
            while (c.moveToNext()) {
                val video = c.getInt(1) == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO
                val kind = if (video) 'v' else 'i'
                out.put(JSONObject().apply {
                    put("key", "$kind${c.getLong(0)}")
                    put("kind", if (video) "video" else "image")
                    put("mime", c.getString(2) ?: if (video) "video/mp4" else "image/jpeg")
                    put("name", c.getString(3) ?: "fichier")
                    put("size", c.getLong(4))
                    put("w", c.getInt(5))
                    put("h", c.getInt(6))
                    put("duration", if (c.isNull(8)) 0 else c.getLong(8))
                })
            }
        }
        return out.toString()
    }

    /** Réponse locale pour /__gallery/thumb/<clé> et /__gallery/file/<clé>, ou null si non concerné. */
    fun serve(ctx: Context, path: String): WebResourceResponse? {
        if (!path.startsWith("/__gallery/")) return null
        val parts = path.removePrefix("/__gallery/").split('/')
        if (parts.size != 2 || status(ctx) == "denied") return notFound()
        val key = parts[1]
        val kind = key.firstOrNull() ?: return notFound()
        val id = key.drop(1).toLongOrNull() ?: return notFound()
        if (kind != 'i' && kind != 'v') return notFound()
        val uri = uriOf(kind, id)
        return runCatching {
            when (parts[0]) {
                "thumb" -> {
                    val bmp = if (Build.VERSION.SDK_INT >= 29) ctx.contentResolver.loadThumbnail(uri, Size(320, 320), null)
                    else @Suppress("DEPRECATION") (if (kind == 'v') MediaStore.Video.Thumbnails.getThumbnail(ctx.contentResolver, id, MediaStore.Video.Thumbnails.MINI_KIND, null)
                    else MediaStore.Images.Thumbnails.getThumbnail(ctx.contentResolver, id, MediaStore.Images.Thumbnails.MINI_KIND, null))
                    val buf = ByteArrayOutputStream()
                    bmp.compress(Bitmap.CompressFormat.JPEG, 80, buf)
                    WebResourceResponse("image/jpeg", null, ByteArrayInputStream(buf.toByteArray())).apply {
                        responseHeaders = mapOf("Cache-Control" to "private, max-age=3600")
                    }
                }
                "file" -> {
                    val mime = ctx.contentResolver.getType(uri) ?: "application/octet-stream"
                    val stream = ctx.contentResolver.openInputStream(uri) ?: return notFound()
                    WebResourceResponse(mime, null, stream).apply { responseHeaders = mapOf("Cache-Control" to "no-store") }
                }
                else -> notFound()
            }
        }.getOrElse { notFound() }
    }

    private fun notFound() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
}
