package org.velox.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.webkit.WebResourceResponse
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest

/**
 * Images gardées pour la lecture hors ligne (option « Garder aussi les images »), 200 Mo au plus et
 * seulement en Wi-Fi. Celles des messages privés sont gardées telles quelles : chiffrées.
 */
object OfflineImages {
    private const val MAX = 200L * 1024 * 1024
    private const val MAX_FILE = 8L * 1024 * 1024
    private val PATH = Regex("/media/[A-Za-z0-9._/-]{1,200}")
    private val client by lazy { OkHttpClient() }
    private val worker = java.util.concurrent.Executors.newSingleThreadExecutor()

    private fun dir(ctx: Context) = File(ctx.filesDir, "images-hors-ligne")
    private fun file(ctx: Context, path: String) =
        File(dir(ctx), MessageDigest.getInstance("SHA-256").digest(path.toByteArray()).joinToString("") { "%02x".format(it) })

    private fun caps(ctx: Context) = ctx.getSystemService(ConnectivityManager::class.java).let { it.getNetworkCapabilities(it.activeNetwork) }
    fun online(ctx: Context) = caps(ctx)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    private fun wifi(ctx: Context) = caps(ctx)?.run {
        (hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) && hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    } == true

    fun bytes(ctx: Context): Long = dir(ctx).listFiles()?.sumOf { it.length() } ?: 0L
    fun clear(ctx: Context) { worker.execute { dir(ctx).deleteRecursively() } }

    fun keep(ctx: Context, path: String) {
        if (!PATH.matches(path) || ".." in path) return
        worker.execute {
            runCatching {
                val f = file(ctx, path)
                if (f.exists() || !wifi(ctx) || bytes(ctx) >= MAX - MAX_FILE) return@execute
                client.newCall(Request.Builder().url(BuildConfig.VELOX_URL.trimEnd('/') + path).build()).execute().use { r ->
                    val b = r.body
                    if (!r.isSuccessful || b == null || b.contentLength() !in 1..MAX_FILE) return@use
                    dir(ctx).mkdirs()
                    val tmp = File(f.path + ".tmp")
                    tmp.outputStream().use { o -> b.byteStream().copyTo(o) }
                    tmp.renameTo(f)
                }
            }
        }
    }

    /** Sans réseau seulement : avec du réseau, la page charge l'image normalement. */
    fun serve(ctx: Context, path: String): WebResourceResponse? {
        if (!path.startsWith("/media/") || online(ctx)) return null
        val f = file(ctx, path).takeIf { it.exists() } ?: return null
        return runCatching {
            val bytes = f.readBytes()
            WebResourceResponse(kind(bytes), null, ByteArrayInputStream(bytes)).apply { responseHeaders = mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff") }
        }.getOrNull()
    }

    private fun kind(b: ByteArray): String {
        fun at(i: Int, s: String) = b.size >= i + s.length && s.indices.all { b[i + it] == s[it].code.toByte() }
        return when {
            at(1, "PNG") -> "image/png"
            b.size > 2 && b[0] == 0xFF.toByte() && b[1] == 0xD8.toByte() -> "image/jpeg"
            at(0, "GIF8") -> "image/gif"
            at(8, "WEBP") -> "image/webp"
            at(4, "ftypavif") -> "image/avif"
            else -> "application/octet-stream"
        }
    }
}
