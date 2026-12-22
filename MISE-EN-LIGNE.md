# Mettre FBO+ en ligne

À faire une fois, dans l'ordre, **avec le compte Google de FBO+**, jamais un compte personnel.
Les émulateurs restent sur l'ordinateur pour continuer à développer : les testeurs utilisent le vrai projet, sans être dérangés.

Ne partagez jamais (message, capture, dépôt Git) : mots de passe, clé Brevo, fichier de signature.

## 1. La carte et Firebase

1. [Console Firebase](https://console.firebase.google.com/project/fbo-plus) > passer le projet en formule **Blaze** et ajouter la carte.
2. Google Cloud > Facturation > **Budgets et alertes** : créer une alerte (par exemple 5 $). Une alerte prévient, elle ne bloque pas les dépenses.
3. **Firestore** > créer la base en mode production, région `europe-west1`. La région ne pourra plus être changée.
4. **Storage** > commencer, même région.
5. **Authentication** > Méthodes de connexion : activer **Google**, **Email/Mot de passe** (site admin) et **Anonyme** (boutique en ligne). Laisser **Téléphone** désactivé.

## 2. Les emails (Brevo)

1. Créer un compte sur [brevo.com](https://www.brevo.com) avec l'adresse de FBO+.
2. Ajouter et valider une adresse d'expédition. Une adresse d'un domaine à FBO+ arrive bien mieux qu'une adresse Gmail.
3. Créer une **clé API** et la garder pour l'étape 5.
4. Copier `firebase/functions/.env.exemple` en `firebase/functions/.env.fbo-plus` et y écrire l'adresse d'expédition.

## 3. Le site (admin et boutiques)

1. Firebase > Paramètres du projet > Ajouter une application **Web** « FBO+ Admin ».
2. Google Cloud > reCAPTCHA > créer une clé **Web, basée sur un score**, pour les domaines `fbo-plus.web.app` et `fbo-plus.firebaseapp.com`.
3. Firebase > **App Check** > enregistrer l'application Web avec cette clé (reCAPTCHA Enterprise).
4. Copier `admin-web/.env.enligne.exemple` en `admin-web/.env.enligne` et compléter. S'il manque une valeur, la compilation s'arrête et dit laquelle.

## 4. La signature des applications

Dans PowerShell, à la racine du projet (la commande demande de choisir un mot de passe) :

```powershell
keytool -genkeypair -v -keystore fbo-plus.jks -alias fboplus -keyalg RSA -keysize 2048 -validity 10000
```

Créer ensuite `signature.properties` à la racine :

```properties
fichier=fbo-plus.jks
alias=fboplus
motDePasse=VOTRE_MOT_DE_PASSE
```

Gardez une copie de `fbo-plus.jks` et du mot de passe hors de l'ordinateur. Git les ignore.

## 5. Envoyer le serveur et le site

Dans le dossier `firebase` :

```powershell
npx firebase login:list
```

Le compte affiché doit être celui de FBO+. Puis les deux secrets. Pour `PIN_PEPPER`, une longue suite aléatoire (40 caractères ou plus) : **ne la changez plus jamais**, sinon tous les codes PIN deviennent invalides. Pour `BREVO_API_KEY`, la clé de l'étape 2.

```powershell
npx firebase functions:secrets:set PIN_PEPPER --project fbo-plus
```

```powershell
npx firebase functions:secrets:set BREVO_API_KEY --project fbo-plus
```

Enfin, la mise en ligne (le site est recompilé tout seul pour le vrai projet) :

```powershell
npx firebase deploy --project fbo-plus
```

Puis Google Cloud > IAM : donner au compte de service des fonctions le rôle **Créateur de jetons du compte de service**. Sans lui, un code email correct ne connecte pas.

## 6. Votre compte super administrateur

1. Firestore > créer la collection `invitations`, avec un document dont l'identifiant est votre adresse email **en minuscules**.
2. Champs, tous de type texte : `email` (la même adresse), `nom`, `role` = `super_admin`, `pays` = `Burkina Faso`.
3. Ouvrir https://fbo-plus.web.app et choisir « Continuer avec Google » avec cette adresse.

Le vrai projet démarre vide : créer entrepôt, tarifs, numéros de dépôt et produits dans l'admin avant d'inviter des testeurs.

## 7. Google Play et les testeurs

1. Créer le compte [Play Console](https://play.google.com/console) (25 $, une vraie carte : les cartes prépayées sont refusées).
2. Firebase > ajouter trois applications **Android** : `com.benjo.fboplus`, `com.benjo.fboplus.delivery`, `com.benjo.fboplus.siege`.
3. Créer les trois applications dans la Play Console, avec la signature d'application Google Play. Copier les empreintes **SHA-1 et SHA-256** de la clé de signature **et** de la clé d'importation dans Firebase.
4. Télécharger chaque `google-services.json` dans son dossier : `app/`, `delivery-app/`, `siege-app/`.
5. Play Console > Intégrité de l'application : associer le projet Google Cloud `fbo-plus`. Firebase > App Check : enregistrer les trois applications avec **Play Integrity**.
6. Compiler, avec l'identifiant « client Web » affiché dans Authentication > Google :

```powershell
.\gradlew.bat :app:bundleRelease :delivery-app:bundleRelease :siege-app:bundleRelease "-Pfbo.firebaseReel=true" "-Pfbo.googleWebClientId=IDENTIFIANT_CLIENT_WEB"
```

7. Envoyer les fichiers `.aab` (dans `<application>/build/outputs/bundle/release/`) en **test interne** : les testeurs invités installent depuis le Play Store.
8. Un compte Play personnel récent doit ensuite faire un **test fermé** avec au moins 12 testeurs pendant 14 jours de suite avant la publication pour tous.

À chaque nouvel envoi, augmenter `versionCode` dans le `build.gradle.kts` de l'application.

Pages demandées par Google Play :
- confidentialité : https://fbo-plus.web.app/confidentialite
- suppression de compte : https://fbo-plus.web.app/suppression-compte

Les faire relire par une personne compétente en droit avant la publication.

## Le jour où vous choisissez un agrégateur de paiement

Rien n'est à faire tant que le paiement mobile automatique n'est pas ouvert. À régler dans votre compte marchand, vous-même :

1. Mot de passe unique et **double authentification**, pour chaque personne qui a accès au compte.
2. **Désactiver les virements et remboursements par API** (parfois « payout » ou « transfer »). S'ils ne peuvent pas être désactivés, le demander au support avant de signer.
3. Activer une alerte à chaque virement, et virer régulièrement le solde vers votre banque.
4. Ne jamais envoyer la clé secrète par message, ni la mettre dans une application ou sur le site. Elle s'enregistre avec `firebase functions:secrets:set`, comme celle de Brevo.
5. Si une clé a pu être vue par quelqu'un, la remplacer tout de suite chez l'agrégateur.

## 8. À essayer avant d'inviter du monde

- Au premier envoi des règles Storage, Firebase demande l'autorisation de lire Firestore : **répondre oui**. Sinon, toutes les photos sont refusées.
- Se connecter à l'admin avec Google et ouvrir une boutique : si une page reste vide, une adresse manque dans `Content-Security-Policy` (`firebase/firebase.json`).
- Relancer le contrôle « vibe-check » sur l'adresse en ligne : le simulateur local ignore les en-têtes de sécurité du site.
- Suspendre un compte de test pendant qu'il est ouvert : il doit être bloqué tout de suite.

- Recevoir un code email et se connecter ; se connecter avec Google.
- Inviter un livreur, valider son identité.
- Une commande complète, de la création à la livraison, avec un petit paiement réel vérifié dans l'admin.
- Une commande depuis une boutique en ligne.
- Un retrait refusé, puis un retrait payé.

Ensuite seulement, dans App Check, activer l'application stricte sur Firestore et Storage.
