//! Relais média (SFU, « Selective Forwarding Unit ») des salons vocaux de serveurs.
//!
//! En maillage pair-à-pair, chaque participant envoie son flux à tous les autres : au-delà de
//! quelques personnes, la bande montante sature. Avec le SFU, chaque client n'a **qu'une seule**
//! connexion WebRTC vers le serveur, qui redistribue les paquets RTP sans les décoder.
//!
//! * Un seul port UDP (multiplexé) : `SFU_UDP_PORT` (50000 par défaut), IP publique via `SFU_PUBLIC_IP`.
//! * Signalisation : les trames `VOICE_SIGNAL` adressées au pair `0` (le serveur) ;
//!   « perfect negotiation » avec le client courtois (polite) et le serveur impoli.
//! * Les identifiants de flux transmis sont `u<id utilisateur>~<flux d'origine>` : le client sait
//!   ainsi à qui appartient chaque piste (micro, caméra, écran).
//! * Les appels **privés** (DM / groupes) n'utilisent jamais le SFU : ils restent en pair-à-pair
//!   pour que le média ne soit jamais déchiffré par le serveur.

use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Weak,
    },
    time::Duration,
};

use serde_json::{json, Value};
use tokio::sync::Mutex;
use webrtc::{
    api::{
        interceptor_registry::register_default_interceptors, media_engine::MediaEngine, setting_engine::SettingEngine, APIBuilder, API,
    },
    ice::{
        udp_mux::{UDPMuxDefault, UDPMuxParams},
        udp_network::UDPNetwork,
    },
    ice_transport::{ice_candidate::RTCIceCandidateInit, ice_candidate_type::RTCIceCandidateType},
    interceptor::registry::Registry,
    peer_connection::{
        configuration::RTCConfiguration, sdp::sdp_type::RTCSdpType, sdp::session_description::RTCSessionDescription,
        signaling_state::RTCSignalingState, RTCPeerConnection,
    },
    rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication,
    rtp_transceiver::{
        rtp_codec::{RTCRtpCodecParameters, RTPCodecType},
        rtp_sender::RTCRtpSender,
    },
    track::{
        track_local::{track_local_static_rtp::TrackLocalStaticRTP, TrackLocal, TrackLocalContext, TrackLocalWriter},
        track_remote::TrackRemote,
    },
    util::{Conn, Error as UtilError},
};

type UtilResult<T> = Result<T, UtilError>;

use crate::voice::floor::together;
use crate::{config::Config, notifications::event, state::AppState};

/// Port UDP du relais. Sous Windows, un paquet envoyé à un participant qui vient de partir fait échouer la
/// lecture suivante (erreur 10054) et la bibliothèque arrête alors tout le relais, pour tout le monde.
/// Aucune erreur de lecture n'est donc transmise. `heard` compte les paquets reçus (voir `Sfu::probe`).
struct RelaySocket(tokio::net::UdpSocket, Arc<AtomicU64>);

#[async_trait::async_trait]
impl Conn for RelaySocket {
    async fn recv_from(&self, buf: &mut [u8]) -> UtilResult<(usize, SocketAddr)> {
        loop {
            match self.0.recv_from(buf).await {
                Ok(r) => {
                    self.1.fetch_add(1, Ordering::Relaxed);
                    return Ok(r);
                }
                Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => {}
                Err(e) => {
                    tracing::warn!("relais vocal : lecture impossible, nouvel essai : {e}");
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
    }
    async fn connect(&self, addr: SocketAddr) -> UtilResult<()> {
        Ok(self.0.connect(addr).await?)
    }
    async fn recv(&self, buf: &mut [u8]) -> UtilResult<usize> {
        Ok(self.recv_from(buf).await?.0)
    }
    async fn send(&self, buf: &[u8]) -> UtilResult<usize> {
        Ok(self.0.send(buf).await?)
    }
    async fn send_to(&self, buf: &[u8], target: SocketAddr) -> UtilResult<usize> {
        Ok(self.0.send_to(buf, target).await?)
    }
    fn local_addr(&self) -> UtilResult<SocketAddr> {
        Ok(self.0.local_addr()?)
    }
    fn remote_addr(&self) -> Option<SocketAddr> {
        None
    }
    async fn close(&self) -> UtilResult<()> {
        Ok(())
    }
    fn as_any(&self) -> &(dyn std::any::Any + Send + Sync) {
        self
    }
}

/// Piste redistribuée : flux reçu d'un participant, renvoyé à tous les autres.
struct Forward {
    id: String,
    owner: i64,
    kind: RTPCodecType,
    local: Arc<TrackLocalStaticRTP>,
    source_ssrc: u32,
    source_pc: Weak<RTCPeerConnection>,
}

impl Forward {
    /// Demande une image clé à l'émetteur (nouvel abonné, perte de paquets).
    async fn request_keyframe(&self) {
        if self.kind != RTPCodecType::Video {
            return;
        }
        if let Some(pc) = self.source_pc.upgrade() {
            let _ = pc.write_rtcp(&[Box::new(PictureLossIndication { sender_ssrc: 0, media_ssrc: self.source_ssrc })]).await;
        }
    }
}

/// Une piste redistribuée, vue par un seul abonné sous un identifiant neuf. Remettre une piste sous le même
/// identifiant (fin des petits groupes) ferait réutiliser à la bibliothèque un émetteur déjà arrêté :
/// l'abonné n'entendrait plus jamais cette personne.
struct Subscription(String, Arc<TrackLocalStaticRTP>);

#[async_trait::async_trait]
impl TrackLocal for Subscription {
    async fn bind(&self, t: &TrackLocalContext) -> webrtc::error::Result<RTCRtpCodecParameters> {
        self.1.bind(t).await
    }
    async fn unbind(&self, t: &TrackLocalContext) -> webrtc::error::Result<()> {
        self.1.unbind(t).await
    }
    fn id(&self) -> &str {
        &self.0
    }
    fn rid(&self) -> Option<&str> {
        self.1.rid()
    }
    fn stream_id(&self) -> &str {
        self.1.stream_id()
    }
    fn kind(&self) -> RTPCodecType {
        self.1.kind()
    }
    fn as_any(&self) -> &dyn std::any::Any {
        self.1.as_any()
    }
}

struct Peer {
    user: i64,
    pc: Arc<RTCPeerConnection>,
    senders: Mutex<HashMap<String, Arc<RTCRtpSender>>>,
    /// Une seule négociation à la fois : la réponse à une offre part toujours avant l'offre suivante.
    /// Dans le désordre, la connexion du participant resterait bloquée.
    nego: Mutex<()>,
    /// Une renégociation est nécessaire dès que l'état de signalisation redevient stable.
    dirty: AtomicBool,
}

#[derive(Default)]
struct Room {
    peers: Mutex<HashMap<i64, Arc<Peer>>>,
    forwards: Mutex<Vec<Arc<Forward>>>,
    /// Une seule modification des abonnements à la fois (arrivée, nouvelle piste, petits groupes).
    gate: Mutex<()>,
    /// Arrivées en cours : un salon encore vide ne doit pas être jeté pendant que quelqu'un y entre.
    joining: AtomicUsize,
}

impl Room {
    async fn unused(&self) -> bool {
        self.joining.load(Ordering::SeqCst) == 0 && self.peers.lock().await.is_empty()
    }
}

/// Arrivée annoncée dans un salon, retirée à la fin quoi qu'il arrive.
struct Joining(Arc<Room>);
impl Drop for Joining {
    fn drop(&mut self) {
        self.0.joining.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct Sfu {
    port: u16,
    heard: Arc<AtomicU64>,
    api: API,
    rooms: Mutex<HashMap<i64, Arc<Room>>>,
}

fn send_signal(st: &AppState, user: i64, channel: i64, data: Value) {
    st.hub.send_user(user, &event("VOICE_SIGNAL", json!({ "from": 0, "channel_id": channel, "data": data })));
}

impl Sfu {
    pub async fn start(cfg: &Config) -> anyhow::Result<Arc<Self>> {
        let mut media = MediaEngine::default();
        media.register_default_codecs()?;
        let registry = register_default_interceptors(Registry::new(), &mut media)?;

        let socket = tokio::net::UdpSocket::bind(("0.0.0.0", cfg.sfu_udp_port)).await?;
        let heard = Arc::new(AtomicU64::new(0));
        let mut se = SettingEngine::default();
        se.set_udp_network(UDPNetwork::Muxed(UDPMuxDefault::new(UDPMuxParams::new(RelaySocket(socket, heard.clone())))));
        if let Some(ip) = &cfg.sfu_public_ip {
            se.set_nat_1to1_ips(vec![ip.clone()], RTCIceCandidateType::Host);
        }
        let api = APIBuilder::new().with_media_engine(media).with_interceptor_registry(registry).with_setting_engine(se).build();
        tracing::info!("SFU actif sur le port UDP {}", cfg.sfu_udp_port);
        if cfg.sfu_public_ip.is_none() {
            tracing::warn!("SFU_PUBLIC_IP absent : le relais vocal n'annonce que des adresses locales, injoignables depuis Internet");
        }
        Ok(Arc::new(Self { port: cfg.sfu_udp_port, heard, api, rooms: Mutex::new(HashMap::new()) }))
    }

    /// Le relais lit-il encore les paquets ? On lui en envoie un depuis cette machine.
    /// Ne dit pas si le port est ouvert depuis Internet.
    pub async fn probe(&self) -> bool {
        let before = self.heard.load(Ordering::Relaxed);
        let Ok(s) = tokio::net::UdpSocket::bind(("127.0.0.1", 0)).await else { return false };
        for _ in 0..10 {
            let _ = s.send_to(b"velox", ("127.0.0.1", self.port)).await;
            tokio::time::sleep(Duration::from_millis(100)).await;
            if self.heard.load(Ordering::Relaxed) != before {
                return true;
            }
        }
        false
    }

    /// Ce participant est-il relié au SFU dans ce salon ?
    pub async fn has_peer(&self, channel: i64, user: i64) -> bool {
        let room = self.rooms.lock().await.get(&channel).cloned();
        match room {
            Some(r) => r.peers.lock().await.contains_key(&user),
            None => false,
        }
    }

    pub async fn participants(&self) -> usize {
        let rooms: Vec<Arc<Room>> = self.rooms.lock().await.values().cloned().collect();
        let mut n = 0;
        for r in rooms {
            n += r.peers.lock().await.len();
        }
        n
    }

    /// Salon à rejoindre. Compté sous le même verrou que le nettoyage de `leave`.
    async fn enter(&self, channel: i64) -> Joining {
        let mut rooms = self.rooms.lock().await;
        let room = rooms.entry(channel).or_default().clone();
        room.joining.fetch_add(1, Ordering::SeqCst);
        Joining(room)
    }

    /// Un participant rejoint le salon : création de sa connexion vers le SFU.
    pub async fn join(self: &Arc<Self>, st: &AppState, channel: i64, user: i64) -> anyhow::Result<()> {
        self.leave(st, channel, user).await;
        let joining = self.enter(channel).await;
        let room = joining.0.clone();
        let pc = match self.api.new_peer_connection(RTCConfiguration::default()).await {
            Ok(pc) => Arc::new(pc),
            Err(e) => {
                // Échec : pas de salon vide laissé derrière (il bloquerait le repli en pair-à-pair).
                drop(joining);
                let mut rooms = self.rooms.lock().await;
                if room.unused().await {
                    rooms.remove(&channel);
                }
                return Err(e.into());
            }
        };
        let peer = Arc::new(Peer {
            user,
            pc: pc.clone(),
            senders: Mutex::new(HashMap::new()),
            nego: Mutex::new(()),
            dirty: AtomicBool::new(false),
        });

        // Candidats ICE du serveur → client.
        let st_c = st.clone();
        pc.on_ice_candidate(Box::new(move |c| {
            let st = st_c.clone();
            Box::pin(async move {
                if let Some(c) = c {
                    if let Ok(init) = c.to_json() {
                        send_signal(&st, user, channel, json!({ "candidate": init }));
                    }
                }
            })
        }));

        // Renégociation différée dès que l'état redevient stable.
        let (st_s, peer_w) = (st.clone(), Arc::downgrade(&peer));
        pc.on_signaling_state_change(Box::new(move |state| {
            let (st, peer_w) = (st_s.clone(), peer_w.clone());
            Box::pin(async move {
                if state == RTCSignalingState::Stable {
                    if let Some(p) = peer_w.upgrade() {
                        if p.dirty.load(Ordering::SeqCst) {
                            tokio::spawn(async move { negotiate(&st, channel, &p).await });
                        }
                    }
                }
            })
        }));

        // Pistes reçues du participant → redistribution.
        let (st_t, room_w, pc_w, sfu) = (st.clone(), Arc::downgrade(&room), Arc::downgrade(&pc), self.clone());
        pc.on_track(Box::new(move |track, _receiver, _transceiver| {
            let (st, room_w, pc_w, sfu) = (st_t.clone(), room_w.clone(), pc_w.clone(), sfu.clone());
            Box::pin(async move {
                if let Some(room) = room_w.upgrade() {
                    tokio::spawn(async move { sfu.forward_track(st, channel, room, user, pc_w, track).await });
                }
            })
        }));

        // Pistes déjà présentes dans le salon.
        let gate = room.gate.lock().await;
        let existing: Vec<Arc<Forward>> = room.forwards.lock().await.iter().filter(|f| f.owner != user && together(channel, user, f.owner)).cloned().collect();
        for f in &existing {
            attach(&peer, f).await;
        }
        if !existing.is_empty() {
            peer.dirty.store(true, Ordering::SeqCst);
        }
        room.peers.lock().await.insert(user, peer);
        drop(gate);
        drop(joining);
        for f in existing {
            f.request_keyframe().await;
        }
        Ok(())
    }

    async fn forward_track(self: Arc<Self>, st: AppState, channel: i64, room: Arc<Room>, owner: i64, pc_w: Weak<RTCPeerConnection>, track: Arc<TrackRemote>) {
        // Permissions Parler (audio) et Vidéo (caméra, partage d'écran) dans ce salon : sinon la piste
        // est lue puis jetée, jamais redistribuée.
        let needed = if track.kind() == RTPCodecType::Audio { crate::servers::perm::SPEAK } else { crate::servers::perm::VIDEO };
        let allowed = crate::messaging::channel_ctx(&st, owner, channel).await.is_ok_and(|c| c.can(needed));
        if !allowed {
            while track.read_rtp().await.is_ok() {}
            return;
        }
        let id = format!("{owner}-{}", track.id());
        let local = Arc::new(TrackLocalStaticRTP::new(track.codec().capability, id.clone(), format!("u{owner}~{}", track.stream_id())));
        let fwd = Arc::new(Forward { id: id.clone(), owner, kind: track.kind(), local: local.clone(), source_ssrc: track.ssrc(), source_pc: pc_w });
        let gate = room.gate.lock().await;
        room.forwards.lock().await.push(fwd.clone());

        let peers: Vec<Arc<Peer>> = room.peers.lock().await.values().filter(|p| p.user != owner && together(channel, p.user, owner)).cloned().collect();
        for p in &peers {
            attach(p, &fwd).await;
        }
        drop(gate);
        for p in &peers {
            negotiate(&st, channel, p).await;
        }

        // Image clé régulière pour les abonnés qui arrivent ou perdent des paquets.
        let keyframes = if fwd.kind == RTPCodecType::Video {
            let f = fwd.clone();
            Some(tokio::spawn(async move {
                loop {
                    f.request_keyframe().await;
                    tokio::time::sleep(Duration::from_secs(3)).await;
                }
            }))
        } else {
            None
        };

        // Boucle de relais RTP (sans décodage). Scène : ni le son ni la vidéo des auditeurs ne sont relayés.
        // Les droits (Parler/Vidéo, exclusion temporaire) sont revérifiés toutes les 2 s : un retrait
        // de permission coupe la piste sans attendre une reconnexion.
        // La vérification tourne dans une tâche à part : la boucle de relais n'attend jamais la base.
        let allowed = Arc::new(AtomicBool::new(true));
        let checker = {
            let (allowed, st) = (allowed.clone(), st.clone());
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                    match crate::messaging::channel_ctx(&st, owner, channel).await {
                        Ok(c) => {
                            let ok = c.can(needed) && !matches!(c.server_id, Some(sid) if crate::messaging::timed_out(&st, sid, owner).await);
                            allowed.store(ok, Ordering::Relaxed);
                        }
                        // Accès refusé : coupé. Erreur passagère de la base : on garde l'état précédent.
                        Err(e) if e.status.is_client_error() => allowed.store(false, Ordering::Relaxed),
                        Err(_) => {}
                    }
                }
            })
        };
        let audio = track.kind() == RTPCodecType::Audio;
        while let Ok((pkt, _)) = track.read_rtp().await {
            if !allowed.load(Ordering::Relaxed) || !crate::voice::can_speak_on_stage(&st, channel, owner) || (audio && crate::voice::activity::silenced(channel, owner)) {
                continue;
            }
            if let Err(e) = local.write_rtp(&pkt).await {
                if matches!(e, webrtc::Error::ErrClosedPipe) {
                    break;
                }
            }
        }
        if let Some(k) = keyframes {
            k.abort();
        }
        checker.abort();
        self.remove_forward(&st, channel, &room, &id).await;
    }

    /// Petits groupes créés, changés ou terminés : chacun n'est relié qu'aux pistes de son groupe.
    pub async fn regroup(&self, st: &AppState, channel: i64) {
        let Some(room) = self.rooms.lock().await.get(&channel).cloned() else { return };
        let gate = room.gate.lock().await;
        let forwards: Vec<Arc<Forward>> = room.forwards.lock().await.clone();
        let peers: Vec<Arc<Peer>> = room.peers.lock().await.values().cloned().collect();
        let mut changed = vec![];
        // D'abord couper, ensuite relier : personne n'entend deux groupes à la fois.
        for p in &peers {
            for f in forwards.iter().filter(|f| f.owner != p.user && !together(channel, p.user, f.owner)) {
                let sender = p.senders.lock().await.remove(&f.id);
                if let Some(s) = sender {
                    let _ = p.pc.remove_track(&s).await;
                    changed.push(p.user);
                }
            }
        }
        for p in &peers {
            for f in forwards.iter().filter(|f| f.owner != p.user && together(channel, p.user, f.owner)) {
                if !p.senders.lock().await.contains_key(&f.id) {
                    attach(p, f).await;
                    changed.push(p.user);
                }
            }
        }
        drop(gate);
        for p in peers.iter().filter(|p| changed.contains(&p.user)) {
            negotiate(st, channel, p).await;
        }
        for f in &forwards {
            f.request_keyframe().await;
        }
    }

    async fn remove_forward(&self, st: &AppState, channel: i64, room: &Arc<Room>, id: &str) {
        room.forwards.lock().await.retain(|f| f.id != id);
        let peers: Vec<Arc<Peer>> = room.peers.lock().await.values().cloned().collect();
        for p in peers {
            let sender = p.senders.lock().await.remove(id);
            if let Some(s) = sender {
                let _ = p.pc.remove_track(&s).await;
                negotiate(st, channel, &p).await;
            }
        }
    }

    /// Départ d'un participant : fermeture de sa connexion et retrait de ses pistes.
    pub async fn leave(&self, st: &AppState, channel: i64, user: i64) {
        let room = match self.rooms.lock().await.get(&channel) {
            Some(r) => r.clone(),
            None => return,
        };
        let peer = room.peers.lock().await.remove(&user);
        if let Some(p) = peer {
            let _ = p.pc.close().await;
        }
        let owned: Vec<String> = room.forwards.lock().await.iter().filter(|f| f.owner == user).map(|f| f.id.clone()).collect();
        for id in owned {
            self.remove_forward(st, channel, &room, &id).await;
        }
        let mut rooms = self.rooms.lock().await;
        // Un autre salon a pu être ouvert entre-temps sous le même numéro : seul le nôtre est retiré.
        if room.unused().await && rooms.get(&channel).is_some_and(|r| Arc::ptr_eq(r, &room)) {
            rooms.remove(&channel);
        }
    }

    /// Trame de signalisation du client vers le SFU.
    pub async fn signal(&self, st: &AppState, channel: i64, user: i64, data: &Value) {
        let room = match self.rooms.lock().await.get(&channel) {
            Some(r) => r.clone(),
            None => return,
        };
        let Some(peer) = room.peers.lock().await.get(&user).cloned() else { return };
        let pc = &peer.pc;
        let _one = peer.nego.lock().await;
        if let Some(desc) = data.get("description").filter(|d| !d.is_null()) {
            // Les candidats glissés dans le SDP passent le même filtre que ceux envoyés séparément.
            let mut desc = desc.clone();
            if let Some(sdp) = desc["sdp"].as_str().map(filter_sdp) {
                desc["sdp"] = Value::String(sdp);
            }
            let Ok(desc) = serde_json::from_value::<RTCSessionDescription>(desc) else { return };
            match desc.sdp_type {
                RTCSdpType::Offer => {
                    // Serveur impoli : en cas de collision, l'offre du client est ignorée
                    // (le client, courtois, annule la sienne et répond à celle du serveur).
                    if pc.signaling_state() != RTCSignalingState::Stable {
                        return;
                    }
                    let res: anyhow::Result<()> = async {
                        pc.set_remote_description(desc).await?;
                        let answer = pc.create_answer(None).await?;
                        pc.set_local_description(answer).await?;
                        if let Some(local) = pc.local_description().await {
                            send_signal(st, user, channel, json!({ "description": local }));
                        }
                        Ok(())
                    }
                    .await;
                    if let Err(e) = res {
                        tracing::debug!("SFU : offre refusée ({e})");
                    }
                }
                RTCSdpType::Answer => {
                    if let Err(e) = pc.set_remote_description(desc).await {
                        tracing::debug!("SFU : réponse refusée ({e})");
                    }
                }
                _ => {}
            }
        } else if let Some(c) = data.get("candidate").filter(|c| !c.is_null()) {
            if let Ok(init) = serde_json::from_value::<RTCIceCandidateInit>(c.clone()) {
                if !init.candidate.is_empty() && candidate_allowed(&init.candidate) {
                    let _ = pc.add_ice_candidate(init).await;
                }
            }
        }
    }
}

/// Candidat ICE d'un client : refuse les adresses de bouclage, link-local, non spécifiées et
/// multicast, pour que le serveur n'envoie pas de paquets vers ses propres services internes.
/// (Les adresses privées restent acceptées : elles servent quand serveur et clients partagent un réseau local.)
fn candidate_allowed(candidate: &str) -> bool {
    // « candidate:<fondation> <composant> <transport> <priorité> <adresse> <port> typ … »
    let Some(addr) = candidate.split_whitespace().nth(4) else { return false };
    match addr.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(ip)) => !(ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || ip.is_multicast() || ip.is_broadcast()),
        Ok(std::net::IpAddr::V6(ip)) => {
            let seg = ip.segments()[0];
            !(ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() || (seg & 0xffc0) == 0xfe80)
                && ip.to_ipv4_mapped().is_none_or(|v4| !(v4.is_loopback() || v4.is_link_local() || v4.is_unspecified()))
        }
        // Nom mDNS (.local) : résolu côté client, sans risque pour le serveur.
        Err(_) => addr.ends_with(".local"),
    }
}

/// Retire d'un SDP les lignes `a=candidate:` dont l'adresse est refusée.
fn filter_sdp(sdp: &str) -> String {
    sdp.split_inclusive('\n').filter(|l| l.trim_start().strip_prefix("a=").is_none_or(|a| !a.starts_with("candidate:") || candidate_allowed(a.trim_end()))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sdp_sans_candidat_interne() {
        let sdp = "v=0\r\na=candidate:1 1 udp 1 127.0.0.1 5432 typ host\r\na=candidate:2 1 udp 1 203.0.113.7 4000 typ host\r\na=mid:0\r\n";
        let out = filter_sdp(sdp);
        assert!(!out.contains("127.0.0.1"));
        assert!(out.contains("203.0.113.7") && out.starts_with("v=0\r\n") && out.ends_with("a=mid:0\r\n"));
    }
}

/// Ajoute une piste redistribuée à la connexion d'un abonné.
async fn attach(peer: &Arc<Peer>, fwd: &Arc<Forward>) {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let track = Subscription(format!("{}-{}", fwd.id, NEXT.fetch_add(1, Ordering::Relaxed)), fwd.local.clone());
    match peer.pc.add_track(Arc::new(track)).await {
        Ok(sender) => {
            // Lecture des RTCP de l'abonné (nécessaire aux intercepteurs : NACK, rapports…).
            let s = sender.clone();
            let f = Arc::downgrade(fwd);
            tokio::spawn(async move {
                let mut buf = vec![0u8; 1500];
                while let Ok((pkts, _)) = s.read(&mut buf).await {
                    let wants_keyframe = pkts.iter().any(|p| {
                        p.as_any().is::<PictureLossIndication>()
                            || p.as_any().is::<webrtc::rtcp::payload_feedbacks::full_intra_request::FullIntraRequest>()
                    });
                    if wants_keyframe {
                        if let Some(f) = f.upgrade() {
                            f.request_keyframe().await;
                        }
                    }
                }
            });
            peer.senders.lock().await.insert(fwd.id.clone(), sender);
            peer.dirty.store(true, Ordering::SeqCst);
        }
        Err(e) => tracing::debug!("SFU : ajout de piste impossible ({e})"),
    }
}

/// Offre du serveur (nouvelles pistes ou pistes retirées).
async fn negotiate(st: &AppState, channel: i64, peer: &Arc<Peer>) {
    let pc = &peer.pc;
    let _one = peer.nego.lock().await;
    // La première offre vient toujours du participant : avant elle, il ne nous attend pas encore.
    if pc.signaling_state() != RTCSignalingState::Stable || pc.remote_description().await.is_none() {
        peer.dirty.store(true, Ordering::SeqCst);
        return;
    }
    peer.dirty.store(false, Ordering::SeqCst);
    let res: anyhow::Result<Option<RTCSessionDescription>> = async {
        let offer = pc.create_offer(None).await?;
        pc.set_local_description(offer).await?;
        Ok(pc.local_description().await)
    }
    .await;
    match res {
        Ok(Some(desc)) => send_signal(st, peer.user, channel, json!({ "description": desc })),
        Ok(None) => {}
        Err(e) => {
            tracing::debug!("SFU : renégociation impossible ({e})");
            peer.dirty.store(true, Ordering::SeqCst);
        }
    }
}
