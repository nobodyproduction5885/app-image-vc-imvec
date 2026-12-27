use serde::{Deserialize, Serialize};

pub const MAX_PROJECT_BYTES: u64 = 128 * 1024 * 1024;
pub const MAX_RECOVERY_METADATA_BYTES: u64 = 64 * 1024;
pub const MAX_LOCATION_TOKEN_BYTES: usize = 4096;
pub const MAX_DISPLAY_NAME_BYTES: usize = 512;
pub const MAX_DISPLAY_PATH_BYTES: usize = 32_768;
pub const MAX_RECOVERY_ID_BYTES: usize = 256;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeLocation {
    pub token: String,
    pub display_name: String,
    pub display_path: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSaveTarget {
    pub location: NativeLocation,
    pub exists: bool,
    pub existing_file_hash: Option<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeSaveResult {
    pub location: NativeLocation,
    pub file_hash: String,
    pub saved_at_epoch_ms: u64,
}
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ConflictPolicy {
    FailIfChanged,
    ReplaceAfterConfirmation,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeWriteProjectInput {
    pub location_token: String,
    // Project bytes come only from the bounded raw IPC body, never a JSON array.
    #[serde(skip)]
    pub bytes: Vec<u8>,
    pub bundle_hash: String,
    pub expected_file_hash: Option<String>,
    pub conflict_policy: ConflictPolicy,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeWriteRecoveryInput {
    pub current_recovery_id: Option<String>,
    pub display_name: String,
    pub source_display_name: Option<String>,
    #[serde(skip)]
    pub bytes: Vec<u8>,
    pub bundle_hash: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeRecoveryCandidate {
    pub id: String,
    pub display_name: String,
    pub source_display_name: Option<String>,
    pub bundle_hash: String,
    pub byte_length: u64,
    pub created_at_epoch_ms: u64,
}
#[derive(Debug, Clone)]
pub struct NativeRecoveryReadResult {
    pub bytes: Vec<u8>,
    pub bundle_hash: String,
    pub created_at_epoch_ms: u64,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeRecoveryWriteResult {
    pub id: String,
    pub bundle_hash: String,
    pub saved_at_epoch_ms: u64,
}
