package org.velox.app

import android.content.Context
import android.webkit.JavascriptInterface

/**
 * Pont minimal exposé au client Web sous le nom `VeloxAndroid`.
 * Volontairement restreint : pas de contacts ni de données de l'appareil ; les photos et vidéos
 * seulement après l'autorisation Android (galerie du bouton « + »).
 */
class VeloxBridge(private val context: Context, private val js: (String) -> Unit = {}) {

    companion object {
        @Volatile
        var foreground: Boolean = false

        /** Appel vocal/vidéo en cours dans le client Web : active la fenêtre flottante (PiP). */
        @Volatile
        var inCall: Boolean = false
    }

    @JavascriptInterface
    fun notify(title: String, body: String, channelId: Long, serverId: Long) {
        // Application en arrière-plan avec le service connecté : c'est lui qui notifie (pas de doublon).
        if (!foreground && PushService.connected) return
        Notifications.show(context, title.take(80), if (AppLock.locked(context)) context.getString(R.string.new_message) else body.take(240), channelId, serverId)
    }

    /** Comme notify, sans son ni vibration (salon ou MP réglé « sans son »). */
    @JavascriptInterface
    fun notifySilent(title: String, body: String, channelId: Long, serverId: Long) {
        if (!foreground && PushService.connected) return
        Notifications.show(context, title.take(80), if (AppLock.locked(context)) context.getString(R.string.new_message) else body.take(240), channelId, serverId, silent = true)
    }

    /** Jeton de session confié au service d'arrière-plan (stockage privé de l'application). */
    @JavascriptInterface
    fun setSession(token: String) {
        if (token.length in 16..512) PushService.saveSession(context, token)
    }

    /** Déconnexion : on oublie le jeton et on coupe la connexion d'arrière-plan. */
    @JavascriptInterface
    fun clearSession() {
        VeloxWidget.clear(context.applicationContext)
        IconShortcuts.clear(context.applicationContext)
        Bubbles.clear(context.applicationContext)
        PushService.saveSession(context, null)
        MessageKeys.clear(context.applicationContext)
        Notifications.clearMessages(context.applicationContext)
        PushService.stop(context)
    }

    /** De quoi afficher le contenu des messages chiffrés dans les notifications (voir MessageKeys). */
    @JavascriptInterface
    fun setContactKeys(json: String) {
        if (json.length <= 2_000_000) MessageKeys.save(context.applicationContext, json)
    }

    /** Contenu reçu par le menu « Partager » d'Android (voir ShareInbox), ou une chaîne vide. */
    @JavascriptInterface
    fun sharedItems(): String = ShareInbox.json(context)

    @JavascriptInterface
    fun clearShared() = ShareInbox.clear()

    /** Clés d'accès (empreinte, visage, code) disponibles dans cette version d'Android. */
    @JavascriptInterface
    fun passkeys(): Boolean = MainActivity.passkeys

    /** Verrouillage et écran protégé (voir AppLock). Le code se tape dans l'application, jamais dans la page. */
    @JavascriptInterface
    fun lockState(): String = AppLock.state(context)

    @JavascriptInterface
    fun lockSetup() { (context as? MainActivity)?.lockSetup() }

    @JavascriptInterface
    fun lockChange() { (context as? MainActivity)?.lockChange() }

    @JavascriptInterface
    fun lockDisable() { (context as? MainActivity)?.lockDisable() }

    @JavascriptInterface
    fun setLockDelay(seconds: Int) { AppLock.setDelay(context, seconds); lockChanged() }

    @JavascriptInterface
    fun setLockBiometric(on: Boolean) { AppLock.setBiometric(context, on); lockChanged() }

    @JavascriptInterface
    fun setSecureScreen(on: Boolean) { AppLock.setSecure(context, on); (context as? MainActivity)?.applySecure(); lockChanged() }

    @JavascriptInterface
    fun isLockCode(code: String): Boolean = AppLock.isCode(context, code)

    @JavascriptInterface
    fun emergencySetup() { (context as? MainActivity)?.emergencySetup() }

    @JavascriptInterface
    fun emergencyRemove() { (context as? MainActivity)?.emergencyRemove() }

    @JavascriptInterface
    fun setEmergencyErase(on: Boolean) { AppLock.setErases(context, on); lockChanged() }

    /** Clé des messages privés, pour connecter un ordinateur (voir KeyVault). */
    @JavascriptInterface
    fun vaultReady(uid: Long): Boolean = KeyVault.ready(context, uid)

    @JavascriptInterface
    fun vaultSave(uid: Long, key: String) = KeyVault.save(context, uid, key)

    @JavascriptInterface
    fun vaultForget(uid: Long) = KeyVault.forget(context, uid)

    @JavascriptInterface
    fun vaultOpen(uid: Long) {
        val a = context as? MainActivity ?: return
        a.runOnUiThread { KeyVault.open(a, uid) { k -> js("window.__veloxVault && window.__veloxVault(${if (k == null) "null" else org.json.JSONObject.quote(k)})") } }
    }

    private fun lockChanged() { (context as? MainActivity)?.lockChanged() }

    /** Images de la lecture hors ligne (voir OfflineImages). */
    @JavascriptInterface
    fun offlineKeep(path: String) = OfflineImages.keep(context.applicationContext, path)

    @JavascriptInterface
    fun offlineBytes(): String = OfflineImages.bytes(context).toString()

    @JavascriptInterface
    fun offlineClear() = OfflineImages.clear(context.applicationContext)

    @JavascriptInterface
    fun setBackground(enabled: Boolean) {
        PushService.setEnabled(context.applicationContext, enabled)
    }

    @JavascriptInterface
    fun setInCall(active: Boolean) {
        inCall = active
        android.os.Handler(android.os.Looper.getMainLooper()).post {
            CallAudio.set(context.applicationContext, active)
            if (active) CallService.start(context.applicationContext) else CallService.stop(context.applicationContext)
        }
    }

    /** Widget d'écran d'accueil : non-lus et flammes du jour (JSON calculé par l'interface). */
    @JavascriptInterface
    fun setWidgetData(json: String) {
        VeloxWidget.save(context.applicationContext, json)
    }

    // Lecture à voix haute avec la voix du téléphone, sans connexion.
    private val main = android.os.Handler(android.os.Looper.getMainLooper())
    private var tts: android.speech.tts.TextToSpeech? = null

    @JavascriptInterface
    fun speak(text: String, rate: Float, id: Long) {
        val say = text.take(3900)
        fun go(t: android.speech.tts.TextToSpeech) {
            t.setSpeechRate(rate.coerceIn(0.5f, 2f))
            // Une voix « en ligne » enverrait le texte à une autre entreprise : on garde une voix installée.
            runCatching { if (t.voice?.isNetworkConnectionRequired != false) t.voices?.firstOrNull { !it.isNetworkConnectionRequired && it.locale.language == java.util.Locale.getDefault().language }?.let { t.voice = it } }
            if (runCatching { t.voice?.isNetworkConnectionRequired }.getOrNull() != false) return spoken(id)
            t.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                override fun onStart(u: String?) {}
                override fun onDone(u: String?) = spoken(u?.toLongOrNull() ?: 0L)
                @Deprecated("Deprecated in Java")
                override fun onError(u: String?) = spoken(u?.toLongOrNull() ?: 0L)
            })
            if (t.speak(say, android.speech.tts.TextToSpeech.QUEUE_FLUSH, null, id.toString()) != android.speech.tts.TextToSpeech.SUCCESS) spoken(id)
        }
        main.post {
            tts?.let { return@post go(it) }
            tts = android.speech.tts.TextToSpeech(context.applicationContext) { s -> main.post { if (s == android.speech.tts.TextToSpeech.SUCCESS) tts?.let { go(it) } else { tts = null; spoken(id) } } }
        }
    }

    @JavascriptInterface
    fun stopSpeaking() { main.post { tts?.stop() } }

    private fun spoken(id: Long) { main.post { js("window.__veloxSpoken && window.__veloxSpoken($id)") } }

    fun release() { tts?.shutdown(); tts = null }

    /** Bulles de discussion (Android 11 et plus) : conversations qui peuvent en ouvrir une. */
    @JavascriptInterface
    fun bubblesSupported(): Boolean = Bubbles.supported(context)

    @JavascriptInterface
    fun setBubbles(json: String) { if (json.length <= 20_000) Bubbles.save(context.applicationContext, json) }

    /** Raccourcis de l'icône : dernière conversation et dernier salon vocal. */
    @JavascriptInterface
    fun setShortcuts(json: String) { if (json.length <= 4_000) IconShortcuts.set(context.applicationContext, json) }

    /** Depuis une bulle : ouvre la conversation dans l'application entière. */
    @JavascriptInterface
    fun openFull(channelId: Long) {
        context.startActivity(
            android.content.Intent(context, MainActivity::class.java).putExtra(Notifications.EXTRA_CHANNEL, channelId)
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK or android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP),
        )
    }

    @JavascriptInterface
    fun version(): String = BuildConfig.VERSION_NAME

    /** Galerie intégrée : "granted", "partial" ou "denied". */
    @JavascriptInterface
    fun galleryStatus(): String = Gallery.status(context)

    /** Demande l'accès aux photos ; la réponse arrive dans window.__veloxGallery(statut). */
    @JavascriptInterface
    fun requestGallery() { (context as? MainActivity)?.requestGallery() }

    /** Photos et vidéos récentes (JSON), miniatures sur /__gallery/thumb/<clé>, fichier sur /__gallery/file/<clé>. */
    @JavascriptInterface
    fun galleryList(offset: Int, limit: Int): String = Gallery.list(context, offset, limit)

    /** Ouvre un lien https (téléchargement de mise à jour) dans le navigateur du téléphone. */
    @JavascriptInterface
    fun openUrl(url: String) {
        val uri = android.net.Uri.parse(url)
        if (uri.scheme != "https") return
        val intent = android.content.Intent(android.content.Intent.ACTION_VIEW, uri).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(intent) }
    }

    /** Télécharge la nouvelle version de l'application et ouvre la confirmation d'Android. */
    @JavascriptInterface
    fun installUpdate(url: String) = AppUpdate.install(context, url)

    @JavascriptInterface
    fun isForeground(): Boolean = foreground

    /**
     * Enregistre un fichier reçu (déjà déchiffré par le client Web) dans « Téléchargements ».
     * Le WebView ne sait pas télécharger les adresses blob: des pièces jointes chiffrées.
     * Renvoie true si l'enregistrement a réussi.
     */
    @JavascriptInterface
    fun saveFile(name: String, mime: String, base64: String): Boolean {
        val safeName = name.replace(Regex("[\\\\/:*?\"<>|\\p{Cntrl}]"), "_").take(120).ifBlank { "fichier" }
        val type = mime.ifBlank { "application/octet-stream" }
        return runCatching {
            val bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                val values = android.content.ContentValues().apply {
                    put(android.provider.MediaStore.Downloads.DISPLAY_NAME, safeName)
                    put(android.provider.MediaStore.Downloads.MIME_TYPE, type)
                    put(android.provider.MediaStore.Downloads.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("insertion refusée")
                resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: error("écriture impossible")
                values.clear()
                values.put(android.provider.MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
            } else {
                // Android 8 et 9 : dossier Téléchargements propre à l'application (aucune permission requise).
                val dir = context.getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS) ?: error("stockage indisponible")
                java.io.File(dir, safeName).writeBytes(bytes)
            }
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                android.widget.Toast.makeText(context, "$safeName enregistré dans Téléchargements", android.widget.Toast.LENGTH_SHORT).show()
            }
            true
        }.getOrDefault(false)
    }

    /** Ouvre le menu de partage d'Android avec l'image de la carte de profil et son lien. */
    @JavascriptInterface
    fun shareImage(name: String, base64: String, text: String): Boolean {
        if (base64.length > 30_000_000) return false
        return runCatching {
            val dir = java.io.File(context.cacheDir, "cartes").apply { deleteRecursively(); mkdirs() }
            val file = java.io.File(dir, name.replace(Regex("[^A-Za-z0-9._-]"), "_").take(80).ifBlank { "velox.png" })
            file.writeBytes(android.util.Base64.decode(base64, android.util.Base64.DEFAULT))
            val uri = androidx.core.content.FileProvider.getUriForFile(context, context.packageName + ".cartes", file)
            val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
                type = if (file.extension == "gif") "image/gif" else "image/png"
                putExtra(android.content.Intent.EXTRA_STREAM, uri)
                putExtra(android.content.Intent.EXTRA_TEXT, text.take(500))
                clipData = android.content.ClipData.newRawUri(null, uri)
                addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(android.content.Intent.createChooser(send, null).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        }.getOrDefault(false)
    }
}
