package org.velox.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONObject
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** AES-256-GCM, mêmes formats que le client Web (étiquette de 16 octets à la fin). */
object MessageCrypto {
    private fun unb64(s: String): ByteArray = Base64.getDecoder().decode(s)

    private fun open(key: ByteArray, iv: String, data: String): ByteArray =
        Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, unb64(iv)))
            doFinal(unb64(data))
        }

    private fun close(key: ByteArray, iv: ByteArray, data: ByteArray): ByteArray =
        Cipher.getInstance("AES/GCM/NoPadding").run {
            init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
            doFinal(data)
        }

    /** Même enveloppe que l'interface : une clé par message, rangée une fois par destinataire. */
    @JvmStatic
    fun encrypt(sender: Long, shared: Map<Long, String>, payload: String): String {
        val rnd = SecureRandom()
        fun bytes(n: Int) = ByteArray(n).also(rnd::nextBytes)
        val b64 = Base64.getEncoder()
        val key = bytes(32)
        val iv = bytes(12)
        val keys = JSONObject()
        for ((id, k) in shared) {
            val kiv = bytes(12)
            keys.put("$id", JSONObject().put("iv", b64.encodeToString(kiv)).put("k", b64.encodeToString(close(unb64(k), kiv, key))))
        }
        return JSONObject().put("v", 1).put("alg", "ecdh-p256+aes-256-gcm").put("sender", sender).put("iv", b64.encodeToString(iv))
            .put("ct", b64.encodeToString(close(key, iv, payload.toByteArray(Charsets.UTF_8)))).put("keys", keys).toString()
    }

    /** Empreinte d'une clé publique, identique à celle calculée par l'interface. */
    @JvmStatic
    fun fingerprint(jwk: String): String {
        val k = JSONObject(jwk)
        val h = MessageDigest.getInstance("SHA-256").digest("${k.getString("x")}.${k.getString("y")}".toByteArray(Charsets.UTF_8))
        return h.take(10).joinToString("") { "%02x".format(it) }.chunked(4).joinToString(" ")
    }

    /** Ouvre la clé du message avec la clé partagée du contact, puis le message. */
    @JvmStatic
    fun decrypt(shared: String, keyIv: String, key: String, iv: String, ct: String): String =
        String(open(open(unb64(shared), keyIv, key), iv, ct), Charsets.UTF_8)
}

/**
 * Clés de lecture des contacts et noms des groupes et salons, transmis par l'interface.
 * Rangés dans le stockage privé, chiffrés par une clé du coffre Android qui ne quitte pas le téléphone.
 */
object MessageKeys {
    private const val PREFS = "velox_message_keys"
    private const val ALIAS = "velox_message_keys"

    @Volatile
    private var cache: JSONObject? = null

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    internal fun vault(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            generateKey()
        }
    }

    @Synchronized
    fun save(ctx: Context, json: String) {
        runCatching {
            val data = JSONObject(json)
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, vault()) }
            val e = Base64.getEncoder()
            val ct = c.doFinal(json.toByteArray(Charsets.UTF_8))
            prefs(ctx).edit().putString("iv", e.encodeToString(c.iv)).putString("data", e.encodeToString(ct)).apply()
            cache = data
        }
    }

    @Synchronized
    fun clear(ctx: Context) {
        cache = null
        prefs(ctx).edit().clear().apply()
    }

    @Synchronized
    private fun data(ctx: Context, me: Long): JSONObject? {
        val d = cache ?: runCatching {
            val p = prefs(ctx)
            val iv = p.getString("iv", null) ?: return null
            val ct = p.getString("data", null) ?: return null
            val dec = Base64.getDecoder()
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, vault(), GCMParameterSpec(128, dec.decode(iv))) }
            JSONObject(String(c.doFinal(dec.decode(ct)), Charsets.UTF_8))
        }.getOrNull()?.also { cache = it }
        // Données d'un autre compte du téléphone : ignorées.
        return d?.takeIf { me != 0L && it.optLong("user") == me }
    }

    /** Nom du groupe ou du salon (null pour une conversation à deux ou inconnue). */
    fun title(ctx: Context, me: Long, channelId: Long): String? =
        data(ctx, me)?.optJSONObject("titles")?.optString("$channelId", "")?.ifBlank { null }

    /** Les clés pour répondre à un message privé sont-elles sur ce téléphone ? */
    fun canReply(ctx: Context, me: Long): Boolean =
        data(ctx, me)?.let { it.optJSONObject("prints") != null && it.optJSONObject("keys")?.has("$me") == true } == true

    /**
     * Chiffre une réponse pour tous les membres. `server` : clés publiques annoncées par le serveur.
     * Null s'il manque une clé ou si l'une d'elles n'est plus celle vérifiée par l'interface.
     */
    fun seal(ctx: Context, me: Long, channel: Long, ids: Set<Long>, server: JSONObject, text: String): String? = runCatching {
        val d = data(ctx, me) ?: return null
        val keys = d.getJSONObject("keys")
        val prints = d.getJSONObject("prints")
        val shared = ids.associateWith { id ->
            val k = keys.optString("$id", "").ifBlank { null } ?: return null
            if (server.isNull("$id") || MessageCrypto.fingerprint(server.getString("$id")) != prints.optString("$id", "")) return null
            k
        }
        val payload = JSONObject().put("text", text).put("attachments", org.json.JSONArray()).put("mentions", org.json.JSONArray()).put("ch", channel)
        MessageCrypto.encrypt(me, shared, payload.toString())
    }.getOrNull()

    /** Texte à afficher pour un message chiffré, ou null s'il ne peut pas être lu ici. */
    fun read(ctx: Context, me: Long, d: JSONObject): String? = runCatching {
        val e = JSONObject(d.getString("content"))
        val sender = e.getLong("sender")
        // Auteur annoncé par le serveur différent de celui qui a chiffré : on n'affiche rien.
        if (sender != d.optLong("author_id")) return null
        val shared = data(ctx, me)?.optJSONObject("keys")?.optString("$sender", "")?.ifBlank { null } ?: return null
        val mine = e.getJSONObject("keys").getJSONObject("$me")
        val p = JSONObject(MessageCrypto.decrypt(shared, mine.getString("iv"), mine.getString("k"), e.getString("iv"), e.getString("ct")))
        val ch = p.optLong("ch", 0L)
        if (ch != 0L && ch != d.optLong("channel_id")) return null
        val text = plain(ctx, me, p.optString("text", ""))
        text.ifBlank { null } ?: attachment(p.optJSONArray("attachments")?.optJSONObject(0), d.optString("kind"))
    }.getOrNull()

    fun attachment(a: JSONObject?, kind: String): String? {
        val mime = a?.optString("mime", "") ?: return null
        return when {
            kind == "voice" -> "Message vocal"
            mime == "image/gif" -> "GIF"
            mime.startsWith("image/") -> "Photo"
            mime.startsWith("video/") -> "Vidéo"
            mime.startsWith("audio/") -> "Fichier audio"
            else -> a.optString("name", "").ifBlank { null }?.let { "Fichier : $it" } ?: "Fichier"
        }
    }

    /** Markdown, mentions et emojis de serveur ramenés à du texte simple ; les spoilers restent cachés. */
    fun plain(ctx: Context, me: Long, src: String): String {
        val names = data(ctx, me)?.optJSONObject("names")
        return src.replace(Regex("<@!?(\\d+)>")) { m ->
            val id = m.groupValues[1]
            "@" + if (id == "$me") "vous" else names?.optString(id, "")?.ifBlank { null } ?: "membre"
        }
            .replace(Regex("<@&\\d+>"), "@rôle")
            .replace(Regex("<#\\d+>"), "#salon")
            .replace(Regex("<a?:(\\w+):\\d+>"), ":$1:")
            .replace(Regex("\\|\\|[\\s\\S]*?\\|\\|"), "▒▒▒")
            .replace(Regex("[*~`]"), "")
            .trim()
            .take(500)
    }
}
