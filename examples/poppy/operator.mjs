import {
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
} from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { operatorKeyId } from "@descope/poppy-agent";
export async function setupOperator(origin, documents) {
  const dir = process.env.RAILWAY_VOLUME_MOUNT_PATH;
  if (!dir) return;
  const path = join(dir, "operator.pk8");
  try {
    writeFileSync(
      path,
      generateKeyPairSync("ed25519").privateKey.export({
        type: "pkcs8",
        format: "der",
      }),
      { flag: "wx", mode: 0o600 },
    );
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  }
  const key = createPrivateKey({
    key: readFileSync(path),
    type: "pkcs8",
    format: "der",
  });
  const pub = createPublicKey(key).export({ format: "jwk" });
  const keyId = await operatorKeyId(
    await crypto.subtle.importKey("jwk", pub, "Ed25519", true, ["verify"]),
  );
  const directory = "/.well-known/http-message-signatures-directory";
  documents.set(directory, {
    keys: [{ ...pub, kid: keyId, use: "sig", alg: "EdDSA" }],
  });
  return {
    privateKey: await crypto.subtle.importKey(
      "jwk",
      key.export({ format: "jwk" }),
      "Ed25519",
      false,
      ["sign"],
    ),
    keyId,
    signatureAgent: origin + directory,
  };
}
