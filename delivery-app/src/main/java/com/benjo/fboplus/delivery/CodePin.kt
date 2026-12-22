package com.benjo.fboplus.delivery

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** Juste après la première connexion : le livreur choisit le code qui protège son argent. */
@Composable
fun CreationPinEcran(onFait: () -> Unit, onDeconnexion: () -> Unit) {
    EcranProtege()
    Column(
        Modifier.fillMaxSize().background(Fond).safeDrawingPadding().verticalScroll(rememberScrollState()).padding(28.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text("Créez votre code PIN", color = Or, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(10.dp))
        Text("4 chiffres, demandés à chaque retrait de votre wallet. Ne les donnez à personne.", color = TexteDoux, fontSize = 14.sp, lineHeight = 20.sp)
        Spacer(Modifier.height(20.dp))
        FormulairePin(aPin = false, onFait = onFait)
        Spacer(Modifier.height(12.dp))
        TextButton(onClick = onDeconnexion) { Text("Se déconnecter", color = TexteDoux) }
    }
}

/** Depuis le wallet : créer le code, le changer, ou le remplacer s'il est oublié. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FeuillePin(onFermer: () -> Unit) {
    EcranProtege()
    var aPin by remember { mutableStateOf<Boolean?>(null) }
    var erreur by remember { mutableStateOf<String?>(null) }
    var fait by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        try {
            aPin = DepotAuth().aPin()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            erreur = messagePour(e)
        }
    }

    ModalBottomSheet(
        onDismissRequest = onFermer,
        containerColor = Carte,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ) {
        Column(
            Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp).padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Text("Mon code PIN", color = Texte, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
            val existe = aPin
            when {
                fait -> {
                    Text("Votre code PIN est enregistré.", color = Texte, fontSize = 14.sp)
                    TextButton(onClick = onFermer) { Text("Fermer", color = Or) }
                }
                erreur != null -> Text(erreur!!, color = MaterialTheme.colorScheme.error, fontSize = 14.sp)
                existe == null -> CircularProgressIndicator(Modifier.size(28.dp), color = Or, strokeWidth = 2.dp)
                else -> FormulairePin(aPin = existe, onFait = { fait = true })
            }
        }
    }
}

@Composable
private fun FormulairePin(aPin: Boolean, onFait: () -> Unit) {
    JamaisEnregistrer()
    val portee = rememberCoroutineScope()
    var oublie by remember { mutableStateOf(false) }
    var actuel by remember { mutableStateOf("") }
    var nouveau by remember { mutableStateOf("") }
    var confirmation by remember { mutableStateOf("") }
    var erreur by remember { mutableStateOf<String?>(null) }
    var enCours by remember { mutableStateOf(false) }
    val demanderActuel = aPin && !oublie
    val complet = nouveau.length == 4 && confirmation.length == 4 && (!demanderActuel || actuel.length == 4)

    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (demanderActuel) ChampPin(actuel, { actuel = it }, "Code PIN actuel")
        if (oublie) {
            Text(
                "Par sécurité : il faut s'être reconnecté depuis moins de 5 minutes, et les retraits resteront bloqués 24 heures.",
                color = TexteDoux, fontSize = 13.sp, lineHeight = 18.sp
            )
        }
        ChampPin(nouveau, { nouveau = it }, if (aPin) "Nouveau code PIN" else "Code PIN")
        ChampPin(confirmation, { confirmation = it }, "Confirmez le code PIN")
        erreur?.let { Text(it, color = MaterialTheme.colorScheme.error, fontSize = 13.sp, lineHeight = 18.sp) }
        Button(
            onClick = {
                if (nouveau != confirmation) {
                    erreur = "Les deux codes ne sont pas les mêmes."
                    confirmation = ""
                    return@Button
                }
                erreur = null
                enCours = true
                portee.launch {
                    try {
                        DepotAuth().definirPin(nouveau, actuel.takeIf { demanderActuel })
                        onFait()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        erreur = messagePour(e)
                    } finally {
                        enCours = false
                    }
                }
            },
            enabled = complet && !enCours,
            shape = RoundedCornerShape(16.dp),
            colors = ButtonDefaults.buttonColors(containerColor = Or, contentColor = Fond),
            modifier = Modifier.fillMaxWidth().height(54.dp)
        ) {
            if (enCours) CircularProgressIndicator(Modifier.size(22.dp), color = Fond, strokeWidth = 2.dp)
            else Text("Enregistrer", fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }
        if (aPin) {
            TextButton(onClick = { oublie = !oublie; actuel = ""; erreur = null }) {
                Text(if (oublie) "Je connais mon code actuel" else "J'ai oublié mon code", color = Or)
            }
        }
    }
}

@Composable
private fun ChampPin(valeur: String, onChange: (String) -> Unit, libelle: String) {
    OutlinedTextField(
        value = valeur,
        onValueChange = { onChange(it.filter(Char::isDigit).take(4)) },
        label = { Text(libelle) },
        singleLine = true,
        visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
        colors = couleursChamp(),
        modifier = Modifier.fillMaxWidth()
    )
}
