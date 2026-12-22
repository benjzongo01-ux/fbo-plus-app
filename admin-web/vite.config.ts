import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const REQUIS = [
  "VITE_FIREBASE_PROJECT_ID",
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_STORAGE_BUCKET",
  "VITE_FIREBASE_APP_ID",
  "VITE_RECAPTCHA_CLE",
];

export default defineConfig(({ mode }) => {
  // Un site en ligne mal réglé serait inutilisable : mieux vaut arrêter la compilation.
  const env = loadEnv(mode, process.cwd(), "VITE_");
  if (env.VITE_FIREBASE_REEL === "true") {
    const absents = REQUIS.filter((nom) => !env[nom]);
    if (absents.length > 0) throw new Error(`Réglages manquants pour le vrai projet : ${absents.join(", ")}`);
  }
  // Et la mise en ligne ne doit jamais partir avec la version des émulateurs.
  if (mode === "enligne" && env.VITE_FIREBASE_REEL !== "true") {
    throw new Error("Créez admin-web/.env.enligne à partir de .env.enligne.exemple.");
  }
  return { plugins: [react()] };
});
