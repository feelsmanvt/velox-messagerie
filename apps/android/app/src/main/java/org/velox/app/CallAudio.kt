package org.velox.app

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build

/**
 * Audio pendant un appel : passe le téléphone en mode « communication ».
 * C'est ce mode qui active l'annulation d'écho et la réduction de bruit matérielles d'Android
 * (sans lui, la voix de l'autre ressortie par le haut-parleur repart dans le micro : on s'entend en double).
 * Sans casque, le son est dirigé vers le haut-parleur (comme un appel vidéo), sinon vers le casque.
 */
object CallAudio {
    private var active = false

    private fun headset(am: AudioManager): AudioDeviceInfo? {
        val types = setOf(
            AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_USB_HEADSET,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        ) + if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setOf(AudioDeviceInfo.TYPE_BLE_HEADSET) else emptySet()
        return am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).firstOrNull { it.type in types }
    }

    fun set(context: Context, on: Boolean) {
        val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
        runCatching {
            if (on) {
                am.mode = AudioManager.MODE_IN_COMMUNICATION
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val target = headset(am) ?: am.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                    if (target != null) am.setCommunicationDevice(target)
                } else {
                    @Suppress("DEPRECATION")
                    am.isSpeakerphoneOn = headset(am) == null
                }
                active = true
            } else if (active) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    am.clearCommunicationDevice()
                } else {
                    @Suppress("DEPRECATION")
                    am.isSpeakerphoneOn = false
                }
                am.mode = AudioManager.MODE_NORMAL
                active = false
            }
        }
    }
}
