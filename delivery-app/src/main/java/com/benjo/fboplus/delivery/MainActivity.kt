package com.benjo.fboplus.delivery

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalanceWallet
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.LocalShipping
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.lifecycle.viewmodel.compose.viewModel
import com.google.firebase.auth.FirebaseAuth

private enum class Onglet(val titre: String, val icone: ImageVector) {
    MISSIONS("Missions", Icons.Filled.LocalShipping),
    HISTORIQUE("Historique", Icons.Filled.History),
    REVENUS("Revenus", Icons.Filled.Payments),
    WALLET("Wallet", Icons.Filled.AccountBalanceWallet)
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme(colorScheme = Couleurs) {
                AvecMaintenance { Application() }
            }
        }
    }
}

@Composable
private fun Application() {
    val connexion: ConnexionViewModel = viewModel()
    val etat by connexion.etat.collectAsState()
    val pinACreer by connexion.pinACreer.collectAsState()

    if (etat == EtatConnexion.Connecte) {
        // Recréé à chaque connexion : les missions suivent toujours le compte courant.
        val contexte = androidx.compose.ui.platform.LocalContext.current
        key(etat) {
            val deconnexion = {
                // Plus de partage de position une fois le livreur déconnecté.
                SuiviPositionService.arreter(contexte)
                connexion.deconnecter()
            }
            if (pinACreer) {
                CreationPinEcran(onFait = connexion::pinCree, onDeconnexion = deconnexion)
            } else {
                // Pas de missions tant que l'identité n'est pas vérifiée par l'administration.
                AvecIdentiteVerifiee(onDeconnexion = deconnexion) { Accueil(onDeconnexion = deconnexion) }
            }
        }
    } else {
        ConnexionEcran(connexion)
    }
}

@Composable
private fun Accueil(onDeconnexion: () -> Unit) {
    // La clé sépare les comptes : un second livreur ne reprend pas les missions du précédent.
    val missions: MissionsViewModel = viewModel(key = FirebaseAuth.getInstance().currentUser?.uid)
    var onglet by remember { mutableStateOf(Onglet.MISSIONS) }
    var ouverte by remember { mutableStateOf<String?>(null) }
    var pinOuvert by remember { mutableStateOf(false) }

    val demandeNotifications = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {}
    LaunchedEffect(Unit) {
        enregistrerAppareil()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            demandeNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    ouverte?.let { id ->
        BackHandler { ouverte = null }
        MissionEcran(id, missions, onRetour = { ouverte = null })
        return
    }

    Scaffold(
        containerColor = Fond,
        bottomBar = {
            NavigationBar(containerColor = Carte) {
                Onglet.entries.forEach { o ->
                    NavigationBarItem(
                        selected = o == onglet,
                        onClick = { onglet = o },
                        icon = { Icon(o.icone, contentDescription = null) },
                        label = { Text(o.titre) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = Or,
                            selectedTextColor = Or,
                            unselectedIconColor = TexteDiscret,
                            unselectedTextColor = TexteDiscret,
                            indicatorColor = Surface2
                        )
                    )
                }
            }
        }
    ) { marges ->
        Box(Modifier.padding(marges)) {
            when (onglet) {
                Onglet.MISSIONS -> MissionsEcran(missions, onOuvrir = { ouverte = it }, onDeconnexion)
                Onglet.HISTORIQUE -> HistoriqueEcran(missions)
                Onglet.REVENUS -> RevenusEcran(missions)
                Onglet.WALLET -> WalletScreen(onPin = { pinOuvert = true })
            }
        }
    }
    if (pinOuvert) FeuillePin(onFermer = { pinOuvert = false })
}
