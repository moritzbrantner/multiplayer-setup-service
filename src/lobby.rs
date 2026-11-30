use crate::protocol::{
    LobbyServerMessage, format_room_code, generate_capability_token, generate_participant_id,
    generate_room_id, hash_capability_token, hashes_equal,
};
use crate::state::outbox;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;

const MAX_ID_CREATION_ATTEMPTS: usize = 8;

pub type LobbyConnectionSender = outbox::Sender;

#[derive(Clone, Debug)]
pub enum LobbyConnectionCommand {
    Send(LobbyServerMessage),
    Close,
}

impl outbox::Command for LobbyConnectionCommand {
    fn into_text(self) -> Option<String> {
        match self {
            Self::Send(message) => match serde_json::to_string(&message) {
                Ok(text) => Some(text),
                Err(error) => {
                    tracing::error!(%error, "failed to serialize lobby message");
                    None
                }
            },
            Self::Close => None,
        }
    }
}

#[derive(Clone)]
pub struct LobbyStore {
    inner: Arc<Mutex<Inner>>,
    next_connection_id: Arc<AtomicU64>,
    max_lobbies: usize,
    max_lifetime_multiplier: u32,
    persistent: PersistentLobbyPolicy,
}

/// Host-renewed lobbies for persistent native game hosts (MMORPG #1353). A persistent
/// lobby still expires one TTL after its host stops renewing; only its absolute cap is
/// longer. When it is full, a join reuses the seat of a guest whose signaling has been
/// gone for at least `seat_release_grace`, so returning guests do not exhaust it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PersistentLobbyPolicy {
    pub max_lifetime: Duration,
    pub seat_release_grace: Duration,
}

impl Default for PersistentLobbyPolicy {
    fn default() -> Self {
        Self {
            max_lifetime: Duration::from_secs(7 * 24 * 60 * 60),
            seat_release_grace: Duration::from_secs(60),
        }
    }
}

#[derive(Default)]
struct Inner {
    lobbies: HashMap<String, Lobby>,
}

struct Lobby {
    expires_at: u64,
    max_expires_at: u64,
    host_participant_id: String,
    max_participants: usize,
    participants: HashMap<String, Participant>,
    game_reference: Option<GameReference>,
    persistent: bool,
}

struct Participant {
    token_hash: [u8; 32],
    connection: Option<Connection>,
    /// When the participant last had no signaling connection: its join, or its last
    /// disconnect. `None` while connected.
    absent_since: Option<u64>,
}

struct Connection {
    id: u64,
    sender: LobbyConnectionSender,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LobbyStoreError {
    Capacity,
    HostRequired,
    GameNotBound,
    GameReferenceConflict,
    InvalidCredentials,
    LobbyFull,
    LobbyNotFound,
    ParticipantNotFound,
    Randomness,
    RenewalLimitReached,
    TargetNotConnected,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedLobby {
    pub lobby_id: String,
    pub display_code: String,
    pub participant_id: String,
    pub participant_token: String,
    pub host_participant_id: String,
    pub expires_at: u64,
    pub max_expires_at: u64,
    pub max_participants: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinedLobby {
    pub participant_id: String,
    pub participant_token: String,
    pub host_participant_id: String,
    pub expires_at: u64,
    pub max_expires_at: u64,
    pub max_participants: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LobbyStatus {
    pub host_participant_id: String,
    pub participant_count: usize,
    pub max_participants: usize,
    pub expires_at: u64,
    pub max_expires_at: u64,
    pub persistent: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenewedLobby {
    pub expires_at: u64,
    pub max_expires_at: u64,
}

/// A public rendezvous pointer, never gameplay state or a capability.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameReference {
    pub application: String,
    pub match_id: String,
}

pub struct LobbyRegistration {
    pub connection_id: u64,
    pub replaced: Option<LobbyConnectionSender>,
    pub connected_peers: Vec<LobbyConnectionSender>,
    pub participants: Vec<String>,
    pub host_participant_id: String,
}

impl LobbyStore {
    pub fn new(max_lobbies: usize) -> Self {
        Self {
            inner: Arc::new(Mutex::new(Inner::default())),
            next_connection_id: Arc::new(AtomicU64::new(1)),
            max_lobbies,
            max_lifetime_multiplier: 1,
            persistent: PersistentLobbyPolicy::default(),
        }
    }

    pub fn new_with_lifetime_multiplier(max_lobbies: usize, max_lifetime_multiplier: u32) -> Self {
        Self {
            max_lifetime_multiplier: max_lifetime_multiplier.max(1),
            ..Self::new(max_lobbies)
        }
    }

    #[must_use]
    pub fn with_persistent_policy(self, persistent: PersistentLobbyPolicy) -> Self {
        Self { persistent, ..self }
    }

    /// An ordinary lobby; the service itself creates through `create_lobby_with`.
    #[cfg_attr(not(test), allow(dead_code))]
    pub async fn create_lobby(
        &self,
        ttl: Duration,
        max_participants: usize,
    ) -> Result<CreatedLobby, LobbyStoreError> {
        self.create_lobby_with(ttl, max_participants, false).await
    }

    /// `persistent` lobbies keep the same per-renewal TTL but the persistent policy's
    /// absolute cap and seat reuse.
    pub async fn create_lobby_with(
        &self,
        ttl: Duration,
        max_participants: usize,
        persistent: bool,
    ) -> Result<CreatedLobby, LobbyStoreError> {
        for _ in 0..MAX_ID_CREATION_ATTEMPTS {
            let lobby_id = generate_room_id().map_err(|_| LobbyStoreError::Randomness)?;
            let participant_id =
                generate_participant_id().map_err(|_| LobbyStoreError::Randomness)?;
            let participant_token =
                generate_capability_token().map_err(|_| LobbyStoreError::Randomness)?;
            let created_at = now_ms();
            if created_at == u64::MAX {
                return Err(LobbyStoreError::Randomness);
            }
            let expires_at = created_at.saturating_add(duration_ms(ttl));
            let max_lifetime = if persistent {
                self.persistent.max_lifetime.max(ttl)
            } else {
                ttl.saturating_mul(self.max_lifetime_multiplier)
            };
            let max_expires_at = created_at
                .saturating_add(duration_ms(max_lifetime))
                .max(expires_at);

            let mut inner = self.inner.lock().await;
            if inner.lobbies.len() >= self.max_lobbies {
                purge_expired(&mut inner);
                if inner.lobbies.len() >= self.max_lobbies {
                    return Err(LobbyStoreError::Capacity);
                }
            }
            if inner.lobbies.contains_key(&lobby_id) {
                continue;
            }

            let mut participants = HashMap::new();
            participants.insert(
                participant_id.clone(),
                Participant {
                    token_hash: hash_capability_token(&participant_token),
                    connection: None,
                    absent_since: Some(created_at),
                },
            );

            inner.lobbies.insert(
                lobby_id.clone(),
                Lobby {
                    expires_at,
                    max_expires_at,
                    host_participant_id: participant_id.clone(),
                    max_participants,
                    participants,
                    game_reference: None,
                    persistent,
                },
            );

            let display_code = format_room_code(&lobby_id).ok_or(LobbyStoreError::Randomness)?;

            return Ok(CreatedLobby {
                lobby_id,
                display_code,
                host_participant_id: participant_id.clone(),
                participant_id,
                participant_token,
                expires_at,
                max_expires_at,
                max_participants,
            });
        }

        Err(LobbyStoreError::Capacity)
    }

    pub async fn join_lobby(&self, lobby_id: &str) -> Result<JoinedLobby, LobbyStoreError> {
        for _ in 0..MAX_ID_CREATION_ATTEMPTS {
            let participant_id =
                generate_participant_id().map_err(|_| LobbyStoreError::Randomness)?;
            let participant_token =
                generate_capability_token().map_err(|_| LobbyStoreError::Randomness)?;
            let token_hash = hash_capability_token(&participant_token);

            let mut inner = self.inner.lock().await;
            purge_lobby_if_expired(&mut inner, lobby_id);
            let lobby = inner
                .lobbies
                .get_mut(lobby_id)
                .ok_or(LobbyStoreError::LobbyNotFound)?;

            if lobby.participants.contains_key(&participant_id) {
                continue;
            }
            let now = now_ms();
            if lobby.participants.len() >= lobby.max_participants {
                let departed = if lobby.persistent {
                    let released_before =
                        now.saturating_sub(duration_ms(self.persistent.seat_release_grace));
                    lobby
                        .participants
                        .iter()
                        .filter(|(id, _)| **id != lobby.host_participant_id)
                        .filter_map(|(id, participant)| {
                            participant
                                .absent_since
                                .filter(|since| *since <= released_before)
                                .map(|since| (since, id.clone()))
                        })
                        .min()
                } else {
                    None
                };
                let Some((_, departed)) = departed else {
                    return Err(LobbyStoreError::LobbyFull);
                };
                // Its capability stops authenticating; a returning guest joins afresh.
                lobby.participants.remove(&departed);
            }

            lobby.participants.insert(
                participant_id.clone(),
                Participant {
                    token_hash,
                    connection: None,
                    absent_since: Some(now),
                },
            );

            return Ok(JoinedLobby {
                participant_id,
                participant_token,
                host_participant_id: lobby.host_participant_id.clone(),
                expires_at: lobby.expires_at,
                max_expires_at: lobby.max_expires_at,
                max_participants: lobby.max_participants,
            });
        }

        Err(LobbyStoreError::Capacity)
    }

    pub async fn status(&self, lobby_id: &str) -> Result<LobbyStatus, LobbyStoreError> {
        let mut inner = self.inner.lock().await;
        purge_lobby_if_expired(&mut inner, lobby_id);
        let lobby = inner
            .lobbies
            .get(lobby_id)
            .ok_or(LobbyStoreError::LobbyNotFound)?;

        Ok(LobbyStatus {
            host_participant_id: lobby.host_participant_id.clone(),
            participant_count: lobby.participants.len(),
            max_participants: lobby.max_participants,
            expires_at: lobby.expires_at,
            max_expires_at: lobby.max_expires_at,
            persistent: lobby.persistent,
        })
    }

    pub async fn game_reference(&self, lobby_id: &str) -> Result<GameReference, LobbyStoreError> {
        let mut inner = self.inner.lock().await;
        purge_lobby_if_expired(&mut inner, lobby_id);
        inner
            .lobbies
            .get(lobby_id)
            .ok_or(LobbyStoreError::LobbyNotFound)?
            .game_reference
            .clone()
            .ok_or(LobbyStoreError::GameNotBound)
    }

    pub async fn bind_game_reference(
        &self,
        lobby_id: &str,
        participant_id: &str,
        token: &str,
        reference: GameReference,
    ) -> Result<GameReference, LobbyStoreError> {
        let token_hash = hash_capability_token(token);
        let mut inner = self.inner.lock().await;
        purge_lobby_if_expired(&mut inner, lobby_id);
        let lobby = inner
            .lobbies
            .get_mut(lobby_id)
            .ok_or(LobbyStoreError::LobbyNotFound)?;
        let participant = lobby
            .participants
            .get(participant_id)
            .ok_or(LobbyStoreError::InvalidCredentials)?;
        if !hashes_equal(&participant.token_hash, &token_hash) {
            return Err(LobbyStoreError::InvalidCredentials);
        }
        if lobby.host_participant_id != participant_id {
            return Err(LobbyStoreError::HostRequired);
        }
        if let Some(existing) = &lobby.game_reference {
            return if existing == &reference {
                Ok(existing.clone())
            } else {
                Err(LobbyStoreError::GameReferenceConflict)
            };
        }
        lobby.game_reference = Some(reference.clone());
        Ok(reference)
    }

    pub async fn authenticate(
        &self,
        lobby_id: &str,
        participant_id: &str,
        token: &str,
    ) -> Result<(), LobbyStoreError> {
        let token_hash = hash_capability_token(token);
        let mut inner = self.inner.lock().await;
        purge_lobby_if_expired(&mut inner, lobby_id);
        let lobby = inner
            .lobbies
            .get(lobby_id)
            .ok_or(LobbyStoreError::LobbyNotFound)?;
        let participant = lobby
            .participants
            .get(participant_id)
            .ok_or(LobbyStoreError::ParticipantNotFound)?;

        if hashes_equal(&participant.token_hash, &token_hash) {
            Ok(())
        } else {
            Err(LobbyStoreError::InvalidCredentials)
        }
    }

    pub async fn renew_lobby(
        &self,
        lobby_id: &str,
        participant_id: &str,
        token: &str,
        extension: Duration,
    ) -> Result<RenewedLobby, LobbyStoreError> {
        let token_hash = hash_capability_token(token);
        let mut inner = self.inner.lock().await;
        purge_lobby_if_expired(&mut inner, lobby_id);
        let lobby = inner
            .lobbies
            .get_mut(lobby_id)
            .ok_or(LobbyStoreError::LobbyNotFound)?;

        if lobby.host_participant_id != participant_id {
            return Err(LobbyStoreError::HostRequired);
        }

        let participant = lobby
            .participants
            .get(participant_id)
            .ok_or(LobbyStoreError::ParticipantNotFound)?;
        if !hashes_equal(&participant.token_hash, &token_hash) {
            return Err(LobbyStoreError::InvalidCredentials);
        }

        if lobby.expires_at >= lobby.max_expires_at {
            return Err(LobbyStoreError::RenewalLimitReached);
        }

        let next_expires_at = lobby
            .expires_at
            .saturating_add(duration_ms(extension))
            .min(lobby.max_expires_at);
        if next_expires_at <= lobby.expires_at {
            return Err(LobbyStoreError::RenewalLimitReached);
        }

        lobby.expires_at = next_expires_at;
        Ok(RenewedLobby {
            expires_at: lobby.expires_at,
            max_expires_at: lobby.max_expires_at,
        })
    }

    pub async fn register_connection(
        &self,
        lobby_id: &str,
        participant_id: &str,
        token: &str,
        sender: LobbyConnectionSender,
    ) -> Result<LobbyRegistration, LobbyStoreError> {
        let token_hash = hash_capability_token(token);
        let mut inner = self.inner.lock().await;
        purge_lobby_if_expired(&mut inner, lobby_id);
        let lobby = inner
            .lobbies
            .get_mut(lobby_id)
            .ok_or(LobbyStoreError::LobbyNotFound)?;

        let participant = lobby
            .participants
            .get_mut(participant_id)
            .ok_or(LobbyStoreError::ParticipantNotFound)?;

        if !hashes_equal(&participant.token_hash, &token_hash) {
            return Err(LobbyStoreError::InvalidCredentials);
        }

        let connection_id = self.next_connection_id.fetch_add(1, Ordering::Relaxed);
        let replaced = participant.connection.replace(Connection {
            id: connection_id,
            sender,
        });
        participant.absent_since = None;

        let connected_peers = lobby
            .participants
            .iter()
            .filter(|(id, _)| id.as_str() != participant_id)
            .filter_map(|(_, participant)| {
                participant
                    .connection
                    .as_ref()
                    .map(|connection| connection.sender.clone())
            })
            .collect();

        let mut participants = lobby
            .participants
            .iter()
            .filter(|(_, participant)| participant.connection.is_some())
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>();
        participants.sort();

        Ok(LobbyRegistration {
            connection_id,
            replaced: replaced.map(|connection| connection.sender),
            connected_peers,
            participants,
            host_participant_id: lobby.host_participant_id.clone(),
        })
    }

    pub async fn unregister_connection(
        &self,
        lobby_id: &str,
        participant_id: &str,
        connection_id: u64,
    ) -> Vec<LobbyConnectionSender> {
        let mut inner = self.inner.lock().await;
        let Some(lobby) = inner.lobbies.get_mut(lobby_id) else {
            return Vec::new();
        };
        let Some(participant) = lobby.participants.get_mut(participant_id) else {
            return Vec::new();
        };

        if !participant
            .connection
            .as_ref()
            .is_some_and(|connection| connection.id == connection_id)
        {
            return Vec::new();
        }

        participant.connection.take();
        participant.absent_since = Some(now_ms());

        lobby
            .participants
            .values()
            .filter_map(|participant| {
                participant
                    .connection
                    .as_ref()
                    .map(|connection| connection.sender.clone())
            })
            .collect()
    }

    pub async fn target_sender(
        &self,
        lobby_id: &str,
        from: &str,
        to: &str,
    ) -> Result<LobbyConnectionSender, LobbyStoreError> {
        if from == to {
            return Err(LobbyStoreError::ParticipantNotFound);
        }

        let mut inner = self.inner.lock().await;
        purge_lobby_if_expired(&mut inner, lobby_id);
        let lobby = inner
            .lobbies
            .get(lobby_id)
            .ok_or(LobbyStoreError::LobbyNotFound)?;

        if !lobby.participants.contains_key(from) {
            return Err(LobbyStoreError::ParticipantNotFound);
        }

        let target = lobby
            .participants
            .get(to)
            .ok_or(LobbyStoreError::ParticipantNotFound)?;

        target
            .connection
            .as_ref()
            .map(|connection| connection.sender.clone())
            .ok_or(LobbyStoreError::TargetNotConnected)
    }

    pub async fn cleanup_expired(&self) -> usize {
        let mut inner = self.inner.lock().await;
        let before = inner.lobbies.len();
        purge_expired(&mut inner);
        before - inner.lobbies.len()
    }
}

fn purge_lobby_if_expired(inner: &mut Inner, lobby_id: &str) {
    if inner
        .lobbies
        .get(lobby_id)
        .is_some_and(|lobby| lobby.expires_at <= now_ms())
    {
        inner.lobbies.remove(lobby_id);
    }
}

fn purge_expired(inner: &mut Inner) {
    let now = now_ms();
    inner.lobbies.retain(|_, lobby| lobby.expires_at > now);
}

fn duration_ms(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

fn now_ms() -> u64 {
    system_time_ms(SystemTime::now())
}

fn system_time_ms(time: SystemTime) -> u64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => u64::try_from(duration.as_millis()).unwrap_or(u64::MAX),
        Err(_) => u64::MAX,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pre_epoch_clock_uses_fail_closed_sentinel() {
        assert_eq!(
            system_time_ms(UNIX_EPOCH - Duration::from_secs(1)),
            u64::MAX
        );
    }

    #[tokio::test]
    async fn lobby_accepts_sixteen_unique_participants() {
        let store = LobbyStore::new(4);
        let created = store
            .create_lobby(Duration::from_secs(600), 16)
            .await
            .unwrap();

        let mut ids = vec![created.participant_id];
        for _ in 1..16 {
            ids.push(
                store
                    .join_lobby(&created.lobby_id)
                    .await
                    .unwrap()
                    .participant_id,
            );
        }

        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), 16);
        assert_eq!(
            store
                .status(&created.lobby_id)
                .await
                .unwrap()
                .participant_count,
            16
        );
        assert!(matches!(
            store.join_lobby(&created.lobby_id).await,
            Err(LobbyStoreError::LobbyFull)
        ));
    }

    #[tokio::test]
    async fn participant_capabilities_are_independent() {
        let store = LobbyStore::new(4);
        let created = store
            .create_lobby(Duration::from_secs(600), 16)
            .await
            .unwrap();
        let joined = store.join_lobby(&created.lobby_id).await.unwrap();

        assert!(
            store
                .authenticate(
                    &created.lobby_id,
                    &created.participant_id,
                    &created.participant_token
                )
                .await
                .is_ok()
        );
        assert!(
            store
                .authenticate(
                    &created.lobby_id,
                    &joined.participant_id,
                    &joined.participant_token
                )
                .await
                .is_ok()
        );
        assert_eq!(
            store
                .authenticate(
                    &created.lobby_id,
                    &joined.participant_id,
                    &created.participant_token
                )
                .await,
            Err(LobbyStoreError::InvalidCredentials)
        );
    }

    #[tokio::test]
    async fn only_host_capability_can_renew_lobby() {
        let store = LobbyStore::new_with_lifetime_multiplier(4, 3);
        let created = store
            .create_lobby(Duration::from_secs(60), 4)
            .await
            .unwrap();
        let joined = store.join_lobby(&created.lobby_id).await.unwrap();

        assert_eq!(
            store
                .renew_lobby(
                    &created.lobby_id,
                    &joined.participant_id,
                    &joined.participant_token,
                    Duration::from_secs(60),
                )
                .await,
            Err(LobbyStoreError::HostRequired)
        );
        assert_eq!(
            store
                .renew_lobby(
                    &created.lobby_id,
                    &created.participant_id,
                    &joined.participant_token,
                    Duration::from_secs(60),
                )
                .await,
            Err(LobbyStoreError::InvalidCredentials)
        );
    }

    #[tokio::test]
    async fn host_renewal_stops_at_absolute_lifetime_cap() {
        let store = LobbyStore::new_with_lifetime_multiplier(4, 2);
        let created = store
            .create_lobby(Duration::from_secs(60), 4)
            .await
            .unwrap();

        let renewed = store
            .renew_lobby(
                &created.lobby_id,
                &created.participant_id,
                &created.participant_token,
                Duration::from_secs(60),
            )
            .await
            .unwrap();
        assert_eq!(renewed.expires_at, created.max_expires_at);
        assert_eq!(renewed.max_expires_at, created.max_expires_at);
        assert!(renewed.expires_at > created.expires_at);

        assert_eq!(
            store
                .renew_lobby(
                    &created.lobby_id,
                    &created.participant_id,
                    &created.participant_token,
                    Duration::from_secs(60),
                )
                .await,
            Err(LobbyStoreError::RenewalLimitReached)
        );
    }

    #[tokio::test]
    async fn targeted_routing_reaches_only_the_requested_participant() {
        let store = LobbyStore::new(4);
        let created = store
            .create_lobby(Duration::from_secs(600), 4)
            .await
            .unwrap();
        let joined = store.join_lobby(&created.lobby_id).await.unwrap();

        let (host_sender, _host_receiver) = outbox::channel();
        store
            .register_connection(
                &created.lobby_id,
                &created.participant_id,
                &created.participant_token,
                host_sender,
            )
            .await
            .unwrap();

        assert!(matches!(
            store
                .target_sender(
                    &created.lobby_id,
                    &created.participant_id,
                    &joined.participant_id
                )
                .await,
            Err(LobbyStoreError::TargetNotConnected)
        ));

        let (guest_sender, _guest_receiver) = outbox::channel();
        store
            .register_connection(
                &created.lobby_id,
                &joined.participant_id,
                &joined.participant_token,
                guest_sender,
            )
            .await
            .unwrap();

        assert!(
            store
                .target_sender(
                    &created.lobby_id,
                    &created.participant_id,
                    &joined.participant_id
                )
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn live_access_does_not_scan_unrelated_expired_lobbies() {
        let store = LobbyStore::new(4);
        let expired = store.create_lobby(Duration::ZERO, 4).await.unwrap();
        let live = store
            .create_lobby(Duration::from_secs(60), 4)
            .await
            .unwrap();
        store.status(&live.lobby_id).await.unwrap();
        assert!(
            store
                .inner
                .lock()
                .await
                .lobbies
                .contains_key(&expired.lobby_id)
        );
        assert!(matches!(
            store.status(&expired.lobby_id).await,
            Err(LobbyStoreError::LobbyNotFound)
        ));
        assert!(
            !store
                .inner
                .lock()
                .await
                .lobbies
                .contains_key(&expired.lobby_id)
        );
    }

    #[tokio::test]
    async fn every_addressed_operation_rejects_expiry_without_a_sweep() {
        for operation in 0..8 {
            let store = LobbyStore::new_with_lifetime_multiplier(4, 3);
            let created = store
                .create_lobby(Duration::from_secs(60), 4)
                .await
                .unwrap();
            let joined = store.join_lobby(&created.lobby_id).await.unwrap();
            store
                .inner
                .lock()
                .await
                .lobbies
                .get_mut(&created.lobby_id)
                .unwrap()
                .expires_at = 0;
            let result = match operation {
                0 => store.status(&created.lobby_id).await.map(|_| ()),
                1 => store.join_lobby(&created.lobby_id).await.map(|_| ()),
                2 => {
                    store
                        .authenticate(
                            &created.lobby_id,
                            &created.participant_id,
                            &created.participant_token,
                        )
                        .await
                }
                3 => store
                    .renew_lobby(
                        &created.lobby_id,
                        &created.participant_id,
                        &created.participant_token,
                        Duration::from_secs(60),
                    )
                    .await
                    .map(|_| ()),
                4 => {
                    let (sender, _receiver) = outbox::channel();
                    store
                        .register_connection(
                            &created.lobby_id,
                            &created.participant_id,
                            &created.participant_token,
                            sender,
                        )
                        .await
                        .map(|_| ())
                }
                5 => store.game_reference(&created.lobby_id).await.map(|_| ()),
                6 => store
                    .bind_game_reference(
                        &created.lobby_id,
                        &created.participant_id,
                        &created.participant_token,
                        GameReference {
                            application: "scrabble".to_owned(),
                            match_id: "b_000000006ac18f30_0123456789abcdef0123456789abcdef"
                                .to_owned(),
                        },
                    )
                    .await
                    .map(|_| ()),
                _ => store
                    .target_sender(
                        &created.lobby_id,
                        &created.participant_id,
                        &joined.participant_id,
                    )
                    .await
                    .map(|_| ()),
            };
            assert_eq!(result, Err(LobbyStoreError::LobbyNotFound));
        }
    }

    #[tokio::test]
    async fn capacity_pressure_reclaims_expired_lobbies() {
        let store = LobbyStore::new(1);
        store.create_lobby(Duration::ZERO, 2).await.unwrap();
        assert!(store.create_lobby(Duration::from_secs(60), 2).await.is_ok());
        assert!(matches!(
            store.create_lobby(Duration::from_secs(60), 2).await,
            Err(LobbyStoreError::Capacity)
        ));
    }

    fn persistent_store(seat_release_grace: Duration) -> LobbyStore {
        LobbyStore::new_with_lifetime_multiplier(4, 6).with_persistent_policy(
            PersistentLobbyPolicy {
                max_lifetime: Duration::from_secs(7 * 24 * 60 * 60),
                seat_release_grace,
            },
        )
    }

    #[tokio::test]
    async fn persistent_lobbies_have_the_longer_cap_and_still_expire_unrenewed() {
        let store = persistent_store(Duration::from_secs(60));
        let ordinary = store
            .create_lobby(Duration::from_secs(600), 4)
            .await
            .unwrap();
        let persistent = store
            .create_lobby_with(Duration::from_secs(600), 4, true)
            .await
            .unwrap();
        assert_eq!(ordinary.max_expires_at - ordinary.expires_at, 5 * 600_000);
        // Each renewal still extends by one TTL; only the absolute cap differs.
        assert_eq!(persistent.expires_at - ordinary.expires_at, 0);
        assert!(persistent.max_expires_at - persistent.expires_at >= 7 * 24 * 3_600_000 - 600_000);
        assert!(store.status(&persistent.lobby_id).await.unwrap().persistent);
        assert!(!store.status(&ordinary.lobby_id).await.unwrap().persistent);
        let renewed = store
            .renew_lobby(
                &persistent.lobby_id,
                &persistent.participant_id,
                &persistent.participant_token,
                Duration::from_secs(600),
            )
            .await
            .unwrap();
        assert_eq!(renewed.expires_at, persistent.expires_at + 600_000);

        let unrenewed = store
            .create_lobby_with(Duration::ZERO, 4, true)
            .await
            .unwrap();
        assert_eq!(
            store.join_lobby(&unrenewed.lobby_id).await.err(),
            Some(LobbyStoreError::LobbyNotFound)
        );
    }

    #[tokio::test]
    async fn a_full_persistent_lobby_reuses_only_departed_guest_seats() {
        let store = persistent_store(Duration::ZERO);
        let created = store
            .create_lobby_with(Duration::from_secs(600), 3, true)
            .await
            .unwrap();
        let (host, _host_receiver) = outbox::channel();
        store
            .register_connection(
                &created.lobby_id,
                &created.participant_id,
                &created.participant_token,
                host,
            )
            .await
            .unwrap();
        let mut guests = Vec::new();
        let mut receivers = Vec::new();
        for _ in 0..2 {
            let joined = store.join_lobby(&created.lobby_id).await.unwrap();
            let (sender, receiver) = outbox::channel();
            let registration = store
                .register_connection(
                    &created.lobby_id,
                    &joined.participant_id,
                    &joined.participant_token,
                    sender,
                )
                .await
                .unwrap();
            receivers.push(receiver);
            guests.push((joined, registration.connection_id));
        }
        // Everyone is connected: the lobby is full, and the host's seat is never taken.
        assert_eq!(
            store.join_lobby(&created.lobby_id).await.err(),
            Some(LobbyStoreError::LobbyFull)
        );

        let (departed, connection) = &guests[0];
        store
            .unregister_connection(&created.lobby_id, &departed.participant_id, *connection)
            .await;
        let replacement = store.join_lobby(&created.lobby_id).await.unwrap();
        assert_eq!(
            store
                .authenticate(
                    &created.lobby_id,
                    &departed.participant_id,
                    &departed.participant_token
                )
                .await,
            Err(LobbyStoreError::ParticipantNotFound)
        );
        for participant in [&created.participant_id, &guests[1].0.participant_id] {
            assert!(
                store
                    .target_sender(&created.lobby_id, &replacement.participant_id, participant)
                    .await
                    .is_ok()
            );
        }
        assert_eq!(
            store
                .status(&created.lobby_id)
                .await
                .unwrap()
                .participant_count,
            3
        );
    }

    #[tokio::test]
    async fn seats_are_released_only_after_the_grace_and_never_in_ordinary_lobbies() {
        let store = persistent_store(Duration::from_secs(60));
        let persistent = store
            .create_lobby_with(Duration::from_secs(600), 2, true)
            .await
            .unwrap();
        // A guest that joined but has not connected yet is within its grace.
        store.join_lobby(&persistent.lobby_id).await.unwrap();
        assert_eq!(
            store.join_lobby(&persistent.lobby_id).await.err(),
            Some(LobbyStoreError::LobbyFull)
        );

        let store = persistent_store(Duration::ZERO);
        let ordinary = store
            .create_lobby(Duration::from_secs(600), 2)
            .await
            .unwrap();
        store.join_lobby(&ordinary.lobby_id).await.unwrap();
        assert_eq!(
            store.join_lobby(&ordinary.lobby_id).await.err(),
            Some(LobbyStoreError::LobbyFull)
        );
    }
}
