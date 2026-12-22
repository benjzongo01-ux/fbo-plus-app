package com.benjo.fboplus.ui.screens

import android.app.Activity
import android.content.pm.ApplicationInfo
import android.view.WindowManager
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalContext

private var ecransOuverts = 0

/**
 * Écran sensible (code PIN, wallet, pièce d'identité) : ni capture, ni enregistrement, ni aperçu dans
 * les applications récentes. Laissé libre dans les versions de test, vérifiées par captures.
 */
@Composable
fun EcranProtege() {
    val activite = LocalContext.current as? Activity ?: return
    if (activite.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) return
    DisposableEffect(activite) {
        // Compté : en passant d'un écran protégé à un autre, le nouveau s'ouvre avant que l'ancien se ferme.
        ecransOuverts++
        activite.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose {
            if (--ecransOuverts == 0) activite.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
    }
}
