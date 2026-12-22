package com.benjo.fboplus.delivery

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.firestore.FirebaseFirestore

/**
 * Copie hors ligne de Firestore (commandes, clients) : effacée après une déconnexion, au démarrage
 * suivant de l'application, seul moment où Firestore l'autorise.
 */
object CacheLocal {
    private const val FICHIER = "cache_local"
    private const val A_EFFACER = "a_effacer"

    private fun prefs(context: Context) = context.getSharedPreferences(FICHIER, Context.MODE_PRIVATE)

    /**
     * À appeler juste avant la déconnexion. S'il reste des saisies pas encore envoyées (hors ligne),
     * Firestore fait échouer cette attente au changement de compte : on garde alors tout, rien n'est perdu.
     */
    fun preparerEffacement() {
        val context = FirebaseApp.getInstance().applicationContext
        FirebaseFirestore.getInstance().waitForPendingWrites()
            .addOnSuccessListener { prefs(context).edit().putBoolean(A_EFFACER, true).apply() }
    }

    /** Au démarrage, avant toute lecture. */
    fun effacerSiDemande(context: Context) {
        if (!prefs(context).getBoolean(A_EFFACER, false)) return
        FirebaseFirestore.getInstance().clearPersistence()
            .addOnSuccessListener { prefs(context).edit().remove(A_EFFACER).apply() }
    }
}
