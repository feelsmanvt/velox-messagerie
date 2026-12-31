package org.velox.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.graphics.Color
import android.os.Bundle
import android.app.PictureInPictureParams
import android.content.res.Configuration
import android.util.Rational
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import android.webkit.*
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout

/**
 * Zouplin pour Android : le client Web dans une WebView durcie.
 * - Seule l'origine Zouplin est chargée dans l'application ; les autres liens s'ouvrent dans le navigateur.
 * - Caméra / micro accordés uniquement à l'origine Zouplin, après autorisation Android.
 * - Pont `VeloxAndroid` : notifications natives et session du service d'arrière-plan
 *   (aucun accès aux fichiers ni aux données de l'appareil).
 */
open class MainActivity : AppCompatActivity() {

    /** Conversation affichée dans une bulle (0 : application entière). */
    protected open val bubble: Long get() = 0L
    private lateinit var bridge: VeloxBridge

    companion object {
        private var current: java.lang.ref.WeakReference<MainActivity>? = null

        @Volatile
        var passkeys = false
            private set

        /** Bouton « Raccrocher » de la notification d'appel. */
        fun hangup() {
            val a = current?.get() ?: return
            a.runOnUiThread { a.web.evaluateJavascript("window.__veloxHangup && window.__veloxHangup()", null) }
        }
    }


    private lateinit var web: WebView
    private lateinit var refresh: SwipeRefreshLayout
    private lateinit var lockView: LockView
    /** Ce que la page affichée croit : ouverte avec le code d'urgence ou non. */
    private var pageDecoy = false
    private var reloading = false
    private var onCancel: (() -> Unit)? = null
    private var biometricCancel: android.os.CancellationSignal? = null
    private var triedCache = false
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingPermission: PermissionRequest? = null
    private val origin: Uri by lazy { Uri.parse(BuildConfig.VELOX_URL) }

    private val fileChooser = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        // Sélection multiple : les fichiers arrivent dans clipData (parseResult n'en garde qu'un).
        val clip = res.data?.clipData
        val uris = if (res.resultCode == RESULT_OK && clip != null && clip.itemCount > 0) Array(clip.itemCount) { clip.getItemAt(it).uri }
        else WebChromeClient.FileChooserParams.parseResult(res.resultCode, res.data)
        fileCallback?.onReceiveValue(uris)
        fileCallback = null
    }

    // Galerie intégrée : autorisation demandée une fois, résultat renvoyé au client Web.
    private val galleryPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val st = Gallery.status(this)
        web.evaluateJavascript("window.__veloxGallery && window.__veloxGallery('$st')", null)
    }

    fun requestGallery() = runOnUiThread { galleryPermissions.launch(Gallery.permissions()) }

    private val mediaPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        val req = pendingPermission ?: return@registerForActivityResult
        pendingPermission = null
        val allowed = req.resources.filter { r ->
            when (r) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> granted[Manifest.permission.CAMERA] ?: hasPerm(Manifest.permission.CAMERA)
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> granted[Manifest.permission.RECORD_AUDIO] ?: hasPerm(Manifest.permission.RECORD_AUDIO)
                else -> false
            }
        }
        if (allowed.isEmpty()) req.deny() else req.grant(allowed.toTypedArray())
    }

    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    private fun hasPerm(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun isVelox(uri: Uri?) = uri != null && uri.scheme == origin.scheme && uri.host == origin.host && uri.port == origin.port

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Notifications.createChannel(this)
        PushService.createChannels(this)
        BetaLink.start(this)
        PushService.start(this)

        web = WebView(this)
        refresh = SwipeRefreshLayout(this).apply {
            // Plein écran obligatoire : en WRAP_CONTENT, la WebView donne à la page une hauteur
            // égale à son contenu et l'interface (height: 100 %) s'écrase → écran noir.
            addView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            setOnRefreshListener { web.reload() }
            // Zouplin fait défiler ses propres listes (messages, salons) : le « tirer pour
            // rafraîchir » se déclencherait à chaque remontée dans une discussion.
            isEnabled = false
        }
        // Le verrouillage se pose au-dessus de la page, qui est cachée tant que le code n'est pas donné.
        lockView = LockView(this).apply { visibility = View.GONE }
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.BLACK)
            addView(refresh, FrameLayout.LayoutParams(-1, -1))
            addView(lockView, FrameLayout.LayoutParams(-1, -1))
        }
        applySecure()
        setContentView(root)
        applyLock()

        // Android 15+ affiche l'application bord à bord : on réserve la place de la barre d'état,
        // de la barre de navigation, de l'encoche et du clavier, sinon la page passe dessous.
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        refresh.setBackgroundColor(Color.BLACK)
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }

        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString VeloxAndroid/${BuildConfig.VERSION_NAME}"
            // Pas de zoom à deux doigts : la taille se règle dans Paramètres → Accessibilité.
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            // Sans réseau : l'interface déjà chargée s'ouvre depuis le téléphone (voir onPageFinished).
            if (!OfflineImages.online(this@MainActivity)) cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK
        }
        // Clés d'accès : Android vérifie que l'application et le site vont ensemble (assetlinks.json).
        passkeys = runCatching {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) return@runCatching false
            WebSettingsCompat.setWebAuthenticationSupport(web.settings, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP)
            true
        }.getOrDefault(false)
        if (savedInstanceState == null) ShareInbox.take(this, intent)
        // Page jamais tuée en priorité quand elle n'est plus visible (appel en arrière-plan).
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        if (bubble == 0L) current = java.lang.ref.WeakReference(this)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        bridge = VeloxBridge(this) { web.evaluateJavascript(it, null) }
        web.addJavascriptInterface(bridge, "VeloxAndroid")

        web.setDownloadListener { url, _, _, _, _ ->
            openOutside(Uri.parse(url))
        }

        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                // Les fichiers à télécharger (mise à jour de l'appli) partent vers le navigateur.
                if (isVelox(request.url) && request.url.path?.startsWith("/media/download/") != true) return false
                // Lien externe : ouverture dans le navigateur du téléphone.
                openOutside(request.url)
                return true
            }

            // Build « preview » : pages et scripts servis depuis l'APK, API et médias depuis le serveur.
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                if (request.method != "GET" || !isVelox(request.url)) return null
                val path = request.url.path ?: "/"
                Gallery.serve(this@MainActivity, path)?.let { return it }
                ShareInbox.serve(this@MainActivity, path)?.let { return it }
                OfflineImages.serve(this@MainActivity, path)?.let { return it }
                if (!BuildConfig.BUNDLED_WEB) return null
                if (path.startsWith("/api/") || path.startsWith("/media/")) return null
                return bundled(path)
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) { pageDecoy = AppLock.decoy(this@MainActivity) }

            override fun onPageCommitVisible(view: WebView, url: String?) { if (reloading) { reloading = false; closeLock() } }

            override fun onPageFinished(view: WebView, url: String?) {
                if (reloading) { reloading = false; closeLock() }
                refresh.isRefreshing = false
                // Le cache ne sert qu'à ouvrir la page : les données, elles, viennent toujours du serveur.
                view.settings.cacheMode = WebSettings.LOAD_DEFAULT
                handleNotificationIntent(intent)
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    refresh.isRefreshing = false
                    // Serveur injoignable : un seul nouvel essai, avec l'interface gardée sur le téléphone.
                    if (!triedCache && isVelox(request.url)) {
                        triedCache = true
                        view.post { view.settings.cacheMode = WebSettings.LOAD_CACHE_ELSE_NETWORK; view.loadUrl(BuildConfig.VELOX_URL) }
                        return
                    }
                    if (BuildConfig.BETA) BetaLink.ask(this@MainActivity) { triedCache = false; view.loadUrl(BuildConfig.VELOX_URL) }
                    view.loadDataWithBaseURL(
                        null,
                        "<html><body style='background:#000;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:90vh;text-align:center;padding:24px'>" +
                            "<div><h2>Zouplin</h2><p>${getString(R.string.offline)}</p></div></body></html>",
                        "text/html", "utf-8", null,
                    )
                }
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    if (!isVelox(request.origin)) return@runOnUiThread request.deny()
                    val needed = mutableListOf<String>()
                    if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources && !hasPerm(Manifest.permission.CAMERA)) needed += Manifest.permission.CAMERA
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources && !hasPerm(Manifest.permission.RECORD_AUDIO)) needed += Manifest.permission.RECORD_AUDIO
                    pendingPermission = request
                    if (needed.isEmpty()) mediaPermissions.launch(emptyArray()) else mediaPermissions.launch(needed.toTypedArray())
                }
            }

            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                val intent = params.createIntent().apply {
                    if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                return runCatching { fileChooser.launch(intent); true }.getOrElse {
                    fileCallback = null
                    false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // Verrouillé : « Retour » quitte Zouplin. Pendant le choix d'un code : il annule.
                if (lockView.visibility == View.VISIBLE) { if (lockView.isUnlock) moveTaskToBack(true) else closeLock(); return }
                if (web.canGoBack()) web.goBack() else moveTaskToBack(true)
            }
        })

        if (Build.VERSION.SDK_INT >= 33 && !hasPerm(Manifest.permission.POST_NOTIFICATIONS)) {
            notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl(startUrl(intent))
    }

    /** Ouvre un lien hors de l'application : pages web et e-mail seulement, jamais le schéma d'une autre application. */
    private fun openOutside(uri: Uri) {
        if (uri.scheme?.lowercase() !in setOf("https", "http", "mailto")) return
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, uri)) }
    }

    private fun bundled(path: String): WebResourceResponse? {
        val clean = path.trimStart('/').ifEmpty { "index.html" }
        val name = if (clean.substringAfterLast('/').contains('.')) clean else "index.html"
        val stream = runCatching { assets.open("web/$name") }.getOrElse {
            // Route de l'appli sans fichier (ex. /invite/CODE) : la page principale.
            if (name == "index.html") return null
            runCatching { assets.open("web/${clean.trimEnd('/')}/index.html") }.getOrNull() ?: return null
        }
        val ext = name.substringAfterLast('.', "html").lowercase()
        val mime = when (ext) {
            "html" -> "text/html"; "js", "mjs" -> "text/javascript"; "css" -> "text/css"; "json" -> "application/json"
            "svg" -> "image/svg+xml"; "png" -> "image/png"; "jpg", "jpeg" -> "image/jpeg"; "webp" -> "image/webp"
            "woff2" -> "font/woff2"; "woff" -> "font/woff"; "wasm" -> "application/wasm"; "md" -> "text/markdown"
            else -> "application/octet-stream"
        }
        val text = mime.startsWith("text/") || mime == "application/json" || mime == "image/svg+xml"
        return WebResourceResponse(mime, if (text) "utf-8" else null, stream).apply {
            responseHeaders = mapOf("Cache-Control" to "no-store")
        }
    }

    /** Invitation à un serveur ou carte de profil. */
    private fun isAppLink(u: Uri): Boolean = u.path?.let { it.startsWith("/invite/") || it.startsWith("/c/") } == true

    private fun startUrl(i: Intent?): String {
        if (bubble != 0L) return origin.buildUpon().path("/").appendQueryParameter("bulle", bubble.toString()).build().toString()
        val data = i?.data
        return if (data != null && data.host == origin.host && isAppLink(data)) {
            origin.buildUpon().path(data.path).build().toString()
        } else BuildConfig.VELOX_URL
    }

    // ------------------------------------------------------------------ Verrouillage et écran protégé

    fun applySecure() = runOnUiThread {
        if (AppLock.secure(this)) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE) else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }

    private fun applyLock() {
        if (!AppLock.locked(this) || isInPictureInPictureMode) return
        if (lockView.visibility == View.VISIBLE && lockView.isUnlock) return
        cover(true)
        lockView.show(LockView.Mode.UNLOCK) { unlocked(lockView.emergency) }
        web.evaluateJavascript("window.__veloxLocked && window.__veloxLocked()", null)
    }

    /** Page invisible sous le clavier : ni lecteur d'écran, ni touches, ni clavier du téléphone. */
    private fun cover(on: Boolean) {
        refresh.visibility = if (on) View.INVISIBLE else View.VISIBLE
        if (on) WindowCompat.getInsetsController(window, window.decorView).hide(WindowInsetsCompat.Type.ime())
    }

    private fun unlocked(emergency: Boolean = false) {
        AppLock.open(this, emergency)
        biometricCancel?.cancel()
        if (emergency) clearTraces()
        if (AppLock.decoy(this) == pageDecoy) return closeLock()
        // La page est refaite sous le clavier : l'ancienne n'apparaît jamais.
        if (bubble != 0L) return finish()
        reloading = true
        web.loadUrl(BuildConfig.VELOX_URL)
    }

    /** Code d'urgence : plus aucun nom ni message privé hors de la page. */
    private fun clearTraces() {
        Notifications.clearMessages(this)
        IconShortcuts.clear(applicationContext)
        VeloxWidget.clear(applicationContext)
        if (AppLock.erases(this)) { OfflineImages.clear(applicationContext); MessageKeys.clear(applicationContext) }
    }

    fun closeLock() {
        onCancel?.let { onCancel = null; it() }
        // Code activé : les noms quittent l'icône de l'écran d'accueil.
        if (AppLock.enabled(this)) IconShortcuts.set(applicationContext, "[]")
        lockView.reset()
        lockView.visibility = View.GONE
        cover(false)
        web.evaluateJavascript("window.__veloxLock && window.__veloxLock()", null)
    }

    fun lockChanged() = runOnUiThread { web.evaluateJavascript("window.__veloxLock && window.__veloxLock()", null) }

    private fun askCode(mode: LockView.Mode, then: () -> Unit) = runOnUiThread {
        if (lockView.visibility == View.VISIBLE) return@runOnUiThread
        cover(true)
        lockView.show(mode, then = then)
    }

    /** Redemande le code (connexion d'un ordinateur). */
    fun verifyCode(ok: () -> Unit, cancelled: () -> Unit) {
        if (lockView.visibility == View.VISIBLE) return cancelled()
        onCancel = cancelled
        askCode(LockView.Mode.VERIFY) { onCancel = null; closeLock(); ok() }
    }

    /** Activer (code à choisir), changer ou retirer le code : l'actuel est toujours demandé d'abord. */
    fun lockSetup() = if (AppLock.enabled(this)) lockChange() else askCode(LockView.Mode.CREATE) { closeLock() }
    fun lockChange() { if (AppLock.enabled(this)) askCode(LockView.Mode.VERIFY) { lockView.show(LockView.Mode.CREATE) { closeLock() } } }

    /** Code d'urgence : le vrai code est demandé d'abord, puis le second. */
    fun emergencySetup() {
        if (AppLock.decoy(this)) return later()
        if (AppLock.enabled(this)) askCode(LockView.Mode.VERIFY) { lockView.show(LockView.Mode.CREATE, true) { closeLock() } }
    }
    fun emergencyRemove() { if (!AppLock.decoy(this)) askCode(LockView.Mode.VERIFY) { AppLock.removeEmergency(this); closeLock() } }
    private fun later() = runOnUiThread {
        android.widget.Toast.makeText(this, "Impossible pour le moment. Réessayez plus tard.", android.widget.Toast.LENGTH_SHORT).show()
        lockChanged()
    }

    fun lockDisable() {
        if (AppLock.decoy(this)) return later()
        if (AppLock.enabled(this)) askCode(LockView.Mode.VERIFY) { AppLock.disable(this); closeLock() } }

    fun askBiometric() {
        if (Build.VERSION.SDK_INT < 29 || !AppLock.biometric(this) || AppLock.wait(this) > 0 || !AppLock.locked(this)) return
        biometricCancel?.cancel()
        val cancel = android.os.CancellationSignal().also { biometricCancel = it }
        runCatching {
            val b = android.hardware.biometrics.BiometricPrompt.Builder(this).setTitle("Zouplin est verrouillé")
                .setNegativeButton("Utiliser le code", mainExecutor) { _, _ -> }
            if (Build.VERSION.SDK_INT >= 30) b.setAllowedAuthenticators(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_WEAK)
            b.build().authenticate(cancel, mainExecutor, object : android.hardware.biometrics.BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: android.hardware.biometrics.BiometricPrompt.AuthenticationResult?) = unlocked()
            })
        }
    }

    /** Code oublié : la session est fermée sur le serveur si possible, puis tout est effacé du téléphone. */
    fun wipe() {
        val ctx = applicationContext
        Thread {
            runCatching { PushService.logout(ctx) }
            ctx.getSystemService(android.app.ActivityManager::class.java).clearApplicationUserData()
        }.start()
    }

    override fun onStart() {
        super.onStart()
        // Une bulle ou une autre fenêtre a pu changer de mode entre-temps.
        if (bubble != 0L && AppLock.decoy(this)) return finish()
        applyLock()
        AppLock.back()
        if (lockView.visibility == View.VISIBLE && lockView.isUnlock) askBiometric()
    }

    override fun onStop() {
        AppLock.away()
        biometricCancel?.cancel()
        super.onStop()
    }

    private fun handleNotificationIntent(i: Intent?) {
        val alert = i?.getLongExtra(Notifications.EXTRA_ALERT, 0L) ?: 0L
        if (alert > 0L) {
            i?.removeExtra(Notifications.EXTRA_ALERT)
            Notifications.cancelLogin(this, alert)
            return web.evaluateJavascript("window.__veloxLoginAlert && window.__veloxLoginAlert($alert)", null)
        }
        if (bubble != 0L) return
        val channel = i?.getLongExtra(Notifications.EXTRA_CHANNEL, 0L) ?: 0L
        val action = i?.getStringExtra(IconShortcuts.EXTRA_ACTION)?.takeIf { it in setOf("new", "scan", "voice") }
        if (action != null) {
            i?.removeExtra(IconShortcuts.EXTRA_ACTION)
            i?.removeExtra(Notifications.EXTRA_CHANNEL)
            // La page vient peut-être de s'ouvrir : on attend que Zouplin soit prêt (15 s au plus).
            return web.evaluateJavascript("(function f(n){window.__veloxAction?window.__veloxAction('$action',$channel,${i?.getLongExtra(Notifications.EXTRA_SERVER, 0L) ?: 0L}):n&&setTimeout(f,300,n-1)})(50)", null)
        }
        if (channel == 0L) return
        val server = i?.getLongExtra(Notifications.EXTRA_SERVER, 0L) ?: 0L
        i?.removeExtra(Notifications.EXTRA_CHANNEL)
        web.evaluateJavascript("window.__veloxOpen && window.__veloxOpen($channel, $server)", null)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (ShareInbox.take(this, intent)) return web.evaluateJavascript("window.__veloxShare && window.__veloxShare()", null)
        val data = intent.data
        if (data != null && isAppLink(data)) web.loadUrl(startUrl(intent))
        else handleNotificationIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        if (bubble != 0L) { Bubbles.open = bubble; return }
        VeloxBridge.foreground = true
        Notifications.clearMessages(this)
    }

    override fun onPause() {
        if (bubble != 0L) Bubbles.open = 0L else VeloxBridge.foreground = false
        // Pendant un appel (fenêtre flottante ou autre application au premier plan), la WebView
        // continue : on s'entend et on entend les autres. Le service CallService garde le micro.
        if (!isInPictureInPictureMode && !VeloxBridge.inCall) web.onPause()
        super.onPause()
    }

    private fun pipParams(): PictureInPictureParams {
        val b = PictureInPictureParams.Builder().setAspectRatio(Rational(9, 16))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) b.setSeamlessResizeEnabled(true)
        return b.build()
    }

    /** Bouton Accueil pendant un appel : l'appel continue dans une fenêtre flottante, comme Discord. */
    override fun onUserLeaveHint() {
        super.onUserLeaveHint()
        if (bubble == 0L && VeloxBridge.inCall && !isInPictureInPictureMode &&
            packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
        ) {
            runCatching { enterPictureInPictureMode(pipParams()) }
        }
    }

    override fun onPictureInPictureModeChanged(inPip: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(inPip, newConfig)
        web.evaluateJavascript("document.documentElement.classList.toggle('pip', $inPip)", null)
        if (!inPip) web.onResume()
    }

    override fun onDestroy() {
        if (bubble == 0L && VeloxBridge.inCall) CallService.stop(this)
        bridge.release()
        web.destroy()
        super.onDestroy()
    }
}
