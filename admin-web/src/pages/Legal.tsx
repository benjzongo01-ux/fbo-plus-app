import type { ReactNode } from "react";
import { Link } from "react-router-dom";

const CONTACT = "fboplusapp@gmail.com";
const MISE_A_JOUR = "22 décembre 2026";

function Page({ titre, children }: { titre: string; children: ReactNode }) {
  return (
    <main className="legal">
      <div className="logo">FBO+</div>
      <h1>{titre}</h1>
      <p className="discret">Dernière mise à jour : {MISE_A_JOUR}</p>
      {children}
      <h2>Nous contacter</h2>
      <p>Pour toute question ou demande : <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.</p>
      <nav>
        <Link to="/confidentialite">Confidentialité</Link>
        <Link to="/conditions">Conditions</Link>
        <Link to="/suppression-compte">Supprimer mon compte</Link>
      </nav>
    </main>
  );
}

export function Confidentialite() {
  return (
    <Page titre="Politique de confidentialité">
      <p>
        Cette page explique quelles données utilisent les applications FBO+, FBO+ Delivery et FBO+ Siège, le site
        d'administration et les boutiques en ligne des distributeurs.
      </p>

      <h2>Les données que nous utilisons</h2>
      <ul>
        <li><strong>Compte :</strong> nom, prénom, adresse email, téléphone, WhatsApp, pays, ville, ID Forever, ID du parrain et grade.</li>
        <li><strong>Clients :</strong> nom, téléphone, quartier et adresse, saisis par le distributeur ou par le client dans une boutique en ligne, pour préparer et livrer la commande.</li>
        <li><strong>Commandes et argent :</strong> produits, montants, solde et mouvements du wallet, numéro mobile money, référence et capture du paiement déclaré.</li>
        <li><strong>Livreurs :</strong> photos de la pièce d'identité et du visage, numéro de la pièce, adresse et personne à contacter, pour vérifier l'identité avant toute mission.</li>
        <li><strong>Position des livreurs :</strong> position du téléphone dans FBO+ Delivery, pour confier et suivre les livraisons, y compris lorsque l'application est réduite pendant une livraison. Une notification reste alors visible.</li>
        <li><strong>Photos :</strong> preuves de livraison et reçus de validation. Le texte du reçu est lu sur le téléphone ; ce texte et l'image sont ensuite envoyés à FBO+ pour la validation.</li>
        <li><strong>Messages</strong> échangés avec le centre d'appel, et résultats des formations.</li>
        <li><strong>Technique :</strong> identifiant de notification de l'appareil, adresse IP pour limiter les abus, et journal des actions sensibles.</li>
      </ul>
      <p>
        Le code PIN n'est jamais gardé en clair. L'empreinte digitale et le visage servant à déverrouiller l'application
        restent dans le téléphone : FBO+ ne les reçoit pas.
      </p>

      <h2>Pourquoi nous les utilisons</h2>
      <p>
        Pour ouvrir et protéger les comptes, traiter les commandes, les livraisons et les paiements, vérifier l'identité
        des livreurs, répondre aux demandes et tenir la comptabilité. Nous ne vendons pas ces données et n'affichons pas de publicité.
      </p>

      <h2>Qui peut les voir</h2>
      <ul>
        <li>Le distributeur voit ses propres clients et commandes, ainsi que le nom, le grade et l'activité (CC) de son équipe.</li>
        <li>Le livreur voit les informations nécessaires à ses livraisons.</li>
        <li>Le personnel de FBO+ voit les données de son pays utiles à son travail. Les pièces d'identité ne sont lues que par le super administrateur.</li>
        <li>Une boutique en ligne est publique : elle montre le nom et le numéro WhatsApp choisis par le distributeur.</li>
        <li>Les commandes à valider sont transmises au siège Forever concerné.</li>
        <li>Nos prestataires techniques : Google Firebase (hébergement, connexion, notifications, protection contre les abus) et Brevo (envoi des emails). Ils peuvent traiter des données hors de votre pays.</li>
      </ul>

      <h2>Combien de temps</h2>
      <p>
        Les données du compte sont gardées tant qu'il existe. Après sa suppression, les commandes, les mouvements
        d'argent et le journal restent conservés pour l'historique, la comptabilité et la lutte contre la fraude.
        Un code de connexion est valable 10 minutes.
      </p>

      <h2>Vos droits</h2>
      <p>
        Vous pouvez demander à voir, corriger ou supprimer vos données, ou vous opposer à leur utilisation, en nous écrivant.
        Vous pouvez aussi saisir l'autorité de protection des données de votre pays. Voir aussi{" "}
        <Link to="/suppression-compte">comment supprimer son compte</Link>.
      </p>

      <h2>Sécurité et mineurs</h2>
      <p>
        Les échanges sont chiffrés et les accès sont limités selon le rôle de chacun. FBO+ s'adresse aux personnes majeures.
      </p>
    </Page>
  );
}

export function Conditions() {
  return (
    <Page titre="Conditions d'utilisation">
      <h2>Le service</h2>
      <p>
        FBO+ aide les distributeurs à gérer leurs clients, leurs commandes, leurs livraisons et leurs validations.
        En utilisant FBO+, vous acceptez ces conditions.
      </p>
      <h2>Votre compte</h2>
      <ul>
        <li>Vous devez être majeur et donner des informations exactes, notamment votre propre ID Forever.</li>
        <li>Votre compte est personnel. Ne communiquez jamais votre code PIN ni un code reçu par email.</li>
        <li>Prévenez-nous vite si vous perdez votre téléphone ou si vous remarquez une opération inconnue.</li>
      </ul>
      <h2>Commandes et livraisons</h2>
      <p>
        Les prix, les frais et les délais sont ceux affichés au moment de la commande. Une commande déjà validée au siège
        ne peut plus être modifiée, annulée ni remboursée depuis l'application. Les droits prévus par la loi restent applicables.
      </p>
      <h2>Paiements et wallet</h2>
      <p>
        Un paiement mobile money est pris en compte après vérification par FBO+. Une demande de retrait est vérifiée avant
        d'être payée ; si elle est refusée, le montant revient dans le wallet. Les limites applicables sont affichées dans l'application.
      </p>
      <h2>Vos clients</h2>
      <p>Si vous enregistrez les coordonnées d'un client, vous devez l'en informer et ne les utiliser que pour ses commandes et son suivi.</p>
      <h2>Usages interdits</h2>
      <p>
        Il est interdit d'utiliser le compte d'une autre personne, de déclarer un faux paiement, de contourner les protections
        ou de perturber le service. FBO+ peut suspendre un compte en cas de fraude ou de risque pour les autres utilisateurs.
      </p>
      <h2>Disponibilité et évolution</h2>
      <p>
        Le service peut être interrompu pour une maintenance ou une panne. Ces conditions peuvent évoluer ; la date en haut
        de cette page indique la dernière version.
      </p>
    </Page>
  );
}

export function SuppressionCompte() {
  const objet = encodeURIComponent("Suppression de mon compte FBO+");
  const corps = encodeURIComponent("Bonjour,\n\nJe demande la suppression de mon compte FBO+.\n\nNom :\nPays :\nApplication (FBO+, Delivery ou Siège) :\n");
  return (
    <Page titre="Supprimer mon compte">
      <p>Cette demande concerne les comptes FBO+, FBO+ Delivery et FBO+ Siège.</p>
      <h2>Comment faire</h2>
      <ol>
        <li>Retirez d'abord le solde de votre wallet, s'il y en a un.</li>
        <li>Écrivez-nous <strong>depuis l'adresse email de votre compte</strong>, pour prouver qu'il est à vous.</li>
        <li>Nous vérifions la demande, puis nous supprimons le compte et vous répondons par email.</li>
      </ol>
      <p><a className="bouton principal" href={`mailto:${CONTACT}?subject=${objet}&body=${corps}`}>Demander la suppression</a></p>
      <h2>Ce qui est supprimé</h2>
      <p>L'accès au compte, l'email, le téléphone, le WhatsApp, le code PIN, le carnet de clients, la boutique en ligne, les appareils enregistrés, la dernière position et le dossier d'identité du livreur.</p>
      <h2>Ce qui est conservé</h2>
      <p>Votre nom, votre pays, votre ID Forever, vos commandes, les mouvements d'argent et le journal de sécurité, pour l'historique, la comptabilité et la lutte contre la fraude.</p>
    </Page>
  );
}
