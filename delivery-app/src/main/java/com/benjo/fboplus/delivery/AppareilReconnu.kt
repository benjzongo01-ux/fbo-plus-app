package com.benjo.fboplus.delivery

import android.content.Context
import com.google.firebase.FirebaseApp
import java.security.MessageDigest

/**
 * Secret donné par le serveur après un code email validé. Il ne connecte à rien : il prouve seulement
 * que ce téléphone s'est déjà connecté à cette adresse, pour qu'un attaquant qui demande des codes en
 * masse ne prive pas son propriétaire des siens. Gardé après la déconnexion, c'est là qu'il sert.
 */
object AppareilReconnu {
    private fun prefs() =
        FirebaseApp.getInstance().applicationContext.getSharedPreferences("appareil_reconnu", Context.MODE_PRIVATE)

    /** L'adresse n'est pas écrite en clair sur le téléphone. */
    private fun cle(email: String) =
        MessageDigest.getInstance("SHA-256").digest(email.trim().lowercase().toByteArray()).joinToString("") { "%02x".format(it) }

    fun secret(email: String): String = prefs().getString(cle(email), "") ?: ""

    fun garder(email: String, secret: Any?) {
        if (secret is String && secret.isNotEmpty()) prefs().edit().putString(cle(email), secret).apply()
    }
}
