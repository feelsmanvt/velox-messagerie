package org.velox.app

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/** Clavier du code, posé par-dessus Zouplin : écran verrouillé, choix et changement du code. */
@SuppressLint("ViewConstructor", "SetTextI18n")
class LockView(private val activity: MainActivity) : LinearLayout(activity) {
    enum class Mode { UNLOCK, VERIFY, CREATE, CONFIRM }

    private var mode = Mode.UNLOCK
    private var typed = ""
    private var first = ""
    private var busy = false
    private var after: () -> Unit = {}
    /** Le code choisi est le code d'urgence. */
    private var second = false
    /** Le clavier vient d'être ouvert avec le code d'urgence. */
    var emergency = false
        private set
    private val main = Handler(Looper.getMainLooper())

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun text(size: Float, color: Int) = TextView(context).apply { textSize = size; setTextColor(color); gravity = Gravity.CENTER }

    private val title = text(22f, Color.WHITE)
    private val hint = text(15f, Color.rgb(160, 160, 160))
    private val dots = LinearLayout(context).apply { gravity = Gravity.CENTER }
    private val finger = key("Empreinte") { activity.askBiometric() }.apply { textSize = 13f }
    private val link = Button(context, null, android.R.attr.borderlessButtonStyle).apply { isAllCaps = false; setTextColor(Color.rgb(200, 200, 200)) }

    init {
        orientation = VERTICAL
        gravity = Gravity.CENTER
        setBackgroundColor(Color.BLACK)
        isClickable = true
        isFocusable = true
        setPadding(dp(24), dp(16), dp(24), dp(16))
        addView(ImageView(context).apply { setImageResource(R.drawable.velox_logo); contentDescription = null }, LayoutParams(dp(56), dp(56)))
        addView(title, LayoutParams(-1, -2).apply { topMargin = dp(16) })
        addView(hint, LayoutParams(-1, -2).apply { topMargin = dp(6) })
        repeat(6) { dots.addView(View(context), LayoutParams(dp(14), dp(14)).apply { setMargins(dp(8), 0, dp(8), 0) }) }
        addView(dots, LayoutParams(-1, dp(56)))
        for (line in listOf("123", "456", "789")) row(line.map { c -> key(c.toString()) { press(c) } })
        row(listOf(finger, key("0") { press('0') }, key("⌫") { if (!busy && typed.isNotEmpty()) { typed = typed.dropLast(1); draw() } }.apply { contentDescription = "Effacer" }))
        addView(link, LayoutParams(-2, dp(52)).apply { topMargin = dp(8) })
    }

    private fun row(keys: List<View>) = addView(LinearLayout(context).apply {
        gravity = Gravity.CENTER
        keys.forEach { addView(it, LayoutParams(dp(76), dp(64)).apply { setMargins(dp(8), dp(4), dp(8), dp(4)) }) }
    }, LayoutParams(-1, -2))

    private fun key(label: String, act: () -> Unit) = Button(context, null, android.R.attr.borderlessButtonStyle).apply {
        text = label
        isAllCaps = false
        textSize = 24f
        setTextColor(Color.WHITE)
        setPadding(0, 0, 0, 0)
        background = android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(Color.rgb(70, 70, 70)),
            GradientDrawable().apply { cornerRadius = dp(32).toFloat(); setColor(Color.rgb(22, 22, 22)) }, null,
        )
        setOnClickListener { performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP); act() }
    }

    fun show(m: Mode, forEmergency: Boolean = false, then: () -> Unit) {
        mode = m
        second = forEmergency
        after = then
        typed = ""
        busy = false
        visibility = VISIBLE
        bringToFront()
        requestFocus()
        title.text = when (m) {
            Mode.UNLOCK -> "Zouplin est verrouillé"
            Mode.VERIFY -> "Votre code actuel"
            Mode.CREATE -> if (second) "Choisissez le code d'urgence" else "Choisissez un code"
            Mode.CONFIRM -> "Tapez-le une seconde fois"
        }
        hint.text = when (m) {
            Mode.UNLOCK -> "Entrez votre code"
            Mode.CREATE -> if (second) "6 chiffres, différents de votre vrai code" else "6 chiffres, demandés à l'ouverture de Zouplin"
            else -> ""
        }
        finger.visibility = if (m == Mode.UNLOCK && AppLock.biometric(context)) VISIBLE else INVISIBLE
        link.text = if (m == Mode.UNLOCK) "Code oublié ?" else "Annuler"
        link.setOnClickListener { if (mode == Mode.UNLOCK) forgot() else activity.closeLock() }
        draw()
        tick()
    }

    /** Une fermeture du clavier annule tout ce qui attendait un code. */
    fun reset() { after = {}; first = ""; typed = ""; main.removeCallbacksAndMessages(null) }

    val isUnlock get() = mode == Mode.UNLOCK

    private fun draw() {
        for (i in 0 until 6) dots.getChildAt(i).background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            if (i < typed.length) setColor(Color.WHITE) else setStroke(dp(1), Color.rgb(120, 120, 120))
        }
        dots.contentDescription = "${typed.length} chiffres sur 6"
    }

    /** Trop d'essais : compte à rebours. */
    private fun tick() {
        main.removeCallbacksAndMessages(null)
        if (mode != Mode.UNLOCK && mode != Mode.VERIFY) return
        val s = AppLock.wait(context)
        if (s <= 0) { if (hint.tag == "wait") { hint.tag = null; hint.text = "Entrez votre code" }; return }
        hint.tag = "wait"
        hint.text = "Trop d'essais. Réessayez dans " + if (s >= 60) "${(s + 59) / 60} min" else "$s s"
        main.postDelayed({ tick() }, 1000)
    }

    private fun press(c: Char) {
        if (busy || typed.length >= 6 || ((mode == Mode.UNLOCK || mode == Mode.VERIFY) && AppLock.wait(context) > 0)) return
        typed += c
        draw()
        if (typed.length < 6) return
        val code = typed
        when (mode) {
            Mode.CREATE -> run2({ AppLock.taken(context, code, second) }) { used ->
                if (used) { show(Mode.CREATE, second, after); hint.text = "Ce code sert déjà. Choisissez-en un autre." }
                else { first = code; show(Mode.CONFIRM, second, after) }
            }
            Mode.CONFIRM -> if (code == first) run2({ AppLock.set(context, code, second || AppLock.decoy(context)) }) { done() }
            else { show(Mode.CREATE, second, after); hint.text = "Les deux codes sont différents. Recommencez." }
            else -> run2({ AppLock.check(context, code) }) { r ->
                // Pour un réglage, seul compte le code qui a ouvert Zouplin cette fois.
                val wanted = if (AppLock.decoy(context)) AppLock.Result.EMERGENCY else AppLock.Result.OPEN
                emergency = r == AppLock.Result.EMERGENCY
                if (if (mode == Mode.UNLOCK) r != AppLock.Result.WRONG else r == wanted) done() else { typed = ""; draw(); performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); hint.text = "Code incorrect"; tick() }
            }
        }
    }

    /** Le calcul prend un instant exprès : il ne bloque pas l'écran. */
    private fun <T> run2(work: () -> T, then: (T) -> Unit) {
        busy = true
        Thread { val r = work(); activity.runOnUiThread { busy = false; then(r) } }.start()
    }

    private fun done() { val f = after; f() }

    private fun forgot() {
        AlertDialog.Builder(activity)
            .setTitle("Code oublié ?")
            .setMessage("Zouplin sera déconnecté et ses données effacées de ce téléphone. Reconnectez-vous ensuite avec votre mot de passe. Vos messages restent sur votre compte.")
            .setNegativeButton("Annuler", null)
            .setPositiveButton("Déconnecter et effacer") { _, _ -> activity.wipe() }
            .show()
    }
}
