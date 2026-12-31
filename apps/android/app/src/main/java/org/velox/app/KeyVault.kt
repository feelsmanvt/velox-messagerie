package org.velox.app

import android.app.KeyguardManager
import android.content.Context
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

/**
 * Clé des messages privés, gardée pour connecter un ordinateur par QR code. Chiffrée par une clé du coffre
 * Android, et rendue à l'interface seulement après l'empreinte, le visage ou un code tapé sur le téléphone.
 */
object KeyVault {
    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences("velox_vault", Context.MODE_PRIVATE)
    private fun deviceSecure(ctx: Context) = Build.VERSION.SDK_INT >= 29 && ctx.getSystemService(KeyguardManager::class.java).isDeviceSecure

    fun ready(ctx: Context, uid: Long): Boolean =
        !AppLock.decoy(ctx) && prefs(ctx).contains("k$uid") && (AppLock.enabled(ctx) || deviceSecure(ctx))

    fun save(ctx: Context, uid: Long, key: String) {
        if (uid <= 0L || key.length !in 100..1000) return
        runCatching {
            val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, MessageKeys.vault()) }
            val ct = c.doFinal(key.toByteArray())
            val e = Base64.getEncoder()
            prefs(ctx).edit().putString("k$uid", e.encodeToString(c.iv) + ":" + e.encodeToString(ct)).apply()
        }
    }

    fun forget(ctx: Context, uid: Long) = prefs(ctx).edit().remove("k$uid").apply()
    fun clear(ctx: Context) = prefs(ctx).edit().clear().apply()

    private fun read(ctx: Context, uid: Long): String? = runCatching {
        val (iv, ct) = prefs(ctx).getString("k$uid", null)!!.split(":").map { Base64.getDecoder().decode(it) }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, MessageKeys.vault(), GCMParameterSpec(128, iv)) }
        String(c.doFinal(ct))
    }.getOrNull()

    /** À appeler sur le fil de l'interface. `done(null)` : annulé. */
    fun open(a: MainActivity, uid: Long, done: (String?) -> Unit) {
        if (!ready(a, uid)) return done(null)
        val code = { a.verifyCode({ done(read(a, uid)) }, { done(null) }) }
        val ownLock = AppLock.enabled(a)
        if (Build.VERSION.SDK_INT < 29 || (ownLock && !AppLock.biometric(a))) return code()
        runCatching {
            val b = BiometricPrompt.Builder(a).setTitle("Connecter un ordinateur").setSubtitle("Confirmez que c'est bien vous")
            // Avec un code Zouplin, seule l'empreinte ou ce code comptent. Sinon : la sécurité du téléphone.
            if (ownLock) b.setNegativeButton("Utiliser le code", a.mainExecutor) { _, _ -> code() }
            else if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
            else @Suppress("DEPRECATION") b.setDeviceCredentialAllowed(true)
            b.build().authenticate(CancellationSignal(), a.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult?) = done(read(a, uid))
                override fun onAuthenticationError(errorCode: Int, errString: CharSequence?) = done(null)
            })
        }.onFailure { done(null) }
    }
}
