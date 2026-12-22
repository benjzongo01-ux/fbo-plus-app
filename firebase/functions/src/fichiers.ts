import { getStorage } from "firebase-admin/storage";
import { HttpsError } from "firebase-functions/v2/https";

const TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"];

/** Refuse un chemin dont le fichier n'a jamais été envoyé, ou qui n'est pas une photo. */
export async function exigerPhoto(chemin: string, message: string) {
  const [infos] = await getStorage()
    .bucket()
    .file(chemin)
    .getMetadata()
    .catch((e: { code?: number | string }) => {
      if (Number(e.code) === 404) throw new HttpsError("failed-precondition", message);
      throw e;
    });
  if (Number(infos.size ?? 0) <= 0 || !TYPES.includes(String(infos.contentType))) {
    throw new HttpsError("failed-precondition", message);
  }
}
