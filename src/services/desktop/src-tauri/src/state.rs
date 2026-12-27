use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};

use sha2::{Digest, Sha256};

use crate::{
    error::{CommandError, CommandResult},
    model::{
        NativeLocation, MAX_DISPLAY_NAME_BYTES, MAX_DISPLAY_PATH_BYTES, MAX_LOCATION_TOKEN_BYTES,
    },
};

const MAX_LOCATION_ENTRIES: usize = 512;

#[derive(Default)]
struct LocationRegistry {
    by_token: HashMap<String, PathBuf>,
    by_path: HashMap<PathBuf, String>,
}

pub struct DesktopState {
    locations: Mutex<LocationRegistry>,
    filesystem_lock: Arc<Mutex<()>>,
    counter: AtomicU64,
    process_started_at_nanos: u128,
}

impl Default for DesktopState {
    fn default() -> Self {
        let process_started_at_nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or_default();
        Self {
            locations: Mutex::new(LocationRegistry::default()),
            filesystem_lock: Arc::new(Mutex::new(())),
            counter: AtomicU64::new(1),
            process_started_at_nanos,
        }
    }
}

impl DesktopState {
    pub fn register_location(&self, path: PathBuf) -> CommandResult<NativeLocation> {
        let mut locations = self
            .locations
            .lock()
            .map_err(|_| CommandError::internal_state())?;

        if let Some(existing_token) = locations.by_path.get(&path) {
            return location_response(existing_token.clone(), &path);
        }
        if locations.by_token.len() >= MAX_LOCATION_ENTRIES {
            return Err(CommandError::new(
                "location-capacity",
                "Too many native project locations are active. Restart ImageVC before selecting another file.",
            ));
        }

        let mut token = self.location_token(&path, self.next_nonce());
        while locations.by_token.contains_key(&token) {
            token = self.location_token(&path, self.next_nonce());
        }
        locations.by_token.insert(token.clone(), path.clone());
        locations.by_path.insert(path.clone(), token.clone());
        location_response(token, &path)
    }

    pub fn resolve_location(&self, token: &str) -> CommandResult<PathBuf> {
        validate_location_token(token)?;
        self.locations
            .lock()
            .map_err(|_| CommandError::internal_state())?
            .by_token
            .get(token)
            .cloned()
            .ok_or_else(|| {
                CommandError::new(
                    "unknown-location",
                    "The selected project location is no longer active. Choose the project again.",
                )
            })
    }

    pub fn filesystem_lock(&self) -> Arc<Mutex<()>> {
        Arc::clone(&self.filesystem_lock)
    }

    pub fn next_nonce(&self) -> u64 {
        self.counter.fetch_add(1, Ordering::Relaxed)
    }

    pub fn recovery_id(&self, bundle_hash: &str, saved_at_epoch_ms: u64) -> String {
        let mut digest = Sha256::new();
        digest.update(b"imagevc-recovery-id-v1\0");
        digest.update(std::process::id().to_le_bytes());
        digest.update(self.process_started_at_nanos.to_le_bytes());
        digest.update(self.next_nonce().to_le_bytes());
        digest.update(saved_at_epoch_ms.to_le_bytes());
        digest.update(bundle_hash.as_bytes());
        format!("rec-{}", lowercase_hex(&digest.finalize()))
    }

    fn location_token(&self, path: &Path, nonce: u64) -> String {
        let mut digest = Sha256::new();
        digest.update(b"imagevc-location-token-v1\0");
        digest.update(std::process::id().to_le_bytes());
        digest.update(self.process_started_at_nanos.to_le_bytes());
        digest.update(nonce.to_le_bytes());
        digest.update(path.as_os_str().to_string_lossy().as_bytes());
        format!("loc-{}", lowercase_hex(&digest.finalize()))
    }
}

pub fn validate_location_token(token: &str) -> CommandResult<()> {
    let valid = token.len() == 68
        && token.starts_with("loc-")
        && token.len() <= MAX_LOCATION_TOKEN_BYTES
        && token[4..]
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte));
    if valid {
        Ok(())
    } else {
        Err(CommandError::new(
            "invalid-location-token",
            "The project location token is invalid. Choose the project again.",
        ))
    }
}

fn location_response(token: String, path: &Path) -> CommandResult<NativeLocation> {
    let display_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.trim().is_empty() && name.len() <= MAX_DISPLAY_NAME_BYTES)
        .ok_or_else(|| {
            CommandError::new(
                "invalid-project-name",
                "The selected project must have a bounded file name.",
            )
        })?;
    let display_path = path.to_string_lossy().into_owned();
    if display_path.is_empty() || display_path.len() > MAX_DISPLAY_PATH_BYTES {
        return Err(CommandError::new(
            "invalid-project-path",
            "The selected project path is too long to display safely.",
        ));
    }
    Ok(NativeLocation {
        token,
        display_name,
        display_path: Some(display_path),
    })
}

fn lowercase_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn location_tokens_are_opaque_stable_and_process_local() {
        let state = DesktopState::default();
        let path = PathBuf::from(r"C:\Projects\example.imagevc");
        let first = state
            .register_location(path.clone())
            .expect("register location");
        let second = state
            .register_location(path.clone())
            .expect("reuse location");
        assert_eq!(first.token, second.token);
        assert_eq!(
            state.resolve_location(&first.token).expect("resolve token"),
            path
        );
        assert!(!first.token.contains("Projects"));
    }

    #[test]
    fn malformed_location_tokens_are_rejected_before_lookup() {
        let state = DesktopState::default();
        let error = state
            .resolve_location("C:\\Projects\\example.imagevc")
            .unwrap_err();
        assert_eq!(error.code, "invalid-location-token");
    }

    #[test]
    fn recovery_identifiers_are_bounded_safe_file_names() {
        let state = DesktopState::default();
        let id = state.recovery_id(
            "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            42,
        );
        assert_eq!(id.len(), 68);
        assert!(id.starts_with("rec-"));
        assert!(id[4..].bytes().all(|byte| byte.is_ascii_hexdigit()));
    }
}
