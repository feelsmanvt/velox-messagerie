package org.velox.app

import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.os.Build
import android.os.SystemClock
import android.util.Base64
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * Verrouillage de VELOX sur ce téléphone : code à 6 chiffres, empreinte ou visage, et écran protégé.
 * Le code n'est jamais envoyé ni donné à l'interface Web : seule son empreinte est gardée, dans le stockage
 * privé de l'application. Les essais ratés font attendre de plus en plus longtemps.
 */
object AppLock {
    private const val FREE_TRIES = 5
    private const val ROUNDS = 120_000

    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences("velox_lock", Context.MODE_PRIVATE)

    /** Le bon code a été donné depuis le démarrage de l'application. Faux au départ : verrouillé. */
    @Volatile private var unlocked = false
    /** Moment où VELOX est passé en arrière-plan (horloge du téléphone allumé, non modifiable), 0 si visible. */
    @Volatile private var awaySince = 0L
    @Volatile private var checks = 0

    fun enabled(ctx: Context) = prefs(ctx).contains("hash")
    fun secure(ctx: Context) = prefs(ctx).getBoolean("secure", false)
    fun setSecure(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("secure", on).apply()
    fun setDelay(ctx: Context, s: Int) = prefs(ctx).edit().putInt("delay", s.coerceIn(0, 3600)).apply()
    fun setBiometric(ctx: Context, on: Boolean) = prefs(ctx).edit().putBoolean("biometric", on && canBiometric(ctx)).apply()
    fun biometric(ctx: Context) = prefs(ctx).getBoolean("biometric", false) && canBiometric(ctx)

    /** Empreinte ou visage enregistré dans Android, à un niveau de sécurité suffisant. */
    fun canBiometric(ctx: Context): Boolean = Build.VERSION.SDK_INT >= 29 && runCatching {
        val m = ctx.getSystemService(BiometricManager::class.java)
        @Suppress("DEPRECATION")
        val r = if (Build.VERSION.SDK_INT >= 30) m.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK) else m.canAuthenticate()
        r == BiometricManager.BIOMETRIC_SUCCESS
    }.getOrDefault(false)

    fun state(ctx: Context): String = JSONObject()
        .put("enabled", enabled(ctx)).put("delay", prefs(ctx).getInt("delay", 60))
        .put("biometric", biometric(ctx)).put("canBiometric", canBiometric(ctx)).put("secure", secure(ctx)).toString()

    fun locked(ctx: Context): Boolean {
        if (!enabled(ctx)) return false
        val since = awaySince
        if (unlocked && since > 0L && SystemClock.elapsedRealtime() - since >= prefs(ctx).getInt("delay", 60) * 1000L) unlocked = false
        return !unlocked
    }

    fun away() { if (awaySince == 0L) awaySince = SystemClock.elapsedRealtime() }
    fun back() { awaySince = 0L }
    fun open() { unlocked = true }

    private fun hash(code: String, salt: ByteArray): ByteArray =
        SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(PBEKeySpec(code.toCharArray(), salt, ROUNDS, 256)).encoded

    fun set(ctx: Context, code: String) {
        val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
        prefs(ctx).edit().putString("salt", Base64.encodeToString(salt, Base64.NO_WRAP))
            .putString("hash", Base64.encodeToString(hash(code, salt), Base64.NO_WRAP)).remove("fails").remove("waitFrom").apply()
        unlocked = true
    }

    fun disable(ctx: Context) = prefs(ctx).edit().remove("hash").remove("salt").remove("fails").remove("waitFrom").remove("biometric").apply()

    private fun matches(ctx: Context, code: String): Boolean {
        val p = prefs(ctx)
        val salt = Base64.decode(p.getString("salt", null) ?: return false, Base64.NO_WRAP)
        val good = Base64.decode(p.getString("hash", null) ?: return false, Base64.NO_WRAP)
        return MessageDigest.isEqual(good, hash(code, salt))
    }

    /** Secondes à attendre avant le prochain essai. Redémarrer le téléphone recommence l'attente. */
    fun wait(ctx: Context): Int {
        val p = prefs(ctx)
        val fails = p.getInt("fails", 0)
        if (fails < FREE_TRIES) return 0
        val total = (30_000L shl (fails - FREE_TRIES).coerceAtMost(7)).coerceAtMost(3_600_000L)
        val now = SystemClock.elapsedRealtime()
        var from = p.getLong("waitFrom", now)
        if (from > now) { from = now; p.edit().putLong("waitFrom", now).apply() }
        return ((from + total - now).coerceAtLeast(0L) + 999).div(1000).toInt()
    }

    fun check(ctx: Context, code: String): Boolean {
        if (wait(ctx) > 0) return false
        val p = prefs(ctx)
        // Essai compté avant la vérification : quitter l'application au bon moment ne l'efface pas.
        val fails = p.getInt("fails", 0) + 1
        p.edit().putInt("fails", fails).putLong("waitFrom", SystemClock.elapsedRealtime()).commit()
        if (!matches(ctx, code)) return false
        p.edit().remove("fails").remove("waitFrom").apply()
        return true
    }

    /** L'interface refuse ce code pour les discussions masquées. Peu d'essais : elle ne peut pas le deviner. */
    fun isCode(ctx: Context, code: String): Boolean = enabled(ctx) && code.length == 6 && checks++ < 20 && matches(ctx, code)
}
