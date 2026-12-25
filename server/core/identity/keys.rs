//! Clé de signature RS256 et jetons signés (JWT). La clé privée vient d'un fichier, jamais de la base.

use base64::{engine::general_purpose::STANDARD, engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ring::{
    rand::SystemRandom,
    signature::{RsaKeyPair, RsaPublicKeyComponents, RSA_PKCS1_SHA256},
};
use serde_json::{json, Value};

use crate::security::crypto;

pub struct Key {
    pair: RsaKeyPair,
    pub kid: String,
    jwk: Value,
}

impl Key {
    pub fn from_pem(pem: &str) -> anyhow::Result<Self> {
        let body: String = pem.lines().filter(|l| !l.starts_with("-----")).map(str::trim).collect();
        if !pem.contains("BEGIN PRIVATE KEY") {
            anyhow::bail!("clé privée au format PEM PKCS#8 attendue");
        }
        let pair = RsaKeyPair::from_pkcs8(&STANDARD.decode(body)?).map_err(|e| anyhow::anyhow!("clé RSA refusée : {e}"))?;
        let c: RsaPublicKeyComponents<Vec<u8>> = pair.public().into();
        let (n, e) = (B64.encode(&c.n), B64.encode(&c.e));
        // Empreinte RFC 7638 : le nom de la clé ne dépend que de sa partie publique.
        let kid = crypto::sha256_hex(format!("{{\"e\":\"{e}\",\"kty\":\"RSA\",\"n\":\"{n}\"}}"))[..16].to_string();
        let jwk = json!({"kty": "RSA", "use": "sig", "alg": "RS256", "kid": kid, "n": n, "e": e});
        Ok(Self { pair, kid, jwk })
    }

    pub fn jwk(&self) -> &Value {
        &self.jwk
    }

    pub fn sign(&self, typ: &str, claims: &Value) -> anyhow::Result<String> {
        let head = json!({"alg": "RS256", "typ": typ, "kid": self.kid});
        let input = format!("{}.{}", B64.encode(head.to_string()), B64.encode(claims.to_string()));
        let mut sig = vec![0u8; self.pair.public().modulus_len()];
        self.pair
            .sign(&RSA_PKCS1_SHA256, &SystemRandom::new(), input.as_bytes(), &mut sig)
            .map_err(|_| anyhow::anyhow!("échec de la signature"))?;
        Ok(format!("{input}.{}", B64.encode(sig)))
    }
}

/// Même message avec une signature fausse : sert à vérifier qu'un site contrôle vraiment la signature.
pub fn forge(jwt: &str) -> String {
    let (head, sig) = jwt.rsplit_once('.').unwrap_or((jwt, ""));
    let mut raw = B64.decode(sig).unwrap_or_default();
    if let Some(b) = raw.get_mut(10) {
        *b ^= 0x55;
    }
    format!("{head}.{}", B64.encode(raw))
}
