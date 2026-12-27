use crate::{
    error::{CommandError, CommandResult},
    model::MAX_PROJECT_BYTES,
};
use serde::de::DeserializeOwned;
use sha2::{Digest, Sha256};
use tauri::ipc::{InvokeBody, Request, Response};

const WRITE_MAGIC: &[u8; 8] = b"IMAGEVCW";
const READ_MAGIC: &[u8; 8] = b"IMAGEVCR";
const VERSION: u8 = 1;
const MAX_METADATA_BYTES: usize = 64 * 1024;

pub fn decode_write<T: DeserializeOwned>(request: &Request<'_>) -> CommandResult<(T, Vec<u8>)> {
    match request.body() {
        InvokeBody::Raw(bytes) => decode_write_bytes(bytes),
        _ => Err(CommandError::new(
            "invalid-ipc-envelope",
            "Project writes require a bounded binary request.",
        )),
    }
}

fn decode_write_bytes<T: DeserializeOwned>(bytes: &[u8]) -> CommandResult<(T, Vec<u8>)> {
    const HEADER: usize = 13;
    if bytes.len() <= HEADER
        || bytes.len() > HEADER + MAX_METADATA_BYTES + MAX_PROJECT_BYTES as usize
        || &bytes[..8] != WRITE_MAGIC
        || bytes[8] != VERSION
    {
        return Err(CommandError::new(
            "invalid-ipc-envelope",
            "Invalid binary project write header.",
        ));
    }
    let length = u32::from_be_bytes(
        bytes[9..13]
            .try_into()
            .map_err(|_| CommandError::io("IPC header"))?,
    ) as usize;
    if length == 0
        || length > MAX_METADATA_BYTES
        || HEADER + length >= bytes.len()
        || bytes.len() - HEADER - length > MAX_PROJECT_BYTES as usize
    {
        return Err(CommandError::new(
            "invalid-ipc-envelope",
            "Binary project write bounds are invalid.",
        ));
    }
    let metadata = serde_json::from_slice(&bytes[HEADER..HEADER + length]).map_err(|_| {
        CommandError::new(
            "invalid-ipc-envelope",
            "Binary project metadata is malformed or unsupported.",
        )
    })?;
    Ok((metadata, bytes[HEADER + length..].to_vec()))
}

pub fn binary_project_response(
    bytes: Vec<u8>,
    expected_hash: &str,
    timestamp: u64,
) -> CommandResult<Response> {
    binary_project_envelope(&bytes, expected_hash, timestamp).map(Response::new)
}
fn binary_project_envelope(
    bytes: &[u8],
    expected_hash: &str,
    timestamp: u64,
) -> CommandResult<Vec<u8>> {
    crate::filesystem::validate_project_bytes(bytes)?;
    crate::filesystem::validate_content_hash(expected_hash)?;
    let digest = Sha256::digest(bytes);
    if format!("sha256:{digest:x}") != expected_hash || timestamp > 9_007_199_254_740_991 {
        return Err(CommandError::new(
            "invalid-read-receipt",
            "The verified read receipt does not match the response bytes or timestamp.",
        ));
    }
    let mut envelope = Vec::with_capacity(49 + bytes.len());
    envelope.extend_from_slice(READ_MAGIC);
    envelope.push(VERSION);
    envelope.extend_from_slice(&timestamp.to_be_bytes());
    envelope.extend_from_slice(&digest);
    envelope.extend_from_slice(bytes);
    Ok(envelope)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;
    #[test]
    fn read_receipt_mismatch_and_unsafe_time_never_reach_ipc() {
        let valid_hash = crate::filesystem::hash_bytes(b"IMAGEVC");
        assert!(binary_project_envelope(b"changed", &valid_hash, 42).is_err());
        assert!(binary_project_envelope(b"IMAGEVC", &valid_hash, u64::MAX).is_err());
        assert!(binary_project_envelope(b"", &valid_hash, 42).is_err());
    }
    #[derive(Debug, Deserialize, PartialEq)]
    #[serde(deny_unknown_fields)]
    struct Metadata {
        name: String,
    }
    #[test]
    fn binary_project_responses_bind_timestamp_hash_and_bytes() {
        let body =
            binary_project_envelope(b"IMAGEVC", &crate::filesystem::hash_bytes(b"IMAGEVC"), 42)
                .unwrap();
        assert_eq!(&body[..8], READ_MAGIC);
        assert_eq!(body[8], VERSION);
        assert_eq!(&body[9..17], &42_u64.to_be_bytes());
        assert_eq!(&body[17..49], &Sha256::digest(b"IMAGEVC")[..]);
        assert_eq!(&body[49..], b"IMAGEVC");
    }
    #[test]
    fn write_envelope_preserves_unicode_metadata_and_raw_project_bytes() {
        let metadata = "{\"name\":\"作品.imagevc\"}".as_bytes();
        let mut envelope = WRITE_MAGIC.to_vec();
        envelope.push(VERSION);
        envelope.extend_from_slice(&(metadata.len() as u32).to_be_bytes());
        envelope.extend_from_slice(metadata);
        envelope.extend_from_slice(&[0, 128, 255]);
        let (parsed, payload): (Metadata, Vec<u8>) = decode_write_bytes(&envelope).unwrap();
        assert_eq!(parsed.name, "作品.imagevc");
        assert_eq!(payload, [0, 128, 255]);
        envelope[9..13].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(decode_write_bytes::<Metadata>(&envelope).is_err());
    }
    #[test]
    fn rejects_truncated_unsupported_and_unknown_metadata() {
        assert!(decode_write_bytes::<Metadata>(b"short").is_err());
        let metadata = b"{\"name\":\"a\",\"extra\":true}";
        let mut envelope = WRITE_MAGIC.to_vec();
        envelope.push(VERSION);
        envelope.extend_from_slice(&(metadata.len() as u32).to_be_bytes());
        envelope.extend_from_slice(metadata);
        envelope.push(1);
        assert!(decode_write_bytes::<Metadata>(&envelope).is_err());
        envelope[8] = 99;
        assert!(decode_write_bytes::<Metadata>(&envelope).is_err());
    }
}
