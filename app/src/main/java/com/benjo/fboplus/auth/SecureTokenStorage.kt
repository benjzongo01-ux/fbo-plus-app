package com.benjo.fboplus.auth

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.security.MessageDigest

class SecureTokenStorage(context: Context) {

    private val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()

    private val prefs: SharedPreferences = try {
        EncryptedSharedPreferences.create(
            context,
            "secure_auth_prefs",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    } catch (e: Exception) {
        // Données corrompues (clé Keystore désynchronisée après réinstall) : on repart de zéro
        context.deleteSharedPreferences("secure_auth_prefs")
        EncryptedSharedPreferences.create(
            context,
            "secure_auth_prefs",
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    // --- Session (ouverte une fois le code SMS et le PIN validés) ---

    fun ouvrirSession() {
        prefs.edit().remove("jwt_token").putBoolean("session_ouverte", true).apply()
        deverrouille = true
    }

    fun sessionOuverte(): Boolean = prefs.getBoolean("session_ouverte", false)

    // --- Déconnexion complète ---

    fun clearAll() {
        prefs.edit().clear().apply()
        deverrouille = false
    }

    // --- PIN (4 chiffres) ---

    private fun hashPin(pin: String): String {
        val bytes = MessageDigest.getInstance("SHA-256").digest(pin.toByteArray())
        return bytes.joinToString("") { "%02x".format(it) }
    }

    fun savePin(pin: String) {
        prefs.edit().putString("pin_hash", hashPin(pin)).putInt("pin_echecs", 0).apply()
    }

    /**
     * Vérifie le PIN localement, avec un nombre d'essais limité : sinon cet écran servirait à deviner
     * le PIN du serveur (celui des retraits) sans jamais être bloqué. Après [ESSAIS_PIN_MAX] échecs
     * de suite, le PIN local est effacé : il faut se reconnecter, et le serveur vérifie alors le PIN
     * avec son propre blocage.
     */
    fun verifyPin(pin: String): Boolean {
        val stored = prefs.getString("pin_hash", null) ?: return false
        if (pinBloque()) return false
        val ok = MessageDigest.isEqual(stored.toByteArray(), hashPin(pin).toByteArray())
        if (ok) {
            prefs.edit().putInt("pin_echecs", 0).apply()
        } else {
            val echecs = prefs.getInt("pin_echecs", 0) + 1
            prefs.edit().putInt("pin_echecs", echecs).apply()
            if (echecs >= ESSAIS_PIN_MAX) prefs.edit().remove("pin_hash").apply()
        }
        return ok
    }

    /** Trop d'essais : le PIN local est effacé, l'utilisateur doit se reconnecter. */
    fun pinBloque(): Boolean = prefs.getInt("pin_echecs", 0) >= ESSAIS_PIN_MAX

    fun essaisPinRestants(): Int = (ESSAIS_PIN_MAX - prefs.getInt("pin_echecs", 0)).coerceAtLeast(0)

    fun hasPin(): Boolean = prefs.getString("pin_hash", null) != null

    fun clearPin() {
        prefs.edit().remove("pin_hash").remove("pin_echecs").apply()
    }

    // --- Préférence biométrie ---

    fun setBiometricEnabled(enabled: Boolean) {
        prefs.edit().putBoolean("biometric_enabled", enabled).apply()
    }

    fun isBiometricEnabled(): Boolean = prefs.getBoolean("biometric_enabled", false)

    // --- Verrouillage automatique ---

    /** Code PIN ou empreinte acceptés. */
    fun deverrouiller() {
        deverrouille = true
    }

    /** Seulement si l'application était déverrouillée : quitter l'écran du code PIN ne donne pas cinq minutes. */
    fun saveLastBackgroundTime() {
        if (!deverrouille) return
        prefs.edit().putLong("last_background_time", System.currentTimeMillis()).apply()
    }

    /**
     * Le code PIN est redemandé après cinq minutes en arrière-plan. Sans heure de sortie connue (application
     * fermée de force, téléphone éteint d'un coup) ou si l'horloge a reculé, il l'est toujours.
     */
    fun shouldLock(timeoutMs: Long = 5 * 60 * 1000L): Boolean {
        val last = prefs.getLong("last_background_time", 0L)
        val verrouiller = if (last == 0L) !deverrouille else (System.currentTimeMillis() - last) !in 0 until timeoutMs
        deverrouille = !verrouiller
        return verrouiller
    }

    fun clearLastBackgroundTime() {
        prefs.edit().remove("last_background_time").apply()
    }

    companion object {
        const val ESSAIS_PIN_MAX = 5

        /** Vit avec le processus : une application relancée repart verrouillée. */
        @Volatile
        private var deverrouille = false
    }
}
