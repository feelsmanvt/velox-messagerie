package org.velox.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Relance la connexion d'arrière-plan après un redémarrage ou une mise à jour de l'application. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> PushService.start(context)
        }
    }
}
