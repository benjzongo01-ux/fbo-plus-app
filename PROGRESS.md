# Avancement FBO+

**Mode de travail actuel : émulateurs uniquement, aucun déploiement.** Blaze, les vrais SMS et App Check sont gardés pour le lancement. Le projet Firebase réel est `fbo-plus`, sous le compte Google de FBO+, jamais un compte personnel.

## Reprendre ici

Dernière mise à jour : 2026-12-22. Tout le travail est sur `main`, à jour sur GitHub.

Situation : les phases 1 à 5 sont terminées, ainsi que le nouveau parcours de commande (pays, pour moi ou un filleul, livraison, validation ou expédition). L'expédition a été testée de bout en bout sur téléphone le 2026-11-07. Le parcours complet (commande dans FBO+, traitement dans l'Admin, livraison dans Delivery) fonctionne sur téléphone avec les émulateurs. Rien n'est déployé.

Prochaines étapes, dans l'ordre :

1. Essayer sur téléphone la livraison avec filleul, et l'administration de la Côte d'Ivoire (+2250700000011).
2. Ouvrir un entrepôt au Sénégal quand l'administration y sera prête.
3. Faire les tests de la section « Reste à tester sur téléphone ».
4. Traiter les « Limites connues » choisies par l'utilisateur.
5. Quand la carte le permettra : suivre « Pour le lancement ».

Sur un autre ordinateur :

```bash
git clone https://github.com/benjzongo01-ux/fbo-plus-app.git
cd fbo-plus-app
node scripts/preparer-poste.mjs
```

Puis ouvrir le dossier dans Android Studio, et dire à Claude Code : « Lis CLAUDE.md et PROGRESS.md, puis continue ».

Ce que GitHub ne contient pas, volontairement :

- `app/google-services.json` : inutile avec les émulateurs. Pour le lancement, le retélécharger depuis la console Firebase, avec le compte FBO+.
- `firebase/functions/.secret.local` : recréé par le script d'installation.
- `local.properties` : recréé par Android Studio.
- Les ventes et le profil enregistrés sur le téléphone : ils restent sur l'appareil. Ne pas désinstaller FBO+ avant de les avoir repris sur un vrai compte.

Les données des émulateurs ne suivent pas non plus : après `npm run emulateurs`, lancer `npm run donnees` pour recréer le catalogue, le stock et les comptes fictifs. Sur le téléphone, se déconnecter une fois, car les anciens comptes de test n'existent plus.

## État par phase

| Phase | Code | Vérifié |
|---|---|---|
| 1. Socle Firebase | Terminé | Tests émulateur, parcours testé sur téléphone |
| 2. Application FBO+ | Terminé | Parcours principal testé sur téléphone |
| 3. FBO+ Admin | Terminé | Testé dans le navigateur, relié au téléphone en direct |
| 4. FBO+ Delivery | Terminé | Livraison complète testée sur téléphone |
| 5. Notifications | Terminé | Notifications Firestore testées sur téléphone ; push FCM impossible à tester sur émulateur |
| 6. Wallet, paiements, IA | Non commencé | Plus tard, comme prévu |

Vérifications automatiques : 162 tests sur l'émulateur Firebase (`cd firebase && npm test`), `./gradlew assembleDebug` pour les deux applications, `npm run build` pour l'admin.

Les branches `feature/phase-*` et `feature/profil-professionnel` gardent l'historique de chaque phase. Tout est fusionné dans `main` : le travail suivant part de `main`, sur une nouvelle branche.

## Phase 1 — Socle Firebase

- Émulateurs Auth, Firestore, Functions et Storage sur le projet fictif `demo-fbo-plus`.
- Règles Firestore et Storage basées sur les custom claims, tout étant refusé par défaut.
- Connexion FBO+ par téléphone/OTP, PIN côté serveur (empreinte scrypt, blocage après 5 échecs), biométrie conservée.
- Rôles par Cloud Function, journal `auditLogs`, App Check exigé hors émulateur.
- Refonte de l'écran Profil et de sa page de modification.

## Phase 2 — Application FBO+

- Catalogue, commandes, profil et clients sur Firestore, avec cache hors ligne.
- Commandes par Cloud Functions : prix recalculés, réduction plafonnée à la marge du grade, stock réservé en transaction, sans doublon en cas de nouvelle tentative.
- Suivi en temps réel avec chronologie, historique, statistiques et CC existantes conservées.
- Fiches clients avec historique.
- Boutique personnelle : lien, QR code et page publique.
- Import des données du téléphone, sur accord explicite : les ventes et le profil locaux sont copiés, jamais effacés.

## Phase 3 — FBO+ Admin (`admin-web/`)

- Connexion réservée au personnel, menu adapté au rôle.
- Centre d'appel : files par statut, modification, confirmation, annulation motivée, attribution du livreur.
- Stocks multi-entrepôts : entrées, inventaires, alertes de stock bas.
- Produits, livreurs (performance, dernière position), utilisateurs (rôles, comptes internes, suspension), centres et tarifs.

## Phase 4 — FBO+ Delivery (`delivery-app/`)

- Connexion réservée aux comptes livreurs, sans auto-inscription.
- Missions, GPS partagé pendant la livraison, itinéraire, appel client.
- Encaissement, photo et signature obligatoires, signalement de retour.
- Historique et revenus.

## Phase 5 — Notifications

- Chaque changement de commande crée une notification pour le distributeur, et une mission pour le livreur, sans doublon.
- Écran Notifications dans FBO+, pastille du nombre de nouvelles commandes dans l'admin.
- Envoi push FCM écrit et protégé : il ne s'exécute pas sur émulateur.

## Commandes par pays, pour soi ou un filleul

Branche `feature/commande-livraison-validation`, fusionnée dans `main`.

- FBO+ : la commande se fait en deux écrans. D'abord les produits, puis « Continuer » : pays, pour qui (ma commande, ou mon filleul avec nom, prénom et ID Forever), puis livraison ou validation.
- Livraison : nom du client, téléphone obligatoire, deuxième téléphone facultatif, quartier et adresse. Validation : aucune information client, la commande est validée sur l'ID Forever du distributeur ou du filleul.
- « Ma commande » exige l'ID Forever renseigné dans le profil.
- Chaque commande part vers l'administration de son pays : l'admin, l'opérateur et le gestionnaire de stock ne voient que leur pays, côté règles Firestore comme côté Cloud Functions. Le super administrateur voit tout et change le pays d'un compte dans Utilisateurs.
- Admin : colonnes Pour, Type et Pays, détail avec bénéficiaire et ID Forever, bouton « Valider sur l'ID » pour une commande en validation prête. Les livreurs proposés sont ceux du pays de la commande.
- Delivery : bouton d'appel du deuxième numéro du client.
- Le Sénégal n'a pas encore d'entrepôt : ses commandes sont refusées avec un message clair.
- Comptes de test ajoutés pour la Côte d'Ivoire : admin +225 07 00 00 00 11, livreur +225 07 00 00 00 14, entrepôt `abidjan`.

## Règles de prix et de commande (2026-11-10, à la demande de l'utilisateur)

- **Frais de livraison et d'expédition** : jamais choisis par le distributeur ni le livreur. La commande arrive « frais à fixer » ; le centre d'appel les saisit à la confirmation (livraison : fourchette du pays, Burkina 1 000 à 2 000, Côte d'Ivoire 2 000 à 5 000). Pas de confirmation ni de livreur sans frais fixés. Plus tard : calcul automatique selon le lieu.
- **Expédition** : ville, province ou village saisi par le distributeur, destinataire (nom, téléphones), gare facultative. Plus de liste de villes ni de prix affichés.
- **Validation sur l'ID** : pas de réduction ; à payer = prix public − remise du grade + 2 000 FCFA de frais de validation (`fraisValidation` par pays).
- **Réduction** (livraison, expédition) : question « Avez-vous fait une réduction au client ? » ; « Non » = 0.
- **Numéro de commande** unique et suivi (N° 1, N° 2…, compteur `compteurs/commandes`) ; plus de titre à saisir, la note reste.
- **Pays** : liste déroulante avec drapeau et recherche ; Guinée (Conakry, +224) ajoutée, fermée tant qu'elle n'a pas d'entrepôt.

## Connexion Google, validation au siège, boutique en ligne (2026-11-10)

- **Connexion** : Google (bouton principal) ou email et mot de passe, puis directement le PIN. Plus aucun SMS (coût zéro). Personnel et livreurs : le super administrateur **invite une adresse** (Utilisateurs) ; le rôle s'applique à la première connexion Google ou email confirmé ; une adresse non invitée est refusée sans compte créé.
  - Pour la vraie connexion Google : console Firebase (compte FBO+) → Authentication → Google → Activer, retélécharger `google-services.json`, puis compiler avec `-Pfbo.googleWebClientId=<identifiant client Web>`. Sans cela, sur émulateurs, le bouton Google ouvre un « compte Google de test ».
  - Comptes de test du personnel : `superadmin@fboplus.test`, `admin.bf@`, `operateur.bf@`, `stock.bf@`, `livreur.bf@`, `admin.ci@`, `livreur.ci@fboplus.test` ; mot de passe dans `firebase/scripts/initialiser-emulateurs.mjs`.
- **Frais de livraison** : fourchette par pays (Burkina 1 000 à 2 000, Côte d'Ivoire 2 000 à 5 000, paliers de 500), choisis à la commande, ajustables par le centre d'appel. Zones de livraison facultatives (Paramètres).
- **Validation au siège Forever** : chaque commande terminée verse ses produits dans la réserve de l'ID bénéficiaire ; à l'achat minimum (36 000 FCFA, réglable) un lot part au siège. Admin « Validations siège » : export Excel, impression PDF, « Marquer validé » avec le reçu. FBO+ « Validations au siège » : réserve, montant manquant, CC.
- **Boutique en ligne** : le client commande depuis la boutique (QR code ou lien) ; la commande arrive dans FBO+ « Commandes de ma boutique » ; « Préparer » ouvre la commande déjà remplie.
- **Affectation intelligente** : livreurs classés (charge, même quartier, distance à l'entrepôt, fiabilité), bouton « Affecter le meilleur », affectation automatique activable par pays.
- **Note de commande** pour le centre d'appel, visible dans l'admin et par le livreur.

Suite (2026-11-10) :
- **Messagerie** distributeur ↔ centre d'appel du pays (admin « Messages », FBO+ « Centre d'appel », depuis le suivi d'une commande).
- **CRM** : carnet alimenté par les commandes, catégories (prospect, nouveau, fidèle, VIP), liste « À relancer », relances à 7, 15 ou 30 jours, message WhatsApp de fidélisation.
- **Formations** (`firebase/seed/formations.json`) : 5 cours, quiz corrigés par le serveur, certificats à 80 %, fiches produits illustrées, **plan de progression** (seuils officiels de la Company Policy 2026 : AA 2 CC, A 10 CC, MA 60 CC, M 120 CC ; actif 4 CC). La Company Policy n'est **pas** copiée (« Reproduction interdite ») : le cours en donne un résumé non officiel.
- **Mon équipe et rapports** : ID du parrain dans le profil, filleuls et leurs CC du mois, rapport Excel ou PDF à partager ; export Excel des commandes dans l'admin.
- **KYC des livreurs** : dossier obligatoire avant toute mission, validé par le super administrateur (« Identités livreurs »).
- **Contrôle qualité** (4 points obligatoires avant « prête ») et **réapprovisionnement** automatique sous le seuil d'alerte (admin « Réapprovisionnement »).
- Premier super administrateur : `node scripts/creer-super-admin.mjs <projet> <adresse Google>` (invitation, puis connexion Google à l'admin).

Restent hors de portée sans compte externe : Wallet et paiements, FBO+ AI, mise en ligne (Blaze). Voir `ECARTS-SPECIFICATION.md`.

## Sécurité des rôles et mode maintenance (2026-11-09)

Branche `feature/securite-maintenance`, fusionnée dans `main`.

Répartition des pouvoirs :

| Rôle | Peut |
|---|---|
| Super administrateur | Tout : comptes (créer, rôle, pays, suspendre, supprimer), grades, ID Forever, catalogue, entrepôts, tarifs, villes, centres, paramètres, journal, maintenance. Voit tous les pays. |
| Administrateur de pays | Recevoir et faire suivre les commandes de son pays (confirmer, préparer, assigner, valider, expédier, annuler), gérer le stock de son pays, voir ses livreurs. |
| Opérateur | Confirmer, assigner, valider et expédier les commandes de son pays. |
| Gestionnaire de stock | Préparer les commandes et gérer le stock de son pays. |
| Distributeur | Ses commandes, ses clients, son profil, sa vitrine. |
| Livreur | Ses missions et sa position. |

Corrections de l'audit :
- le carnet de clients d'un distributeur n'est plus lisible par le personnel (il l'était, tous pays confondus) ;
- le journal et les mouvements de stock ne sont lisibles que par le super administrateur ;
- un administrateur de pays ne peut plus créer de comptes, changer un rôle, suspendre, attribuer un grade ni modifier catalogue, tarifs, villes, entrepôts ou paramètres ;
- suppression de compte (`supprimerCompte`) : connexion impossible, PIN, carnet de clients, vitrine et appareils effacés ; les commandes restent pour l'historique.

Mode maintenance (`parametres/maintenance`, réglé par `definirMaintenance`) :
- le super administrateur l'active dans Paramètres, avec un message et une durée prévue ;
- FBO+, FBO+ Delivery, l'admin et la boutique publique affichent un écran d'attente poli avec l'heure de retour, puis reprennent seuls à la fin ;
- le serveur refuse toute action et les règles toute écriture, sauf pour le super administrateur.

## FBO+ Siège : application du correspondant (2026-11-12)

- Troisième application Android (`siege-app`, « FBO+ Siège »), rôle `correspondant` invité par le super administrateur, un pays.
- Lots de validation en direct : « À déposer » (sélection, total d'argent à apporter, « Déposer au siège » → statut `au_siege`) et « Reçus attendus » (lots déposés sans reçu).
- Scan en direct (CameraX + ML Kit sur le téléphone, sans réseau) : aucune photo enregistrée sur le téléphone. « Lire ce reçu » envoie le texte à `lireRecu` (ID Forever, total, TVA, numéro du reçu, lot correspondant) ; « Valider ce reçu » envoie l'image (en mémoire) dans `recus/{pays}/{lot}/` puis `validerLotSiege` avec la facture : régularisation du wallet et CC validés. Connexion instable : message clair, on réessaie.
- À régler avec un vrai reçu Forever : la lecture des lignes de produits (prix unitaires) ; aujourd'hui l'ID, le total, la TVA et le numéro sont lus.

## Paiements sur les numéros de dépôt de FBO+, sans agrégateur (2026-11-12)

- Le super administrateur saisit les numéros marchands par pays et par opérateur (Admin > Paramètres > Numéros de dépôt ; `parametres/numerosDepot`).
- Livraison : le client envoie le montant sur un numéro de FBO+ ; le livreur déclare l'opérateur et la référence du SMS (capture facultative) et peut terminer la livraison. Recharge de wallet : même chemin depuis « Déposer ».
- L'administration du pays vérifie dans le compte marchand (Admin > Wallet > Paiements à vérifier) : « Reçu » déclenche la répartition automatique ou crédite le wallet ; « Refuser » (motif) ne crédite rien, et une livraison déjà remise repasse en argent à récupérer.
- Sécurité (`functions/src/declarations.ts`) : montant de commande fixé par le serveur, référence utilisable une seule fois par opérateur (verrou illisible par les clients), seule l'administration du pays décide, une seule décision, journal et notification.
- Retraits : sélection, export par opérateur pour le paiement de masse, « Marquer la sélection payée ».
- Plus tard : agrégateur (FeexPay en priorité) quand le volume le justifie ; les paiements simulés restent pour les tests.

## Corrections de sécurité (2026-12-22, à la demande de l'utilisateur)

- **Droits à jour** : `onAppel` (`compte.ts`), `firestore.rules` et `storage.rules` relisent `users/{uid}`. Compte suspendu, rôle retiré ou pays changé : plus aucun droit tout de suite. Conséquence : tout compte de test doit avoir un profil avec `role`, `statut: "actif"` et `pays`.
- **Paiement déclaré par le distributeur** : ne dispense plus le livreur d'encaisser tant que l'administration n'a pas confirmé (`paiement.declarePar`). Payé en espèces entre-temps : si le paiement déclaré est aussi arrivé, il est inscrit à rembourser au client.
- **PIN** remplacé sans l'ancien : retraits bloqués 24 heures (`retraitsBloquesJusqua`) et notification.
- **Codes email** : chaque demande a son code et un numéro secret `demande`, à renvoyer avec le code. Un tiers ne bloque plus une adresse avec un seul appareil. L'adresse IP est la dernière de `X-Forwarded-For` (à confirmer en ligne).
- **Fichiers** : photos et captures vérifiées par le serveur (`fichiers.ts`), pas de SVG, captures et preuves limitées au pays (`capturesDeclarees`).
- **Règles** : types et tailles contrôlés sur profils, positions et boutiques ; la liste des boutiques n'est plus lisible (une boutique s'ouvre par son lien).
- **Site** : en-têtes de sécurité dans `firebase.json` ; `GardeErreur` évite une administration blanche. Une nouvelle adresse externe appelée par le site doit être ajoutée à `connect-src`.
- **Android** : sauvegarde Google coupée pour FBO+, écrans PIN, wallet et identité protégés des captures (versions publiées), copie hors ligne effacée au démarrage qui suit une déconnexion.
- **Limites acceptées** : pas de PIN pour le retrait d'un livreur (nouveau numéro signalé à l'administration) ; un attaquant avec beaucoup d'adresses IP peut encore saturer les codes d'une adresse email (Google reste possible).

## Quatrième contrôle de sécurité (2026-12-23, à la demande de l'utilisateur)

- **Retours** : signaler un retour ne remet plus les produits en vente. Ils restent réservés (`retourRecu: false`) jusqu'à ce que le gestionnaire de stock ou l'administrateur du pays confirme dans Admin > Stocks > Retours à recevoir (`confirmerRetour`) : reçus, ou abîmés/manquants (sortis du stock, motif obligatoire). Le livreur voit « Produits à rapporter à l'entrepôt ».
- **Plafond des livreurs** : les paiements mobiles déclarés par le livreur et pas encore vérifiés (`mobileAVerifier`) comptent avec ses espèces. L'administration doit donc vérifier les paiements régulièrement, sinon un livreur honnête peut être bloqué.
- **Livreur qui change de pays, de rôle, ou supprimé** : refusé aussi avec un paiement à vérifier ou des produits à rendre (`livraisonNonSoldee`).
- **Réserve de validation par pays** : les ventes d'un distributeur dans deux pays ne se mélangent plus dans le même lot (`cleReserve`).
- **Connexion par code email** : à la première preuve de l'adresse, un compte Google, un numéro ou un téléphone attachés avant par un tiers sont retirés, en plus du mot de passe.
- **Identité des livreurs** : photos jamais remplacées, nom figé une fois l'identité vérifiée, et un dossier renvoyé pendant la lecture doit être relu avant décision.
- **Saisies piégées** : lignes de reçu limitées à 200 caractères (une ligne immense figeait le serveur) ; un pays inventé dans un profil revient au pays par défaut du wallet.
- Dépendances : aucune vulnérabilité connue (`npm audit`) ; aucun secret trouvé dans l'historique Git.
- Tests : `firebase/tests/controle4.test.ts` et `regles.test.ts` (chaque attaque passait avant sa correction).

## Troisième contrôle de sécurité : livreurs, connexion, applications (2026-12-22, à la demande de l'utilisateur)

- **PIN des livreurs** : obligatoire à chaque retrait, comme les distributeurs. FBO+ Delivery le fait créer juste après la connexion ; Wallet > Retirer permet de le changer ou de le remplacer s'il est oublié (24 h sans retrait).
- **Code PIN** : codes trop faciles refusés (0000, 1234…). Blocage de 15 minutes, puis 1 heure, puis 24 heures ; le titulaire est prévenu.
- **Codes email** : un téléphone déjà connecté à une adresse garde un secret (`appareilsReconnus`) et a ses propres limites : un attaquant aux nombreuses adresses IP ne peut plus le priver de ses codes. Au plus 150 codes par jour pour les nouvelles adresses et 100 pour les comptes connus depuis un appareil inconnu (Brevo gratuit : 300 par jour) : **à relever dans `limites.ts` quand la formule Brevo change**. Un appareil inconnu peut encore être bloqué pendant une telle attaque : Google reste disponible.
- **Espèces des livreurs** : plus de nouvelle mission au-delà de 200 000 FCFA gardés, réglable par pays dans Admin > Paramètres (`plafondEspeces`).
- **Admin > Paramètres** : enregistrer les tarifs n'efface plus les autres réglages du pays (commission de la plateforme, coefficient appris).
- **Boutique** : 12 commandes par heure au plus depuis une même adresse IP, par boutique.
- **Règles** : jetons de notification réservés aux vrais comptes ; fichiers fermés tout de suite à un membre du personnel qui change de pays. Quiz fermés aux visiteurs.
- **Admin** : déconnexion après une heure sans activité. **Android** : aucune donnée copiée lors du transfert vers un autre téléphone.
- **Essai sur téléphone (TECNO Spark 10C)** : création, changement et refus du PIN, retraits du livreur, connexion au Siège. Deux défauts corrigés : Google proposait d'enregistrer le code PIN (`JamaisEnregistrer`, à poser près de tout champ de PIN) ; le clavier cachait le bas des feuilles du wallet.
- **Essai de FBO+ sur téléphone** : connexion, PIN, retrait, onglets et commande de livraison essayés avec un compte fictif. Corrigé : l'application relancée après une fermeture forcée, ou quittée depuis l'écran du PIN, s'ouvrait sans code (`SecureTokenStorage.shouldLock`) ; un profil local refusé réapparaissait au redémarrage (il reste sur le téléphone, rangé à part) ; un PIN refusé ramène à la première étape.
- Tests : `firebase/tests/securite.test.ts` et `regles.test.ts` (chaque attaque passait avant sa correction).

## Deuxième contrôle de sécurité, côté argent (2026-12-22, à la demande de l'utilisateur)

- **Monnaie** : commandes, dépôts et retraits refusés dans un pays sans devise réglée (`exigerDevise`, aujourd'hui la Guinée), même avec un entrepôt. Ses prix sont à régler avant de l'ouvrir.
- **Transport payé par le distributeur** : quand le centre fixe ou corrige les frais, la différence est prise ou rendue sur le wallet (`preparerFrais`). Solde insuffisant : la commande n'avance pas.
- **Retraits** : une dette ne se retire pas et se règle d'abord quand un retrait est refusé. Compte suspendu : retraits en attente gelés (`gele`), impossibles à valider.
- **Personne ne décide pour son propre argent** (`exigerPasSoiMeme`) : retraits, dépôts, espèces, remboursements, lots, demandes.
- **Suppression d'un compte** : refusée s'il reste de l'argent, une dette, un paiement à vérifier, une commande ou une livraison en cours, des espèces non remises.
- **Ancienne vente importée** : ne peut plus recevoir de déclaration de paiement.
- **Admin > Wallet** : remboursement toujours vers le numéro qui a payé ; échecs du paiement groupé affichés ; colonne « Doit à FBO+ ».
- Tests : `firebase/tests/failles.test.ts` (chaque attaque passait avant sa correction).

## Argent des commandes annulées, retournées ou expédiées (2026-12-22, à la demande de l'utilisateur)

- **Demandes du distributeur** : l'état de la commande est revérifié au moment où l'argent bouge (`exigerEtape`). Annuler ferme la demande en attente ; une validation ne part pas au siège tant qu'une demande attend.
- **Expédition** : le colis ne part qu'une fois le paiement confirmé, puis l'argent est réparti. Le distributeur paie depuis le suivi de la commande (« Payer … FCFA »), dès que les frais sont fixés.
- **Client à rembourser** : commande annulée, retournée ou payée deux fois. Fiche `remboursements` écrite par le serveur, visible dans Admin > Wallet > À rembourser. L'administration renvoie l'argent depuis le compte marchand, puis note la référence (`confirmerRemboursement`, une seule fois, journalisé). FBO+ n'envoie rien tout seul.
- **Retour** : le complément pris sur le wallet du distributeur lui revient en entier.
- **Références** : comparées sans ponctuation. Paiement reçu en plus des espèces : « Reçu » l'inscrit à rembourser et la référence reste prise. Déclaration corrigée après un refus : le livreur ne doit plus rien.
- **Lot validé au siège avant la remise des espèces** : la part de facture (`factureSiege`) attend dans la commande et remplace l'estimation à la répartition. Le montant de la facture est obligatoire.
- Tests : `firebase/tests/argent.test.ts`, avec un contrôle de caisse (chaque franc encaissé se retrouve dans un wallet ou un compte). Sur un ordinateur chargé, `firebase emulators:exec --inspect-functions …` prend bien moins de mémoire, mais traite les appels un par un : repasser ensuite les tests simultanés sans cette option.

## Protection des paiements par agrégateur (2026-12-22, à la demande de l'utilisateur)

- Aucun agrégateur n'est branché (`AGREGATEUR = null` dans `firebase/functions/src/agregateur.ts`) : dépôts et paiement mobile à la livraison restent fermés en ligne. Reste à faire après le choix : le fichier du fournisseur (création, vérification, notification), sa clé avec `defineSecret`, et les écrans des applications.
- `paiements.ts` : une notification reçue n'est jamais crue. Le serveur interroge l'agrégateur, compare référence, montant et devise, puis crédite une seule fois. Tout écart devient une `anomalie`, écrite dans `auditLogs` (`paiement_anomalie`), sans crédit : il n'y a pas encore d'écran admin pour les traiter.
- Le lien de paiement est refusé s'il n'est pas en HTTPS sur le domaine de l'agrégateur.
- Le contrat `Agregateur` ne contient ni virement ni remboursement. Ne pas en ajouter : les retraits restent payés à la main.
- Fiches `intentionsPaiement` fermées à toutes les applications. Tests : `firebase/tests/paiements.test.ts`, avec un faux agrégateur.

## Répartition automatique de l'argent (2026-11-12)

- Le distributeur indique librement **ce que paie le client** et qui paie la livraison, puis confirme le montant. Si ce prix ne couvre pas la validation, la livraison (non facturée au client) et la commission, le **complément est pris sur son wallet** à la commande ; sans solde suffisant, la commande est refusée. L'excédent éventuel lui est rendu dès que le centre fixe les frais.
- Validation sur l'ID : le distributeur demande l'annulation ou la modification ; l'administration accepte (wallet remboursé ou ajusté) ou refuse avec un motif (`deciderDemande`). Validée au siège : ni annulable, ni modifiable, ni remboursable.
- À la livraison : paiement **mobile money** (QR code ou demande sur le téléphone du client ; simulé sur les émulateurs) ou **espèces** (réparties quand l'administration confirme la remise par le livreur). Plus de signature du client ; plus de liste de contrôle qualité.
- Répartition (`functions/src/repartition.ts`), une seule fois par commande, somme vérifiée : réserve de validation (prix appris des factures, sinon prix remisé × coefficient du pays), commission du livreur, part livraison de la plateforme, commission FBO+ (réglable : `commissionPlateformeFixe`, `commissionPlateformePct`, `margeSecuritePct` dans `tarifsPays`), bénéfice du distributeur. Bénéfice négatif : dette, réglée en priorité par les entrées suivantes.
- Validation au siège : montant réel de la facture (et prix unitaires facultatifs). Surplus rendu, déficit prélevé, prix retenus par pays et par grade, sinon coefficient du pays ajusté.
- Sécurité : montants calculés par le serveur seulement, PIN exigé pour chaque retrait d'un distributeur, plafond de 500 000 FCFA de retraits par 24 h, nouveau numéro signalé à l'administration, comptes de la plateforme lisibles par l'administration du pays seulement.
- Validation sur l'ID : payée par le wallet du distributeur (prix de validation du grade + frais de validation), refusée si le solde ne suffit pas, remboursée si annulée, régularisée avec la facture du siège.
- À décider : commission FBO+, part du livreur sur les frais, taux de taxes de départ, marge de sécurité (tout est à 0 % ou à la commission actuelle du livreur par défaut).

## FBO+ Wallet, première partie (2026-11-12)

- Serveur (`firebase/functions/src/wallet.ts`) : `wallets/{uid}` (solde, montant bloqué) et `mouvements` inscrits par le serveur seul ; `demarrerDepot`, `confirmerDepotSimule`, `demanderRetrait`, `deciderRetrait` (administration du pays), `ajusterWallet` (super administrateur, motif, journal). Idempotence, limites de débit, moyens de paiement et numéros vérifiés par pays. Réglages dans `parametres/wallet` (dépôt 500 à 1 000 000, retrait 5 000 à 500 000 FCFA par défaut).
- Paiements simulés sur les émulateurs seulement ; en production, les dépôts restent fermés tant qu'aucun agrégateur n'est branché.
- Écrans : « Mon wallet » dans FBO+ (Profil), onglet « Wallet » dans Delivery (même fichier `WalletScreen.kt`), page « Wallet » dans l'admin (retraits à traiter, soldes, ajustement).
- Reste à décider : règles de répartition automatique (parts FBO, livreur, plateforme), agrégateur et agrément.

## Connexion par code email et nouvel écran (2026-11-10)

- Plus de mot de passe : Google, ou l'adresse email puis un code à 6 chiffres reçu par email, puis le code PIN (FBO+). Même chose dans Delivery, où seuls les livreurs invités entrent.
- Serveur (`firebase/functions/src/codeEmail.ts`) : `demanderCodeEmail` et `verifierCodeEmail`. Code valable 10 minutes, empreinte salée seulement (`codesEmail`, illisible par les clients), 5 essais, usage unique, pas de renvoi avant 60 secondes, débit limité par adresse et par appareil. Le bon code donne un jeton de connexion ; le compte est créé au besoin et l'adresse est marquée prouvée (les invitations s'appliquent).
- L'email part en écrivant un document dans `mail`. Sur les émulateurs, le code s'affiche aussi dans le journal des fonctions.
- Écran de connexion sobre (noir, or, blanc), dessiné dans l'application (`ConnexionDesign.kt`, copié à l'identique dans Delivery) : anneau d'or tracé autour du « + », lettres FBO, montée du logo, contenu en cascade, puis halo qui respire. Delivery affiche « DELIVERY » avec un scooter et « Espace livreur ».

## Protection contre les rafales de requêtes (2026-11-08)

Branche `feature/limitation-requetes`, fusionnée dans `main`.

Firebase n'a pas de serveur à nous devant lequel placer un reverse proxy : les applications parlent directement à Google, qui absorbe déjà les attaques massives. La protection porte donc sur chaque utilisateur :

- **Limiteur par compte** (`firebase/functions/src/limites.ts`) : toute fonction appelable passe par `onAppel`, qui compte les appels par compte et par action (fenêtre fixe, compteurs dans `limitesDebit/{uid}`, illisibles par les clients). Exemples : 10 commandes par minute, 5 changements de PIN et 10 vérifications de PIN par 10 minutes, 120 appels par minute toutes actions confondues. Au-delà : refus immédiat « Réessayez dans N secondes », sans toucher aux données, et sans gêner les autres comptes.
- **Plafond de serveurs** : 10 instances au plus par fonction (`MAX_INSTANCES`), pour borner la facture sous une rafale.
- Déjà en place : PIN bloqué 15 minutes après 5 erreurs, règles Firestore strictes, App Check exigé en production.

## Réglages de fiabilité (2026-11-07)

Branche `feature/reglages-fiabilite`, fusionnée dans `main`.

- **PIN oublié** : juste après le code SMS, « Code oublié ? Choisir un nouveau code » mène directement à la création d'un nouveau PIN. Plus tard, il ramène à la connexion par SMS. Les ventes du téléphone sont conservées.
- **Grade** : le distributeur ne fait qu'une demande (`gradeDemande`). Seule l'administration de son pays attribue le grade (`definirGrade`), dans Utilisateurs (bouton « Demandes de grade »). En attendant, la remise est celle du grade validé, ou de Client Privilégié. Le distributeur est prévenu par une notification.
- **ID Forever** : l'administration corrige un ID erroné (`corrigerIdForever`), avec trace dans le journal et notification.
- **Tarifs par pays** : frais de livraison et commission du livreur dans `tarifsPays/{pays}`, réglés par l'administration de chaque pays dans Paramètres. Les tarifs communs servent tant qu'un pays n'a pas les siens. FBO+ affiche les frais et le total avant l'envoi.
- **Nom des commandes** : une commande sans titre porte le nom du client ou du bénéficiaire.
- **Boutique publique** : photos des produits (`admin-web/public/produits`, à recopier avec `node scripts/copier-photos-boutique.mjs` après l'ajout d'un produit).
- **Livreur** : la position est partagée pendant toute la livraison, écran éteint compris, par un service avec notification permanente. Il s'arrête seul à la fin de la livraison ou à la déconnexion.
- **Entrepôts** : dans un pays à plusieurs entrepôts, la commande part du premier (champ `priorite`, puis nom) qui a tout le stock.

## Expédition vers une autre ville

Branche `feature/expedition`, fusionnée dans `main`.

- FBO+ : troisième choix « Expédition ». Le distributeur choisit la ville dans la liste du pays (avec ses frais), puis donne le nom et le téléphone du destinataire (deuxième téléphone facultatif), la compagnie de transport s'il la connaît, et des précisions (gare, point de retrait).
- Les frais de la ville s'ajoutent au total. Le centre d'appel peut les ajuster tant que la commande est nouvelle ou confirmée.
- Admin, Paramètres : chaque pays tient sa liste de villes d'expédition et leurs frais (ajouter, changer les frais, fermer).
- Admin, Centre d'appel : une expédition prête se marque « Expédiée » avec la compagnie (obligatoire à ce moment si le distributeur ne l'a pas donnée) et le numéro du colis. Le stock sort à ce moment.
- Villes de test : Bobo-Dioulasso, Koudougou, Ouahigouya (Burkina) ; Bouaké, Yamoussoukro, San-Pédro (Côte d'Ivoire).

Testé sur téléphone le 2026-11-07 : commande en expédition vers Bobo-Dioulasso sans compagnie, frais ajustés de 2 500 à 3 000 FCFA dans l'admin, confirmée, préparée, expédiée par STAF avec un numéro de colis. Le suivi du téléphone a tout affiché en direct, le stock est sorti (100 → 99, rien de réservé), 4 notifications envoyées. Une validation a aussi été envoyée.

Défauts trouvés par ce test et corrigés :
- après l'envoi, FBO+ restait sur une liste de produits vide au lieu de revenir aux ventes ;
- l'écran du PIN n'avait aucune sortie si le code était oublié : ajout de « Code oublié ? Se reconnecter avec mon numéro », qui conserve les ventes du téléphone ;
- l'admin affichait « Livraison » pour les frais d'une expédition.

À savoir : après `npm run donnees`, l'ancien compte du téléphone n'existe plus, donc son PIN est refusé. Utiliser « Code oublié ? » pour se reconnecter.

## Chaque pays reste chez lui (2026-12-22)

- Commandes, livraisons, stocks, wallets, messages et reçus : le personnel ne lit et ne traite que ceux de son pays (règles Firestore et Storage, et chaque fonction du serveur). Le super administrateur voit tout.
- Livreurs : l'affectation, automatique ou manuelle, ne propose que ceux du pays de la commande.
- Un livreur en mission, ou qui doit encore remettre des espèces, ne peut plus changer de pays ni de rôle avant d'avoir fini.
- Un compte qui reçoit un rôle prend le pays de sa fiche, jamais un ancien pays resté dans ses droits.

## Onglet Santé sans maladies (2026-12-22)

- L'onglet Santé classe les produits par besoin du quotidien (digestion, énergie, articulations, peau…), plus par maladie. Symptômes et risques retirés. Avertissement : ces produits ne remplacent ni un traitement ni un médecin.
- Fiches produits, formations et boutique : étiquettes et descriptions sans nom de maladie. Garder cette règle pour tout nouveau texte.

## Test de bout en bout sur téléphone

Réalisé le 2026-11-06 sur TECNO Spark 10C (Android 12), avec les émulateurs Firebase et des codes SMS simulés. Une commande créée dans FBO+ a été suivie en direct pendant son traitement dans l'Admin, puis livrée avec FBO+ Delivery.

Vérifié : première connexion sur un compte neuf, déconnexion réelle, reprise des données du téléphone sans doublon, réduction plafonnée, stock réservé puis sorti, chronologie en temps réel, 6 notifications sans doublon, refus d'un numéro inconnu dans Delivery, position GPS, photo, signature, encaissement, commission, QR code.

Défauts trouvés par ce test et corrigés :
- plantage à l'ouverture après 5 minutes d'absence (verrouillage automatique) ;
- application vide à la première connexion (écoutes Firestore refusées avant l'attribution du rôle) ;
- reprise des données proposée avant le déverrouillage ;
- Admin bloqué sur « Chargement » après une session révoquée ;
- Delivery : ancien code conservé après un refus, et pas de moyen de corriger le numéro.

## Limites connues

- Créer une commande exige une connexion, car le prix est calculé par le serveur. La consultation et les fiches clients fonctionnent hors ligne.
- Les comptes de l'ancien backend Ktor ne sont pas migrés.
- Firebase BoM reste en 34.19.0 : la version 35 exige Kotlin 2.4, le projet est en 2.2.10.

## Reste à tester sur téléphone

1. FBO+ : fiches clients, annulation et modification d'une commande, boutique publique ouverte depuis le QR code, consultation hors ligne.
2. FBO+ Delivery : signalement d'un retour, itinéraire, appel client.
3. Biométrie, saisie du PIN après verrouillage automatique, changement de PIN.
4. Lien entre deux téléphones : le test a été fait sur un seul appareil.
5. FBO+ : payer une expédition depuis le suivi de la commande, puis la voir passer à « Paiement reçu ».

## Pour le lancement

Suivre `MISE-EN-LIGNE.md`, étape par étape. C'est l'utilisateur qui met en ligne. Emails de connexion : `functions/src/envoiEmail.ts` (Brevo), à la place de l'extension « Trigger Email » que Firebase arrête. Pages publiques : `admin-web/src/pages/Legal.tsx`.

Sans `-Pfbo.firebaseReel=true`, les builds Android utilisent toujours les émulateurs, même si `google-services.json` est présent. Sans vrai identifiant dans `.firebaserc`, un `firebase deploy` vise le projet fictif et échoue.

## Lancer l'environnement local

Une seule fois, depuis la racine du projet :

```bash
node scripts/preparer-poste.mjs
```

À chaque session, dans `firebase/` :

```bash
npm run emulateurs
```

Puis, dans un second terminal, une fois les émulateurs prêts :

```bash
npm run donnees
```

Arrêter avec Ctrl+C pour conserver les données dans `firebase/.emulateurs/`. Pour créer une commande de démonstration : `node scripts/commande-test.mjs`.

Admin, dans `admin-web/` :

```bash
npm run dev
```

Téléphone en USB, à refaire à chaque branchement :

```bash
adb reverse tcp:9099 tcp:9099
adb reverse tcp:5001 tcp:5001
adb reverse tcp:8080 tcp:8080
adb reverse tcp:9199 tcp:9199
```

Comptes fictifs : super admin `+22670000010`, admin `+22670000011`, opérateur `+22670000012`, gestionnaire `+22670000013`, livreur `+22670000014`. Les codes SMS de test s'affichent dans l'interface des émulateurs (http://127.0.0.1:4000, Auth). Aucun vrai SMS n'est envoyé.
